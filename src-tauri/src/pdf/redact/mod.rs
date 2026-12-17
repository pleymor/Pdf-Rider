//! Redaction: what lies under the areas the user marked is removed from the
//! document, not covered. See `commands::redact::apply_redactions`.
//!
//! On each marked page (`content`): the text, drawings and images under a
//! mark leave the page content, then a black box is drawn over the mark. A
//! page that cannot be redacted exactly (a font that cannot be measured, an
//! image that cannot be edited, under a mark) is saved as a picture instead,
//! once the user has agreed (`plan` tells which). Then, in the whole
//! document: the annotations and form fields under a mark are removed, the
//! XMP metadata is dropped, and the marked text is taken out of the document
//! information, outlines, alternate texts and every other text string.

pub mod content;
pub mod core14;
pub mod fonts;
pub mod geom;
pub mod images;
pub mod lexer;

use std::collections::{BTreeMap, HashSet};

use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream, StringFormat};
use serde::{Deserialize, Serialize};

use content::{covered, Redactor, Unsupported};
use geom::{Matrix, Rect};

/// An area to redact, in the page's default user space (PDF points, origin
/// bottom-left, before the page's /Rotate): (x, y) is its bottom-left corner.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Mark {
    pub page: u32,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Mark {
    pub fn rect(&self) -> Rect {
        Rect::new(self.x, self.y, self.x + self.width, self.y + self.height)
    }
}

/// A page saved as a picture: what the viewer drew of it, the marks blacked
/// out, as a JPEG covering `bbox` ([x0, y0, x1, y1] in default user space).
#[derive(Debug, Clone)]
pub struct RasterPage {
    pub page: u32,
    pub jpeg: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub bbox: [f64; 4],
}

/// A page whose marks cannot be redacted exactly in its content (a font that
/// cannot be measured, an image that cannot be edited): it is saved as a
/// picture, once the user has agreed.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NeedsImage {
    pub page: u32,
    pub reason: String,
}

/// What was removed.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub pages: usize,
    pub glyphs: usize,
    pub images: usize,
    pub paths: usize,
    pub annotations: usize,
    pub rasterized: usize,
}

/// A glyph drawn on a page: its character code and the box it takes in
/// default user space.
#[derive(Debug, Clone, PartialEq)]
pub struct Glyph {
    pub code: u32,
    pub rect: Rect,
}

/// The XObject name of a page saved as a picture.
const PAGE_IMAGE_KEY: &str = "PdfRiderRedactedPage";

fn deref<'a>(doc: &'a Document, o: &'a Object) -> &'a Object {
    match o {
        Object::Reference(r) => doc.get_object(*r).unwrap_or(o),
        _ => o,
    }
}

/// The marks of each page, as rectangles (empty or invalid ones left out).
fn by_page(marks: &[Mark]) -> BTreeMap<u32, Vec<Rect>> {
    let mut map: BTreeMap<u32, Vec<Rect>> = BTreeMap::new();
    for m in marks {
        let r = m.rect();
        if [r.x0, r.y0, r.x1, r.y1].iter().all(|v| v.is_finite()) && r.width() > 0.0 && r.height() > 0.0 {
            map.entry(m.page).or_default().push(r);
        }
    }
    map
}

/// The page's resources (its own or inherited), as a dictionary.
fn page_resources(doc: &Document, page_id: ObjectId) -> Dictionary {
    let mut cur = page_id;
    for _ in 0..32 {
        let Ok(d) = doc.get_dictionary(cur) else { break };
        if let Ok(r) = d.get(b"Resources") {
            return deref(doc, r).as_dict().cloned().unwrap_or_default();
        }
        match d.get(b"Parent").and_then(Object::as_reference) {
            Ok(p) => cur = p,
            Err(_) => break,
        }
    }
    Dictionary::new()
}

