//! Redacting one content stream (a page's, or a form XObject's): it is read
//! operation by operation, following the graphics and text state, and only
//! what lies under a mark is taken out:
//! - text: the glyphs under a mark leave their string; a spacing number takes
//!   their place, so that the rest of the line stays where it was;
//! - drawings: the parts of a path under a mark are cut away (filled shapes
//!   minus the mark, stroked lines broken around it);
//! - images: drawn entirely under a mark, dropped; partly, a copy with those
//!   pixels black (the copy is drawn, the original is no longer used);
//! - form XObjects: a copy of the form, redacted the same way;
//! - marked content (/ActualText, /Alt, /E) around something removed loses
//!   those texts.
//!
//! Every other operation is copied byte for byte. What cannot be done exactly
//! (a font that cannot be measured, an image that cannot be edited, under a
//! mark) stops with `Unsupported`: the page is then saved as a picture.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use lopdf::{Dictionary, Document, Object, ObjectId, Stream};

use super::fonts::{writes_vertically, Font};
use super::geom::{flatten_cubic, polygon_minus_rect, segment_minus_rect, Matrix, Rect};
use super::images;
use super::lexer::{lex, num, write_object, write_op, Op};
use super::{Glyph, Report};

/// Why a page cannot be redacted exactly: "font", "image" or "content".
#[derive(Debug, Clone, PartialEq)]
pub struct Unsupported(pub &'static str);

/// How much of a glyph's box must lie under a mark for the glyph to go: a
/// quarter of its width and a quarter of its height. Letters the edge of a
/// mark only grazes stay.
const COVER: f64 = 0.25;
/// Nested form XObjects followed at most.
const MAX_DEPTH: usize = 12;

/// Whether a glyph whose box (in default user space) is `g` lies under one of `marks`.
pub fn covered(marks: &[Rect], g: &Rect) -> bool {
    marks.iter().any(|m| {
        let ox = (g.x1.min(m.x1) - g.x0.max(m.x0)).max(0.0);
        let oy = (g.y1.min(m.y1) - g.y0.max(m.y0)).max(0.0);
        let fx = if g.width() > 1e-9 { ox / g.width() } else if g.x0 > m.x0 && g.x0 < m.x1 { 1.0 } else { 0.0 };
        let fy = if g.height() > 1e-9 { oy / g.height() } else if g.y0 > m.y0 && g.y0 < m.y1 { 1.0 } else { 0.0 };
        fx >= COVER && fy >= COVER
    })
}

pub struct Redactor<'d> {
    pub doc: &'d mut Document,
    pub marks: Vec<Rect>,
    pub report: Report,
    /// Glyphs seen (for `glyphs` and the check after saving), when collected.
    pub glyphs: Option<Vec<Glyph>>,
    /// Images, forms and patterns a mark touched: replaced or no longer drawn here.
    pub replaced: HashSet<ObjectId>,
    /// XObjects and patterns drawn.
    pub drawn: HashSet<ObjectId>,
    /// Where text in fonts that cannot be measured may lie.
    pub unmeasured: Vec<Rect>,
    fonts: HashMap<ObjectId, Option<Rc<Font>>>,
    forms: Vec<ObjectId>,
    /// The boxes of the forms being read (what they draw is clipped to them).
    boxes: Vec<Rect>,
    names: usize,
}

/// The result of a stream: its new content and resources, when it changed.
pub struct Processed {
    pub content: Vec<u8>,
    pub resources: Dictionary,
    pub changed: bool,
}

#[derive(Clone)]
enum FontState {
    Unset,
    Measured(Rc<Font>),
    /// Not measured; `vertical` when it may write top to bottom.
    Unmeasured { vertical: bool },
}

#[derive(Clone)]
struct Gs {
    ctm: Matrix,
    line_width: f64,
    font: FontState,
    size: f64,
    tc: f64,
    tw: f64,
    th: f64,
    tl: f64,
    rise: f64,
    /// The tiling patterns painting fills and strokes (they may hold anything).
    fill_pattern: Option<ObjectId>,
    stroke_pattern: Option<ObjectId>,
}

impl Gs {
    fn new(ctm: Matrix) -> Gs {
        Gs { ctm, line_width: 1.0, font: FontState::Unset, size: 0.0, tc: 0.0, tw: 0.0, th: 1.0, tl: 0.0, rise: 0.0, fill_pattern: None, stroke_pattern: None }
    }
}

struct Subpath {
    /// Indices of its construction operations.
    ops: Vec<usize>,
    /// Its points in user space, curves flattened.
    pts: Vec<(f64, f64)>,
    closed: bool,
}

#[derive(Default)]
struct PathState {
    ops: Vec<usize>,
    subs: Vec<Subpath>,
    clip: Option<(usize, bool)>,
    current: Option<(f64, f64)>,
}