/// The page's content streams, decoded, as one stream.
fn page_content(doc: &Document, page_id: ObjectId) -> Result<Vec<u8>, Unsupported> {
    let mut out = Vec::new();
    for id in doc.get_page_contents(page_id) {
        let s = doc.get_object(id).and_then(Object::as_stream).map_err(|_| Unsupported("content"))?;
        let data = if s.dict.has(b"Filter") { s.decompressed_content().map_err(|_| Unsupported("content"))? } else { s.content.clone() };
        out.extend_from_slice(&data);
        out.push(b'\n');
    }
    Ok(out)
}

/// The black boxes drawn over the marks (an artifact: not read aloud).
fn black_boxes(marks: &[Rect]) -> String {
    let mut s = String::from("/Artifact BMC\nq\n0 g\n");
    for m in marks {
        s.push_str(&format!("{} {} {} {} re\n", lexer::num(m.x0), lexer::num(m.y0), lexer::num(m.width()), lexer::num(m.height())));
    }
    s.push_str("f\nQ\nEMC\n");
    s
}

fn set_page(doc: &mut Document, page_id: ObjectId, content: Vec<u8>, resources: Dictionary) -> Result<(), String> {
    let mut stream = Stream::new(dictionary! {}, content);
    let _ = stream.compress();
    let id = doc.add_object(stream);
    let page = doc.get_object_mut(page_id).and_then(Object::as_dict_mut).map_err(|e| e.to_string())?;
    page.set("Contents", Object::Reference(id));
    page.set("Resources", Object::Dictionary(resources));
    // A thumbnail shows the page as it was.
    for k in [b"Thumb".as_slice(), b"PieceInfo", b"Metadata"] {
        page.remove(k);
    }
    Ok(())
}

/// Redacts one page's content. Its report and the objects replaced (see
/// `Redactor::replaced`), or why it cannot be done exactly.
fn redact_page(doc: &mut Document, page_id: ObjectId, marks: &[Rect]) -> Result<(Report, HashSet<ObjectId>), Unsupported> {
    let data = page_content(doc, page_id)?;
    let resources = page_resources(doc, page_id);
    let mut red = Redactor::new(doc, marks.to_vec());
    let done = red.process(&data, resources, Matrix::IDENTITY)?;
    let report = red.report.clone();
    let replaced = std::mem::take(&mut red.replaced);
    // The page's own content is isolated (whatever state it leaves behind),
    // then the black boxes are drawn in the default user space.
    let mut c = b"q\n".to_vec();
    c.extend_from_slice(&done.content);
    c.extend_from_slice(b"\nQ\n");
    c.extend_from_slice(black_boxes(marks).as_bytes());
    set_page(doc, page_id, c, done.resources).map_err(|_| Unsupported("content"))?;
    Ok((report, replaced))
}

/// The XObjects and patterns named in `resources`.
fn named_objects(doc: &Document, resources: &Dictionary) -> Vec<ObjectId> {
    [b"XObject".as_slice(), b"Pattern"]
        .iter()
        .filter_map(|k| resources.get(k).ok().map(|o| deref(doc, o)).and_then(|o| o.as_dict().ok()))
        .flat_map(|d| d.iter().filter_map(|(_, v)| v.as_reference().ok()))
        .collect()
}

/// The XObjects and patterns the document draws: on its pages (in their forms)
/// and in its annotations' appearances. When a page cannot be read, all that
/// its resources name counts as drawn.
fn drawn_objects(doc: &Document) -> HashSet<ObjectId> {
    let mut copy = doc.clone();
    let mut drawn = HashSet::new();
    for (_, page_id) in copy.get_pages() {
        let resources = page_resources(&copy, page_id);
        let mut appearances = Vec::new();
        if let Some(Object::Array(annots)) = copy.get_dictionary(page_id).ok().and_then(|p| p.get(b"Annots").ok()).map(|a| deref(&copy, a).clone()) {
            for a in annots {
                let Some(ap) = deref(&copy, &a).as_dict().ok().and_then(|d| d.get(b"AP").ok()).and_then(|ap| deref(&copy, ap).as_dict().ok()) else { continue };
                for (_, v) in ap.iter() {
                    match deref(&copy, v) {
                        Object::Dictionary(states) => appearances.extend(states.iter().filter_map(|(_, s)| s.as_reference().ok())),
                        _ => appearances.extend(v.as_reference().ok()),
                    }
                }
            }
        }
        // Each appearance is drawn as a form would be.
        let mut xo = Dictionary::new();
        let mut c = String::new();
        for (k, id) in appearances.iter().enumerate() {
            xo.set(format!("Ap{k}"), Object::Reference(*id));
            c.push_str(&format!("/Ap{k} Do\n"));
        }
        let content = page_content(&copy, page_id);
        let mut red = Redactor::new(&mut copy, Vec::new());
        red.glyphs = Some(Vec::new());
        let read = content.map_err(|_| ()).and_then(|data| red.process(&data, resources.clone(), Matrix::IDENTITY).map_err(|_| ()));
        let aps = red.process(c.as_bytes(), dictionary! { "XObject" => xo }, Matrix::IDENTITY);
        drawn.extend(red.drawn.drain());
        if read.is_err() || aps.is_err() {
            drawn.extend(named_objects(&copy, &resources));
            drawn.extend(appearances);
        }
    }
    drawn
}

/// An object that draws nothing, in place of `id` (an XObject or a pattern).
fn nothing_like(doc: &Document, id: ObjectId) -> Object {
    let pattern = doc.get_object(id).ok().and_then(|o| o.as_stream().ok()).is_some_and(|s| s.dict.has(b"PatternType"));
    let zero = || vec![0.into(), 0.into(), 1.into(), 1.into()];
    let dict = if pattern {
        dictionary! { "Type" => "Pattern", "PatternType" => 1, "PaintType" => 1, "TilingType" => 1, "BBox" => zero(), "XStep" => 1, "YStep" => 1, "Resources" => Dictionary::new() }
    } else {
        dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => zero() }
    };
    Object::Stream(Stream::new(dict, Vec::new()))
}

/// Replaces the page's content with its picture.
fn rasterize_page(doc: &mut Document, page_id: ObjectId, raster: &RasterPage, marks: &[Rect]) -> Result<(), String> {
    let img = image::load_from_memory_with_format(&raster.jpeg, image::ImageFormat::Jpeg).map_err(|e| format!("page {}: {e}", raster.page))?;
    let colour = match img.color() {
        image::ColorType::L8 => "DeviceGray",
        image::ColorType::Rgb8 => "DeviceRGB",
        other => return Err(format!("page {}: unexpected picture ({other:?})", raster.page)),
    };
    if (img.width(), img.height()) != (raster.width, raster.height) {
        return Err(format!("page {}: the picture is {}×{}, not {}×{}", raster.page, img.width(), img.height(), raster.width, raster.height));
    }
    let stream = Stream::new(
        dictionary! {
            "Type" => "XObject", "Subtype" => "Image",
            "Width" => img.width() as i64, "Height" => img.height() as i64,
            "ColorSpace" => colour, "BitsPerComponent" => 8, "Filter" => "DCTDecode",
        },
        raster.jpeg.clone(),
    );
    let id = doc.add_object(stream);
    let [x0, y0, x1, y1] = raster.bbox;
    let mut c = format!(
        "q\n{} 0 0 {} {} {} cm\n/{PAGE_IMAGE_KEY} Do\nQ\n",
        lexer::num(x1 - x0), lexer::num(y1 - y0), lexer::num(x0), lexer::num(y0)
    );
    c.push_str(&black_boxes(marks));
    set_page(doc, page_id, c.into_bytes(), dictionary! { "XObject" => dictionary! { PAGE_IMAGE_KEY => id } })
}