/// A text string or a spacing number of a text-showing operation.
enum Item {
    Str(Vec<u8>),
    Adj(f64),
}

fn f(o: &Object) -> Option<f64> {
    match o {
        Object::Integer(i) => Some(*i as f64),
        Object::Real(r) => Some(*r as f64),
        _ => None,
    }
}

fn nums(op: &Op) -> Vec<f64> {
    op.operands.iter().filter_map(f).collect()
}

fn deref<'a>(doc: &'a Document, o: &'a Object) -> &'a Object {
    match o {
        Object::Reference(r) => doc.get_object(*r).unwrap_or(o),
        _ => o,
    }
}

impl<'d> Redactor<'d> {
    pub fn new(doc: &'d mut Document, marks: Vec<Rect>) -> Redactor<'d> {
        Redactor { doc, marks, report: Report::default(), glyphs: None, replaced: HashSet::new(), drawn: HashSet::new(), unmeasured: Vec::new(), fonts: HashMap::new(), forms: Vec::new(), boxes: Vec::new(), names: 0 }
    }

    /// A resource name not used in `dict`.
    fn fresh_name(&mut self, dict: &Dictionary) -> Vec<u8> {
        loop {
            self.names += 1;
            let n = format!("PdfRiderRedacted{}", self.names).into_bytes();
            if !dict.has(&n) {
                return n;
            }
        }
    }

    fn covers_glyph(&self, g: &Rect) -> bool {
        covered(&self.marks, g)
    }

    fn touches(&self, r: &Rect) -> bool {
        self.marks.iter().any(|m| m.intersects(r))
    }

    fn inside_one(&self, r: &Rect) -> bool {
        self.marks.iter().any(|m| m.contains(r))
    }

    fn load_font(&mut self, resources: &Dictionary, name: &[u8]) -> FontState {
        let fonts = match resources.get(b"Font").ok().map(|o| deref(self.doc, o)) {
            Some(Object::Dictionary(d)) => d.clone(),
            _ => return FontState::Unmeasured { vertical: false },
        };
        let Ok(entry) = fonts.get(name) else { return FontState::Unmeasured { vertical: false } };
        let vertical = deref(self.doc, entry).as_dict().is_ok_and(|d| writes_vertically(self.doc, d));
        let loaded = match entry {
            Object::Reference(id) => {
                if let Some(f) = self.fonts.get(id) {
                    f.clone()
                } else {
                    let f = self.doc.get_dictionary(*id).ok().and_then(|d| Font::load(self.doc, d)).map(Rc::new);
                    self.fonts.insert(*id, f.clone());
                    f
                }
            }
            Object::Dictionary(d) => Font::load(self.doc, d).map(Rc::new),
            _ => None,
        };
        match loaded {
            Some(f) => FontState::Measured(f),
            None => FontState::Unmeasured { vertical },
        }
    }

    /// Redacts `data` (a content stream) drawn with `resources` from the state `ctm`.
    pub fn process(&mut self, data: &[u8], resources: Dictionary, ctm: Matrix) -> Result<Processed, Unsupported> {
        self.process_gs(data, resources, Gs::new(ctm))
    }

    /// The same from a given graphics state (a form starts from the state at its `Do`).
    fn process_gs(&mut self, data: &[u8], resources: Dictionary, gs: Gs) -> Result<Processed, Unsupported> {
        let ops = lex(data).map_err(|_| Unsupported("content"))?;
        let mut run = Run {
            data,
            ops: &ops,
            repl: vec![None; ops.len()],
            gs,
            stack: Vec::new(),
            tm: Matrix::IDENTITY,
            tlm: Matrix::IDENTITY,
            uncertain: 0.0,
            path: PathState::default(),
            marked: Vec::new(),
            resources,
            res_changed: false,
        };
        for i in 0..ops.len() {
            run.op(self, i)?;
        }
        // The originals of what was replaced stay named in the resources (a
        // form without resources of its own may draw them from here): the
        // document drops those no page draws any more (`redact_document`).
        let changed = run.repl.iter().any(|r| r.is_some());
        let content = if changed { run.assemble() } else { data.to_vec() };
        Ok(Processed { content, resources: run.resources, changed: changed || run.res_changed })
    }
}

struct Run<'a> {
    data: &'a [u8],
    ops: &'a [Op],
    repl: Vec<Option<Vec<u8>>>,
    gs: Gs,
    stack: Vec<Gs>,
    tm: Matrix,
    tlm: Matrix,
    /// How far (in text space) the text position may be past `tm`, after a
    /// string in a font that cannot be measured.
    uncertain: f64,
    path: PathState,
    /// Open marked-content sequences: their BDC operation and whether
    /// something inside was removed.
    marked: Vec<(usize, bool)>,
    resources: Dictionary,
    res_changed: bool,
}