/// Normalised /Rect of an annotation.
fn annot_rect(doc: &Document, d: &Dictionary) -> Option<Rect> {
    let arr = deref(doc, d.get(b"Rect").ok()?).as_array().ok()?;
    let v: Vec<f64> = arr.iter().filter_map(|o| match deref(doc, o) {
        Object::Integer(i) => Some(*i as f64),
        Object::Real(r) => Some(*r as f64),
        _ => None,
    }).collect();
    (v.len() == 4).then(|| Rect::new(v[0], v[1], v[2], v[3]))
}

/// Removes the page's annotations under a mark (all of them when `all`),
/// with their pop-ups. Returns how many, and the form widgets among them.
fn remove_annotations(doc: &mut Document, page_id: ObjectId, marks: &[Rect], all: bool) -> (usize, HashSet<ObjectId>) {
    let annots: Vec<Object> = doc.get_dictionary(page_id).ok()
        .and_then(|p| p.get(b"Annots").ok())
        .and_then(|a| deref(doc, a).as_array().ok())
        .cloned()
        .unwrap_or_default();
    if annots.is_empty() {
        return (0, HashSet::new());
    }
    let mut removed_ids = HashSet::new();
    let mut widgets = HashSet::new();
    let mut gone = vec![false; annots.len()];
    for (k, a) in annots.iter().enumerate() {
        let Some(d) = deref(doc, a).as_dict().ok() else { continue };
        let hit = all || annot_rect(doc, d).is_some_and(|r| marks.iter().any(|m| m.intersects(&r)));
        if hit {
            gone[k] = true;
            if let Object::Reference(id) = a {
                removed_ids.insert(*id);
                if d.get(b"Subtype").ok().and_then(|o| o.as_name().ok()) == Some(b"Widget") {
                    widgets.insert(*id);
                }
            }
        }
    }
    // Pop-ups of removed annotations go with them.
    for (k, a) in annots.iter().enumerate() {
        let Some(d) = deref(doc, a).as_dict().ok() else { continue };
        if let Ok(Object::Reference(parent)) = d.get(b"Parent") {
            if removed_ids.contains(parent) && d.get(b"Subtype").ok().and_then(|o| o.as_name().ok()) == Some(b"Popup") {
                gone[k] = true;
            }
        }
    }
    let count = gone.iter().filter(|g| **g).count();
    // What else points at them (the structure tree, replies, the field tree)
    // finds an empty, hidden annotation: their appearances leave the file.
    for (a, g) in annots.iter().zip(&gone) {
        if let (Object::Reference(id), true) = (a, *g) {
            doc.objects.insert(*id, Object::Dictionary(dictionary! {
                "Type" => "Annot", "Subtype" => "Square", "Rect" => vec![0.into(), 0.into(), 0.into(), 0.into()], "F" => 2,
            }));
        }
    }
    let keep: Vec<Object> = annots.into_iter().zip(&gone).filter(|(_, g)| !**g).map(|(a, _)| a).collect();
    if let Ok(page) = doc.get_object_mut(page_id).and_then(Object::as_dict_mut) {
        if keep.is_empty() { page.remove(b"Annots"); } else { page.set("Annots", Object::Array(keep)); }
    }
    (count, widgets)
}

/// Takes the removed widgets out of the form's field tree; fields left without
/// widgets go too.
fn prune_fields(doc: &mut Document, removed: &HashSet<ObjectId>) {
    if removed.is_empty() {
        return;
    }
    fn prune(doc: &mut Document, list: Vec<Object>, removed: &HashSet<ObjectId>, depth: usize) -> Vec<Object> {
        let mut out = Vec::new();
        for item in list {
            let Object::Reference(id) = item else { out.push(item); continue };
            if removed.contains(&id) {
                continue;
            }
            let kids = doc.get_dictionary(id).ok().and_then(|d| d.get(b"Kids").ok()).and_then(|k| deref(doc, k).as_array().ok()).cloned();
            if let (Some(kids), true) = (kids, depth < 32) {
                let had = !kids.is_empty();
                let left = prune(doc, kids, removed, depth + 1);
                if had && left.is_empty() {
                    continue;
                }
                if let Ok(d) = doc.get_object_mut(id).and_then(Object::as_dict_mut) {
                    d.set("Kids", Object::Array(left));
                }
            }
            out.push(Object::Reference(id));
        }
        out
    }
    let Some(cat_id) = doc.trailer.get(b"Root").and_then(Object::as_reference).ok() else { return };
    let acro = doc.get_dictionary(cat_id).ok().and_then(|c| c.get(b"AcroForm").ok()).cloned();
    let (acro_id, mut acro_dict) = match acro {
        Some(Object::Reference(id)) => match doc.get_dictionary(id) {
            Ok(d) => (Some(id), d.clone()),
            Err(_) => return,
        },
        Some(Object::Dictionary(d)) => (None, d),
        _ => return,
    };
    let fields = acro_dict.get(b"Fields").ok().and_then(|f| deref(doc, f).as_array().ok()).cloned().unwrap_or_default();
    let fields = prune(doc, fields, removed, 0);
    acro_dict.set("Fields", Object::Array(fields));
    if let Ok(co) = acro_dict.get(b"CO").and_then(Object::as_array) {
        let co: Vec<Object> = co.iter().filter(|o| !matches!(o, Object::Reference(id) if removed.contains(id))).cloned().collect();
        acro_dict.set("CO", Object::Array(co));
    }
    match acro_id {
        Some(id) => {
            doc.objects.insert(id, Object::Dictionary(acro_dict));
        }
        None => {
            if let Ok(c) = doc.get_object_mut(cat_id).and_then(Object::as_dict_mut) {
                c.set("AcroForm", Object::Dictionary(acro_dict));
            }
        }
    }
}

/// XMP metadata (which repeats the document information, and may hold more)
/// and private application data leave the document.
fn strip_metadata(doc: &mut Document) {
    for o in doc.objects.values_mut() {
        let d = match o {
            Object::Dictionary(d) => d,
            Object::Stream(s) => &mut s.dict,
            _ => continue,
        };
        d.remove(b"Metadata");
        d.remove(b"PieceInfo");
    }
}

fn lower(c: char) -> char {
    c.to_lowercase().next().unwrap_or(c)
}

/// `text` without the occurrences of `terms` (lower-cased chars), case
/// ignored. None when there is none.
fn without_terms(text: &str, terms: &[Vec<char>]) -> Option<String> {
    let chars: Vec<char> = text.chars().collect();
    let low: Vec<char> = chars.iter().map(|&c| lower(c)).collect();
    let mut cut = vec![false; chars.len()];
    for t in terms {
        if t.is_empty() || t.len() > low.len() {
            continue;
        }
        // A term that starts (ends) with a letter or digit is cut only where a
        // word starts (ends): "Lee" leaves "Sleep" alone.
        let word = |c: Option<&char>| c.is_some_and(|c| c.is_alphanumeric());
        let (open, close) = (word(t.first()), word(t.last()));
        for i in 0..=low.len() - t.len() {
            let before = i.checked_sub(1).and_then(|k| low.get(k));
            if low[i..i + t.len()] == t[..] && !(open && word(before)) && !(close && word(low.get(i + t.len()))) {
                cut[i..i + t.len()].iter_mut().for_each(|c| *c = true);
            }
        }
    }
    if !cut.iter().any(|c| *c) {
        return None;
    }
    Some(chars.iter().zip(&cut).filter(|(_, c)| !**c).map(|(ch, _)| *ch).collect())
}