impl<'a> Run<'a> {
    fn assemble(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.data.len());
        let mut prev = 0;
        for (i, op) in self.ops.iter().enumerate() {
            out.extend_from_slice(&self.data[prev..op.start]);
            match &self.repl[i] {
                Some(r) => out.extend_from_slice(r),
                None => out.extend_from_slice(&self.data[op.start..op.end]),
            }
            prev = op.end;
        }
        out.extend_from_slice(&self.data[prev..]);
        out
    }

    fn original(&self, i: usize) -> &[u8] {
        &self.data[self.ops[i].start..self.ops[i].end]
    }

    fn set(&mut self, i: usize, s: impl Into<Vec<u8>>) {
        self.repl[i] = Some(s.into());
    }

    /// Something was removed: the marked content around it loses its texts.
    fn removed(&mut self) {
        for m in self.marked.iter_mut() {
            m.1 = true;
        }
    }

    fn op(&mut self, r: &mut Redactor, i: usize) -> Result<(), Unsupported> {
        let ops = self.ops;
        let op = &ops[i];
        let n = nums(op);
        match op.operator.as_str() {
            "q" => self.stack.push(self.gs.clone()),
            "Q" => {
                if let Some(g) = self.stack.pop() {
                    self.gs = g;
                }
            }
            "cm" => {
                if let Some(m) = Matrix::from_operands(&n) {
                    self.gs.ctm = m.then(&self.gs.ctm);
                }
            }
            "w" => {
                if let Some(&w) = n.first() {
                    self.gs.line_width = w;
                }
            }
            "gs" => self.ext_gstate(r, op),
            "cs" | "g" | "rg" | "k" | "sc" => self.gs.fill_pattern = None,
            "CS" | "G" | "RG" | "K" | "SC" => self.gs.stroke_pattern = None,
            "scn" | "SCN" => {
                let p = match op.operands.last() {
                    Some(Object::Name(name)) => self.pattern(r, name),
                    _ => None,
                };
                if op.operator == "scn" { self.gs.fill_pattern = p } else { self.gs.stroke_pattern = p }
            }
            // Text state
            "BT" => {
                self.tm = Matrix::IDENTITY;
                self.tlm = Matrix::IDENTITY;
                self.uncertain = 0.0;
            }
            "ET" => {}
            "Tf" => {
                if let (Some(Object::Name(name)), Some(&size)) = (op.operands.first(), n.first()) {
                    self.gs.font = r.load_font(&self.resources, name);
                    self.gs.size = size;
                }
            }
            "Tc" => self.gs.tc = n.first().copied().unwrap_or(0.0),
            "Tw" => self.gs.tw = n.first().copied().unwrap_or(0.0),
            "Tz" => self.gs.th = n.first().copied().unwrap_or(100.0) / 100.0,
            "TL" => self.gs.tl = n.first().copied().unwrap_or(0.0),
            "Ts" => self.gs.rise = n.first().copied().unwrap_or(0.0),
            "Td" | "TD" => {
                if n.len() == 2 {
                    if op.operator == "TD" {
                        self.gs.tl = -n[1];
                    }
                    self.next_line(n[0], n[1]);
                }
            }
            "Tm" => {
                if let Some(m) = Matrix::from_operands(&n) {
                    self.tm = m;
                    self.tlm = m;
                    self.uncertain = 0.0;
                }
            }
            "T*" => self.next_line(0.0, -self.gs.tl),
            "Tj" => {
                if let Some(Object::String(s, _)) = op.operands.first() {
                    self.show(r, i, vec![Item::Str(s.clone())], "")?;
                }
            }
            "TJ" => {
                if let Some(Object::Array(a)) = op.operands.first() {
                    let items = a.iter().filter_map(|o| match o {
                        Object::String(s, _) => Some(Item::Str(s.clone())),
                        other => f(other).map(Item::Adj),
                    }).collect();
                    self.show(r, i, items, "")?;
                }
            }
            "'" => {
                self.next_line(0.0, -self.gs.tl);
                if let Some(Object::String(s, _)) = op.operands.first() {
                    self.show(r, i, vec![Item::Str(s.clone())], "T* ")?;
                }
            }
            "\"" => {
                if n.len() >= 2 {
                    self.gs.tw = n[0];
                    self.gs.tc = n[1];
                }
                self.next_line(0.0, -self.gs.tl);
                if let Some(Object::String(s, _)) = op.operands.get(2) {
                    let prefix = format!("{} Tw {} Tc T* ", num(self.gs.tw), num(self.gs.tc));
                    self.show(r, i, vec![Item::Str(s.clone())], &prefix)?;
                }
            }
            // Paths
            "m" => {
                if n.len() == 2 {
                    self.path.ops.push(i);
                    self.path.subs.push(Subpath { ops: vec![i], pts: vec![(n[0], n[1])], closed: false });
                    self.path.current = Some((n[0], n[1]));
                }
            }
            "l" | "c" | "v" | "y" => self.segment(i, &op.operator, &n),
            "h" => {
                self.path.ops.push(i);
                if let Some(s) = self.path.subs.last_mut() {
                    s.ops.push(i);
                    s.closed = true;
                    self.path.current = s.pts.first().copied();
                }
            }
            "re" => {
                if n.len() == 4 {
                    let (x, y, w, h) = (n[0], n[1], n[2], n[3]);
                    self.path.ops.push(i);
                    self.path.subs.push(Subpath { ops: vec![i], pts: vec![(x, y), (x + w, y), (x + w, y + h), (x, y + h)], closed: true });
                    self.path.current = Some((x, y));
                }
            }
            "W" | "W*" => self.path.clip = Some((i, op.operator == "W*")),
            "S" | "s" | "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" | "n" => self.paint(r, i)?,
            // XObjects and inline images
            "Do" => {
                if let Some(Object::Name(name)) = op.operands.first() {
                    let name = name.clone();
                    self.xobject(r, i, &name)?;
                }
            }
            "BI" => self.inline_image(r, i)?,
            "sh" => self.shading(r, i),
            // Marked content
            "BDC" | "BMC" => self.marked.push((i, false)),
            "EMC" => {
                if let Some((bdc, touched)) = self.marked.pop() {
                    if touched {
                        self.strip_alternate_texts(bdc);
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// A shading fills the current clip, which is not followed here: it is
    /// clipped out of every mark (one even-odd clip per mark, the page minus
    /// the mark; nested, they leave the page minus all the marks).
    fn shading(&mut self, r: &mut Redactor, i: usize) {
        let Some(inv) = self.gs.ctm.invert() else { return };
        if r.marks.is_empty() {
            return;
        }
        let poly = |rect: &Rect| -> String {
            let pts = [(rect.x0, rect.y0), (rect.x1, rect.y0), (rect.x1, rect.y1), (rect.x0, rect.y1)].map(|(x, y)| inv.apply(x, y));
            format!(
                "{} {} m {} {} l {} {} l {} {} l h\n",
                num(pts[0].0), num(pts[0].1), num(pts[1].0), num(pts[1].1), num(pts[2].0), num(pts[2].1), num(pts[3].0), num(pts[3].1)
            )
        };
        let page = Rect::new(-1e5, -1e5, 1e5, 1e5);
        let mut out = String::from("q\n");
        for m in &r.marks {
            out.push_str(&poly(&page));
            out.push_str(&poly(m));
            out.push_str("W* n\n");
        }
        out.push_str(&String::from_utf8_lossy(self.original(i)));
        out.push_str("\nQ");
        self.set(i, out.into_bytes());
        self.removed();
        r.report.paths += 1;
    }

    /// The tiling pattern `name` (None for a shading pattern: a gradient).
    fn pattern(&self, r: &Redactor, name: &[u8]) -> Option<ObjectId> {
        let id = self.resources.get(b"Pattern").ok().map(|o| deref(r.doc, o))
            .and_then(|o| o.as_dict().ok())
            .and_then(|d| d.get(name).ok())
            .and_then(|o| o.as_reference().ok())?;
        let p = r.doc.get_object(id).ok()?.as_stream().ok()?;
        (p.dict.get(b"PatternType").ok().and_then(|o| o.as_i64().ok()) == Some(1)).then_some(id)
    }

    /// Something is painted with the tiling patterns `ids`: they are drawn,
    /// with the XObjects their cells may draw.
    fn paint_with(&self, r: &mut Redactor, ids: impl IntoIterator<Item = Option<ObjectId>>) {
        for id in ids.into_iter().flatten() {
            r.drawn.insert(id);
            let xo: Vec<ObjectId> = r.doc.get_object(id).ok().and_then(|o| o.as_stream().ok())
                .and_then(|p| p.dict.get(b"Resources").ok())
                .map(|o| deref(r.doc, o))
                .and_then(|o| o.as_dict().ok())
                .and_then(|d| d.get(b"XObject").ok())
                .map(|o| deref(r.doc, o))
                .and_then(|o| o.as_dict().ok())
                .map(|d| d.iter().filter_map(|(_, v)| v.as_reference().ok()).collect())
                .unwrap_or_default();
            r.drawn.extend(xo);
        }
    }

    fn ext_gstate(&mut self, r: &mut Redactor, op: &Op) {
        let Some(Object::Name(name)) = op.operands.first() else { return };
        let gs = self.resources.get(b"ExtGState").ok().map(|o| deref(r.doc, o))
            .and_then(|o| o.as_dict().ok())
            .and_then(|d| d.get(name).ok())
            .map(|o| deref(r.doc, o))
            .and_then(|o| o.as_dict().ok())
            .cloned();
        let Some(gs) = gs else { return };
        if let Some(w) = gs.get(b"LW").ok().and_then(f) {
            self.gs.line_width = w;
        }
        if let Ok(Object::Array(font)) = gs.get(b"Font") {
            if let (Some(Object::Reference(id)), Some(size)) = (font.first(), font.get(1).and_then(f)) {
                let dict = r.doc.get_dictionary(*id).ok();
                let vertical = dict.is_some_and(|d| writes_vertically(r.doc, d));
                let loaded = dict.and_then(|d| Font::load(r.doc, d)).map(Rc::new);
                self.gs.font = loaded.map(FontState::Measured).unwrap_or(FontState::Unmeasured { vertical });
                self.gs.size = size;
            }
        }
    }

    fn next_line(&mut self, tx: f64, ty: f64) {
        self.tlm = Matrix::translate(tx, ty).then(&self.tlm);
        self.tm = self.tlm;
        self.uncertain = 0.0;
    }

    /// A text-showing operation: its glyphs under a mark leave it, a spacing
    /// number taking their place (so the glyphs after them do not move).
    fn show(&mut self, r: &mut Redactor, i: usize, items: Vec<Item>, prefix: &str) -> Result<(), Unsupported> {
        self.paint_with(r, [self.gs.fill_pattern, self.gs.stroke_pattern]);
        let gs = self.gs.clone();
        let (fs, th) = (gs.size, gs.th);
        let font = match &gs.font {
            FontState::Measured(f) if self.uncertain == 0.0 => f.clone(),
            _ => return self.show_unmeasured(r, &items),
        };
        // The glyph space of a code at the text position `tm`: [fs·Th 0 0 fs 0 rise] × Tm × CTM.
        let trm = |tm: &Matrix| Matrix([fs * th, 0.0, 0.0, fs, 0.0, gs.rise]).then(tm).then(&gs.ctm);
        let mut codes = Vec::with_capacity(items.len());
        for item in &items {
            if let Item::Str(bytes) = item {
                match font.codes(bytes) {
                    Some(c) => codes.push(c),
                    None => return self.show_unmeasured(r, &items),
                }
            }
        }

        let mut out: Vec<Object> = Vec::new();
        let mut kept: Vec<u8> = Vec::new();
        let mut gap = 0.0; // text space taken by the glyphs removed since the last kept one
        let mut removed = 0;
        let push_kept = |out: &mut Vec<Object>, kept: &mut Vec<u8>| {
            if !kept.is_empty() {
                out.push(Object::String(std::mem::take(kept), lopdf::StringFormat::Hexadecimal));
            }
        };
        let push_gap = |out: &mut Vec<Object>, gap: &mut f64| {
            if *gap != 0.0 && fs * th != 0.0 {
                out.push(Object::Real((-*gap / th * 1000.0 / fs) as f32));
            }
            *gap = 0.0;
        };
        let mut strings = codes.into_iter();
        for item in &items {
            match item {
                Item::Adj(a) => {
                    push_kept(&mut out, &mut kept);
                    push_gap(&mut out, &mut gap);
                    out.push(Object::Real(*a as f32));
                    self.tm = Matrix::translate(-a / 1000.0 * fs * th, 0.0).then(&self.tm);
                }
                Item::Str(bytes) => {
                    for c in strings.next().unwrap_or_default() {
                        let rect = Rect::new(0.0, font.descent, c.width, font.ascent).transform(&trm(&self.tm));
                        let tx = (c.width * fs + gs.tc + if c.is_space { gs.tw } else { 0.0 }) * th;
                        if let Some(g) = r.glyphs.as_mut() {
                            g.push(Glyph { code: c.code, rect });
                        }
                        if !r.marks.is_empty() && r.covers_glyph(&rect) {
                            push_kept(&mut out, &mut kept);
                            gap += tx;
                            removed += 1;
                        } else {
                            push_gap(&mut out, &mut gap);
                            kept.extend_from_slice(&bytes[c.bytes.clone()]);
                        }
                        self.tm = Matrix::translate(tx, 0.0).then(&self.tm);
                    }
                    push_kept(&mut out, &mut kept);
                }
            }
        }
        push_gap(&mut out, &mut gap);
        if removed > 0 {
            r.report.glyphs += removed;
            self.removed();
            let mut s = String::from(prefix);
            write_object(&mut s, &Object::Array(out));
            s.push_str(" TJ");
            self.set(i, s);
        }
        Ok(())
    }

    /// A string in a font that cannot be measured (or after one, in the same
    /// line): where its glyphs are is only known within bounds. Far from every
    /// mark it stays as it is; otherwise the page cannot be redacted exactly.
    fn show_unmeasured(&mut self, r: &mut Redactor, items: &[Item]) -> Result<(), Unsupported> {
        let gs = &self.gs;
        let (fs, th) = (gs.size.abs(), gs.th.abs());
        // At most two ems per byte, with the spacing, and the numbers.
        let mut extent = 0.0;
        for item in items {
            match item {
                Item::Str(b) => extent += b.len() as f64 * (2.0 * fs + gs.tc.abs() + gs.tw.abs()) * th,
                Item::Adj(a) => extent += a.abs() / 1000.0 * fs * th,
            }
        }
        let reach = extent + self.uncertain + fs;
        // Written top to bottom, the text may run as far down (or up) as across.
        let up = 2.0 * fs + gs.rise.abs();
        let up = if matches!(gs.font, FontState::Unmeasured { vertical: true }) { up.max(reach) } else { up };
        let bound = Rect::new(-reach, -up, reach, up).transform(&self.tm.then(&gs.ctm));
        // A form shows nothing outside its box.
        let bound = match r.boxes.last() {
            Some(b) => match bound.intersection(b) {
                Some(c) => c,
                None => return Ok(()),
            },
            None => bound,
        };
        r.unmeasured.push(bound);
        if r.touches(&bound) || ![bound.x0, bound.y0, bound.x1, bound.y1].iter().all(|v| v.is_finite()) {
            return Err(Unsupported("font"));
        }
        self.uncertain += extent;
        Ok(())
    }

    fn segment(&mut self, i: usize, operator: &str, n: &[f64]) {
        let Some(cur) = self.path.current else { return };
        let Some(sub) = self.path.subs.last_mut() else { return };
        let pts: Vec<(f64, f64)> = match (operator, n.len()) {
            ("l", 2) => vec![(n[0], n[1])],
            ("c", 6) => flatten_cubic(cur, (n[0], n[1]), (n[2], n[3]), (n[4], n[5]), 16),
            ("v", 4) => flatten_cubic(cur, cur, (n[0], n[1]), (n[2], n[3]), 16),
            ("y", 4) => flatten_cubic(cur, (n[0], n[1]), (n[2], n[3]), (n[2], n[3]), 16),
            _ => return,
        };
        self.path.current = pts.last().copied();
        sub.pts.extend(pts);
        sub.ops.push(i);
        self.path.ops.push(i);
    }

    /// The end of a path: painted (and perhaps a clip). The parts of its
    /// subpaths under a mark are cut away.
    fn paint(&mut self, r: &mut Redactor, i: usize) -> Result<(), Unsupported> {
        let path = std::mem::take(&mut self.path);
        let ops = self.ops;
        let operator = ops[i].operator.as_str();
        let fill = matches!(operator, "f" | "F" | "f*" | "B" | "B*" | "b" | "b*");
        let stroke = matches!(operator, "S" | "s" | "B" | "B*" | "b" | "b*");
        let close = matches!(operator, "s" | "b" | "b*");
        let even_odd = operator.ends_with('*');
        if (!fill && !stroke) || path.subs.is_empty() {
            return Ok(());
        }
        self.paint_with(r, [self.gs.fill_pattern.filter(|_| fill), self.gs.stroke_pattern.filter(|_| stroke)]);
        let ctm = self.gs.ctm;
        let half = (self.gs.line_width.max(0.0) * ctm.max_scale() / 2.0).max(0.5);
        let dev: Vec<Vec<(f64, f64)>> = path.subs.iter().map(|s| s.pts.iter().map(|&(x, y)| ctm.apply(x, y)).collect()).collect();
        let reach = if stroke { 2.0 * half } else { 0.0 };
        let touched: Vec<bool> = dev.iter().map(|p| Rect::of_points(p).is_some_and(|b| r.touches(&b.grow(reach)))).collect();
        if !touched.iter().any(|t| *t) {
            return Ok(());
        }
        // A tiling pattern's cell (a picture, often) is not cut: the whole
        // drawing must be under a mark, the pattern then no longer drawn here.
        let tiling: Vec<ObjectId> = [(fill, self.gs.fill_pattern), (stroke, self.gs.stroke_pattern)].into_iter().filter_map(|(on, p)| p.filter(|_| on)).collect();
        if !tiling.is_empty() {
            let all: Vec<(f64, f64)> = dev.iter().flatten().copied().collect();
            if !Rect::of_points(&all).is_some_and(|b| r.inside_one(&b.grow(reach))) {
                return Err(Unsupported("pattern"));
            }
            r.replaced.extend(tiling);
        }
        r.report.paths += 1;
        self.removed();
        let inv = ctm.invert();
        let write_poly = |s: &mut String, pts: &[(f64, f64)], closed: bool| {
            let Some(inv) = inv else { return };
            for (k, &(x, y)) in pts.iter().enumerate() {
                let (u, v) = inv.apply(x, y);
                s.push_str(&format!("{} {} {}\n", num(u), num(v), if k == 0 { "m" } else { "l" }));
            }
            if closed {
                s.push_str("h\n");
            }
        };
        let mut out = String::new();
        if fill {
            let mut body = String::new();
            for (k, sub) in path.subs.iter().enumerate() {
                if !touched[k] {
                    for &o in &sub.ops {
                        body.push_str(&String::from_utf8_lossy(self.original(o)));
                        body.push('\n');
                    }
                    continue;
                }
                let mut pieces = vec![dev[k].clone()];
                for m in &r.marks {
                    pieces = pieces.iter().flat_map(|p| polygon_minus_rect(p, m)).collect();
                }
                for p in pieces {
                    write_poly(&mut body, &p, true);
                }
            }
            if !body.is_empty() {
                out.push_str(&body);
                out.push_str(if even_odd { "f*\n" } else { "f\n" });
            }
        }
        if stroke {
            let mut body = String::new();
            for (k, sub) in path.subs.iter().enumerate() {
                if !touched[k] {
                    for &o in &sub.ops {
                        body.push_str(&String::from_utf8_lossy(self.original(o)));
                        body.push('\n');
                    }
                    if close && !sub.closed {
                        body.push_str("h\n");
                    }
                    continue;
                }
                let p = &dev[k];
                let mut segs: Vec<((f64, f64), (f64, f64))> = p.windows(2).map(|w| (w[0], w[1])).collect();
                if (sub.closed || close) && p.len() > 1 {
                    segs.push((p[p.len() - 1], p[0]));
                }
                for m in &r.marks {
                    let grown = m.grow(half);
                    segs = segs.iter().flat_map(|&(a, b)| segment_minus_rect(a, b, &grown)).collect();
                }
                // Consecutive pieces that meet are drawn as one line.
                let mut line: Vec<(f64, f64)> = Vec::new();
                for (a, b) in segs {
                    if line.last().is_some_and(|l| (l.0 - a.0).abs() < 1e-9 && (l.1 - a.1).abs() < 1e-9) {
                        line.push(b);
                    } else {
                        if line.len() > 1 {
                            write_poly(&mut body, &line, false);
                        }
                        line = vec![a, b];
                    }
                }
                if line.len() > 1 {
                    write_poly(&mut body, &line, false);
                }
            }
            if !body.is_empty() {
                out.push_str(&body);
                out.push_str("S\n");
            }
        }
        if let Some((_, eo)) = path.clip {
            // The clip applies after the painting, with the original path.
            for &o in &path.ops {
                out.push_str(&String::from_utf8_lossy(self.original(o)));
                out.push('\n');
            }
            out.push_str(if eo { "W* n" } else { "W n" });
        }
        for &o in &path.ops {
            self.set(o, Vec::new());
        }
        if let Some((w, _)) = path.clip {
            self.set(w, Vec::new());
        }
        self.set(i, out.trim_end().as_bytes().to_vec());
        Ok(())
    }

    fn xobject(&mut self, r: &mut Redactor, i: usize, name: &[u8]) -> Result<(), Unsupported> {
        let xo = self.resources.get(b"XObject").ok().map(|o| deref(r.doc, o)).and_then(|o| o.as_dict().ok()).cloned();
        let Some(id) = xo.as_ref().and_then(|d| d.get(name).ok()).and_then(|o| o.as_reference().ok()) else { return Ok(()) };
        r.drawn.insert(id);
        let Ok(Object::Stream(stream)) = r.doc.get_object(id) else { return Ok(()) };
        let subtype = stream.dict.get(b"Subtype").ok().and_then(|o| o.as_name().ok()).unwrap_or(b"").to_vec();
        match subtype.as_slice() {
            b"Image" => self.image(r, i, id),
            b"Form" => self.form(r, i, id),
            _ => Ok(()),
        }
    }

    fn image(&mut self, r: &mut Redactor, i: usize, id: ObjectId) -> Result<(), Unsupported> {
        let ctm = self.gs.ctm;
        let area = Rect::new(0.0, 0.0, 1.0, 1.0).transform(&ctm);
        if !r.touches(&area) {
            return Ok(());
        }
        r.replaced.insert(id);
        r.report.images += 1;
        self.removed();
        if r.inside_one(&area) {
            self.set(i, Vec::new());
            return Ok(());
        }
        let Some(inv) = ctm.invert() else {
            self.set(i, Vec::new());
            return Ok(());
        };
        // The marks in the image's unit square (y up), clipped to it.
        let regions: Vec<Rect> = r.marks.iter().filter(|m| m.intersects(&area)).filter_map(|m| m.transform(&inv).intersection(&Rect::new(0.0, 0.0, 1.0, 1.0))).collect();
        let edited = images::black_out(r.doc, id, &regions, &self.resources).ok_or(Unsupported("image"))?;
        let new_id = r.doc.add_object(edited);
        let new_name = self.add_xobject(r, new_id);
        self.set(i, format!("/{} Do", String::from_utf8_lossy(&new_name)));
        Ok(())
    }

    /// Adds an XObject to the resources under a new name.
    fn add_xobject(&mut self, r: &mut Redactor, id: ObjectId) -> Vec<u8> {
        let mut xo = self.resources.get(b"XObject").ok().map(|o| deref(r.doc, o)).and_then(|o| o.as_dict().ok()).cloned().unwrap_or_default();
        let name = r.fresh_name(&xo);
        xo.set(name.clone(), Object::Reference(id));
        self.resources.set("XObject", Object::Dictionary(xo));
        self.res_changed = true;
        name
    }

    fn form(&mut self, r: &mut Redactor, i: usize, id: ObjectId) -> Result<(), Unsupported> {
        let Ok(Object::Stream(stream)) = r.doc.get_object(id) else { return Ok(()) };
        let stream = stream.clone();
        let m: Vec<f64> = stream.dict.get(b"Matrix").ok().and_then(|o| o.as_array().ok()).map(|a| a.iter().filter_map(f).collect()).unwrap_or_default();
        let matrix = Matrix::from_operands(&m).unwrap_or(Matrix::IDENTITY);
        let ctm = matrix.then(&self.gs.ctm);
        let bbox: Vec<f64> = stream.dict.get(b"BBox").ok().map(|o| deref(r.doc, o)).and_then(|o| o.as_array().ok()).map(|a| a.iter().filter_map(f).collect()).unwrap_or_default();
        let area = if bbox.len() == 4 { Some(Rect::new(bbox[0], bbox[1], bbox[2], bbox[3]).transform(&ctm)) } else { None };
        // Glyphs are collected inside every form; otherwise only forms under a mark are read.
        let collecting = r.glyphs.is_some();
        if !collecting && area.is_some_and(|a| !r.touches(&a)) {
            return Ok(());
        }
        if !r.marks.is_empty() && area.is_some_and(|a| r.inside_one(&a)) {
            r.replaced.insert(id);
            self.removed();
            r.report.paths += 1;
            self.set(i, Vec::new());
            return Ok(());
        }
        if r.forms.contains(&id) || r.forms.len() >= MAX_DEPTH {
            return Err(Unsupported("content"));
        }
        let data = if stream.dict.has(b"Filter") { stream.decompressed_content().map_err(|_| Unsupported("content"))? } else { stream.content.clone() };
        let resources = match stream.dict.get(b"Resources").ok().map(|o| deref(r.doc, o)) {
            Some(Object::Dictionary(d)) => d.clone(),
            _ => self.resources.clone(),
        };
        let mut gs = self.gs.clone();
        gs.ctm = ctm;
        r.forms.push(id);
        let clip = match (area, r.boxes.last()) {
            (Some(a), Some(outer)) => a.intersection(outer).unwrap_or(Rect::new(a.x0, a.y0, a.x0, a.y0)),
            (Some(a), None) => a,
            (None, Some(outer)) => *outer,
            (None, None) => Rect::new(f64::NEG_INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::INFINITY),
        };
        r.boxes.push(clip);
        let done = r.process_gs(&data, resources, gs);
        r.boxes.pop();
        r.forms.pop();
        let done = done?;
        if !done.changed {
            return Ok(());
        }
        r.replaced.insert(id);
        self.removed();
        let mut dict = stream.dict.clone();
        for k in [b"Length".as_slice(), b"Filter", b"DecodeParms", b"Metadata", b"PieceInfo"] {
            dict.remove(k);
        }
        dict.set("Resources", Object::Dictionary(done.resources));
        let mut copy = Stream::new(dict, done.content);
        let _ = copy.compress();
        let new_id = r.doc.add_object(copy);
        let new_name = self.add_xobject(r, new_id);
        self.set(i, format!("/{} Do", String::from_utf8_lossy(&new_name)));
        Ok(())
    }

    fn inline_image(&mut self, r: &mut Redactor, i: usize) -> Result<(), Unsupported> {
        let area = Rect::new(0.0, 0.0, 1.0, 1.0).transform(&self.gs.ctm);
        if !r.touches(&area) {
            return Ok(());
        }
        if r.inside_one(&area) {
            r.report.images += 1;
            self.removed();
            self.set(i, Vec::new());
            return Ok(());
        }
        Err(Unsupported("image"))
    }

    /// A marked-content sequence around something removed: its alternate
    /// texts (which may spell it out) go.
    fn strip_alternate_texts(&mut self, bdc: usize) {
        let ops = self.ops;
        let op = &ops[bdc];
        if op.operator != "BDC" {
            return;
        }
        let Some(Object::Dictionary(props)) = op.operands.get(1) else { return };
        if ![b"ActualText".as_slice(), b"Alt", b"E"].iter().any(|k| props.has(k)) {
            return;
        }
        let mut props = props.clone();
        for k in [b"ActualText".as_slice(), b"Alt", b"E"] {
            props.remove(k);
        }
        let s = write_op("BDC", &[op.operands[0].clone(), Object::Dictionary(props)]);
        self.set(bdc, s);
    }
}