/// A text string: PDFDocEncoding-compatible ASCII as is, anything else in UTF-16BE.
fn text_string(s: &str) -> Object {
    if s.is_ascii() {
        Object::String(s.as_bytes().to_vec(), StringFormat::Literal)
    } else {
        let mut b = vec![0xFE, 0xFF];
        for u in s.encode_utf16() {
            b.extend_from_slice(&u.to_be_bytes());
        }
        Object::String(b, StringFormat::Hexadecimal)
    }
}

/// The keys whose strings are text a reader sees (document information,
/// outlines, annotations, form fields, structure). Other strings (appearance
/// settings, names, scripts) are left: cutting words out of them would break
/// the document.
const TEXT_KEYS: &[&[u8]] = &[
    b"Title", b"Subject", b"Author", b"Keywords", b"Creator", b"Producer",
    b"Contents", b"Subj", b"T", b"TU", b"TM", b"V", b"DV", b"Opt", b"CA", b"RC", b"AC",
    b"Alt", b"ActualText", b"E", b"Desc", b"UF",
];

/// The strings of `o` (an array of them, for /Opt) without `terms`. True when
/// one changed.
fn scrub_strings(o: &mut Object, terms: &[Vec<char>], depth: usize) -> bool {
    match o {
        Object::String(bytes, _) => match crate::pdf::writer::pdf_text_to_string(bytes).and_then(|t| without_terms(&t, terms)) {
            Some(clean) => {
                *o = text_string(&clean);
                true
            }
            None => false,
        },
        Object::Array(a) if depth < 4 => a.iter_mut().fold(false, |c, v| scrub_strings(v, terms, depth + 1) | c),
        _ => false,
    }
}

fn scrub(o: &mut Object, terms: &[Vec<char>], depth: usize) {
    if depth > 64 {
        return;
    }
    let d = match o {
        Object::Array(a) => return a.iter_mut().for_each(|v| scrub(v, terms, depth + 1)),
        Object::Dictionary(d) => d,
        Object::Stream(s) => &mut s.dict,
        _ => return,
    };
    let mut rich_changed = false;
    for (k, v) in d.iter_mut() {
        if TEXT_KEYS.contains(&k.as_slice()) {
            let changed = scrub_strings(v, terms, 0);
            rich_changed |= changed && k == b"RC";
        } else if matches!(v, Object::Array(_) | Object::Dictionary(_)) {
            scrub(v, terms, depth + 1);
        }
    }
    // Rich text repeats /Contents in markup: cut, it may no longer be valid.
    if rich_changed {
        d.remove(b"RC");
    }
}

/// The terms to cut, spaces squashed and lower-cased; under two characters
/// they are left (they would cut ordinary words).
fn term_chars(terms: &[String]) -> Vec<Vec<char>> {
    terms
        .iter()
        .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|t| t.chars().count() >= 2)
        .map(|t| t.chars().map(lower).collect())
        .collect()
}

/// `text` without `terms`, as in the document's other strings.
pub fn scrub_text(text: &str, terms: &[String]) -> String {
    without_terms(text, &term_chars(terms)).unwrap_or_else(|| text.to_owned())
}

/// Takes `terms` (the text the marks covered) out of the document's text
/// strings (`TEXT_KEYS`): its information, outlines, annotations, field values,
/// alternate texts. Terms under two characters are left (they would cut ordinary words).
fn scrub_terms(doc: &mut Document, terms: &[String]) {
    let terms = term_chars(terms);
    if terms.is_empty() {
        return;
    }
    let encrypt = doc.trailer.get(b"Encrypt").and_then(Object::as_reference).ok();
    for (id, o) in doc.objects.iter_mut() {
        if Some(*id) == encrypt {
            continue;
        }
        scrub(o, &terms, 0);
    }
}

/// The pages whose marks need them saved as pictures (and why).
pub fn plan(doc: &Document, marks: &[Mark]) -> Vec<NeedsImage> {
    let mut copy = doc.clone();
    let pages = copy.get_pages();
    let mut out = Vec::new();
    for (page, rects) in by_page(marks) {
        let Some(&id) = pages.get(&page) else { continue };
        if let Err(Unsupported(reason)) = redact_page(&mut copy, id, &rects) {
            out.push(NeedsImage { page, reason: reason.into() });
        }
    }
    out
}

/// Removes from `doc` what lies under `marks` and draws a black box over
/// each. `raster` holds the pages to save as pictures; `terms` the text the
/// marks covered, taken out of the document's other text strings. An error
/// `REDACT_NEEDS_IMAGE:<page>` when a page needs a picture it was not given.
pub fn redact_document(doc: &mut Document, marks: &[Mark], raster: &[RasterPage], terms: &[String]) -> Result<Report, String> {
    let pages = doc.get_pages();
    let mut report = Report::default();
    let mut widgets = HashSet::new();
    let mut replaced = HashSet::new();
    for (page, rects) in by_page(marks) {
        let id = *pages.get(&page).ok_or_else(|| format!("page {page} not found in document"))?;
        let all = if let Some(r) = raster.iter().find(|r| r.page == page) {
            replaced.extend(named_objects(doc, &page_resources(doc, id)));
            rasterize_page(doc, id, r, &rects)?;
            report.rasterized += 1;
            true
        } else {
            let (r, gone) = redact_page(doc, id, &rects).map_err(|_| format!("REDACT_NEEDS_IMAGE:{page}"))?;
            replaced.extend(gone);
            report.glyphs += r.glyphs;
            report.images += r.images;
            report.paths += r.paths;
            false
        };
        let (n, w) = remove_annotations(doc, id, &rects, all);
        report.annotations += n;
        widgets.extend(w);
        report.pages += 1;
    }
    prune_fields(doc, &widgets);
    // What the marks replaced stays named in shared or inherited resources:
    // what no page draws any more is emptied, so that it leaves the file.
    if !replaced.is_empty() {
        let drawn = drawn_objects(doc);
        for id in replaced.difference(&drawn) {
            let nothing = nothing_like(doc, *id);
            doc.objects.insert(*id, nothing);
        }
    }
    strip_metadata(doc);
    scrub_terms(doc, terms);
    Ok(report)
}

/// The glyphs a page draws (in its content and its forms), where they are.
#[cfg(test)]
pub fn glyphs(doc: &Document, page: u32) -> Result<Vec<Glyph>, String> {
    scan(doc, page).map(|(g, _)| g)
}

/// The glyphs a page draws, and where text it cannot measure may lie.
fn scan(doc: &Document, page: u32) -> Result<(Vec<Glyph>, Vec<Rect>), String> {
    let mut copy = doc.clone();
    let id = *copy.get_pages().get(&page).ok_or_else(|| format!("page {page} not found"))?;
    let data = page_content(&copy, id).map_err(|u| u.0.to_string())?;
    let resources = page_resources(&copy, id);
    let mut red = Redactor::new(&mut copy, Vec::new());
    red.glyphs = Some(Vec::new());
    red.process(&data, resources, Matrix::IDENTITY).map_err(|u| u.0.to_string())?;
    Ok((red.glyphs.take().unwrap_or_default(), std::mem::take(&mut red.unmeasured)))
}

/// How many glyphs of `doc` still lie under `marks` (0 once redacted), with
/// each run of text in a font that cannot be measured that may reach one.
/// Pages whose content cannot be read count as one.
pub fn glyphs_left_under(doc: &Document, marks: &[Mark]) -> usize {
    by_page(marks)
        .into_iter()
        .map(|(page, rects)| match scan(doc, page) {
            Ok((g, unmeasured)) => {
                g.iter().filter(|g| covered(&rects, &g.rect)).count()
                    + unmeasured.iter().filter(|b| rects.iter().any(|m| m.intersects(b))).count()
            }
            Err(_) => 1,
        })
        .sum()
}

#[cfg(test)]
mod tests;
