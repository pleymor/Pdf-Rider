//! The fonts installed on this computer, for Edit text (#66): when the
//! document's own font lacks a character of an edited line, the line is
//! written in the same family taken from Windows (Arial, Calibri, Times New
//! Roman...), or else in the usual Windows font of its kind, embedded as a
//! subset. Only TrueType outlines whose licence allows embedding and
//! subsetting are used; otherwise the caller falls back to a standard font.

use std::collections::{BTreeMap, BTreeSet};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use lopdf::{dictionary, Document, Object, ObjectId, Stream, StringFormat};
use ttf_parser::{Face, Permissions, Tag};

/// The kind of a font, as its standard fallback is chosen.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Class {
    Sans,
    Serif,
    Mono,
}

/// Class, bold and italic of a standard font name ("Times-BoldItalic").
pub fn style_of_standard(name: &str) -> (Class, bool, bool) {
    let class = if name.starts_with("Times") {
        Class::Serif
    } else if name.starts_with("Courier") {
        Class::Mono
    } else {
        Class::Sans
    };
    (class, name.contains("Bold"), name.contains("Italic") || name.contains("Oblique"))
}

/// One face installed on the system: its family, style, file and index in the file.
#[derive(Clone, Debug, PartialEq)]
pub struct Installed {
    /// As CSS and the user know it ("Calibri Light").
    pub family: String,
    key: String,
    bold: bool,
    italic: bool,
    path: PathBuf,
    index: u32,
}

/// Letters and digits, lower case: how family names are compared.
fn key(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// The faces a Fonts registry entry names, with their index in the file:
/// "Arial Bold (TrueType)", "Cambria & Cambria Math (TrueType)".
pub fn registry_faces(entry: &str) -> Vec<(String, u32)> {
    let name = match entry.rfind(" (") {
        Some(i) if entry.ends_with(')') => &entry[..i],
        _ => entry,
    };
    name.split(" & ").map(str::trim).filter(|n| !n.is_empty()).enumerate().map(|(i, n)| (n.to_string(), i as u32)).collect()
}

/// Family, bold and italic of a face name: "Arial Bold Italic" → ("Arial", true, true).
pub fn face_style(name: &str) -> (String, bool, bool) {
    let mut words: Vec<&str> = name.split_whitespace().collect();
    let (mut bold, mut italic) = (false, false);
    while let Some(last) = words.last() {
        match last.to_ascii_lowercase().as_str() {
            "bold" => bold = true,
            "italic" | "oblique" => italic = true,
            "regular" => {}
            _ => break,
        }
        words.pop();
    }
    (words.join(" "), bold, italic)
}

/// Words of a PostScript style: "BoldItalicMT" → ["Bold", "Italic", "MT"].
fn style_words(s: &str) -> Vec<String> {
    let mut words: Vec<String> = Vec::new();
    let mut prev_lower = false;
    for c in s.chars() {
        if !c.is_alphanumeric() {
            prev_lower = false;
            words.push(String::new());
            continue;
        }
        if c.is_uppercase() && prev_lower || words.is_empty() {
            words.push(String::new());
        }
        words.last_mut().unwrap().push(c);
        prev_lower = c.is_lowercase();
    }
    words.retain(|w| !w.is_empty());
    words
}

/// Family key, bold and italic of a PDF base font name:
/// "ABCDEF+TimesNewRomanPS-BoldItalicMT" → ("timesnewroman", true, true),
/// "Calibri,Bold" → ("calibri", true, false), "Calibri-Light" → ("calibrilight", ...).
pub fn pdf_font_style(name: &str) -> (String, bool, bool) {
    let name = match name.split_once('+') {
        Some((tag, rest)) if tag.len() == 6 && tag.chars().all(|c| c.is_ascii_uppercase()) => rest,
        _ => name,
    };
    let (family, style) = name.split_once([',', '-']).unwrap_or((name, ""));
    let family = ["PSMT", "MT", "PS"].iter().find_map(|s| family.strip_suffix(s)).unwrap_or(family);
    let (mut bold, mut italic) = (false, false);
    let mut extra = String::new();
    for w in style_words(style) {
        match w.to_ascii_lowercase().as_str() {
            "bold" => bold = true,
            "italic" | "oblique" => italic = true,
            "mt" | "ps" | "psmt" | "regular" | "roman" => {}
            other => extra.push_str(other),
        }
    }
    (key(family) + &extra, bold, italic)
}

#[cfg(test)]
thread_local! {
    /// Tests of the standard fallback switch the installed fonts off.
    pub static OFF: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// The faces installed on this computer (Windows: the Fonts registry keys of
/// the machine and of the user), read once.
pub fn installed() -> &'static [Installed] {
    #[cfg(test)]
    if OFF.with(|o| o.get()) {
        return &[];
    }
    static ALL: OnceLock<Vec<Installed>> = OnceLock::new();
    ALL.get_or_init(read_installed)
}

#[cfg(windows)]
fn read_installed() -> Vec<Installed> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;
    let windir = std::env::var_os("WINDIR").or_else(|| std::env::var_os("SystemRoot")).map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    let dir = windir.join("Fonts");
    let mut all = Vec::new();
    for root in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        let Ok(fonts) = RegKey::predef(root).open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts") else { continue };
        for (entry, value) in fonts.enum_values().flatten() {
            let file = value.to_string();
            let file = file.trim_matches('"');
            let lower = file.to_ascii_lowercase();
            if !(lower.ends_with(".ttf") || lower.ends_with(".ttc")) {
                continue;
            }
            let path = if std::path::Path::new(file).is_absolute() { PathBuf::from(file) } else { dir.join(file) };
            for (face, index) in registry_faces(&entry) {
                let (family, bold, italic) = face_style(&face);
                all.push(Installed { key: key(&family), family, bold, italic, path: path.clone(), index });
            }
        }
    }
    all
}

#[cfg(not(windows))]
fn read_installed() -> Vec<Installed> {
    Vec::new()
}

/// Common Windows families of each kind, the usual one first: those a font
/// that is not installed may be replaced with.
fn class_families(class: Class) -> &'static [&'static str] {
    match class {
        Class::Sans => &["arial", "verdana", "tahoma", "segoeui", "calibri", "trebuchetms", "arialnarrow", "corbel", "candara"],
        Class::Serif => &["timesnewroman", "georgia", "cambria", "constantia", "palatinolinotype", "bookantiqua"],
        Class::Mono => &["couriernew", "consolas", "lucidaconsole"],
    }
}

/// The bytes of a font file, read once.
fn data(path: &Path) -> Option<Arc<Vec<u8>>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Arc<Vec<u8>>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if let Some(d) = cache.lock().ok()?.get(path) {
        return Some(d.clone());
    }
    let d = Arc::new(std::fs::read(path).ok()?);
    cache.lock().ok()?.insert(path.to_path_buf(), d.clone());
    Some(d)
}

/// How far the advances of face `f` are from `widths` (character → advance in
/// thousandths of an em, as the document's font has them): the mean relative
/// difference, `None` without enough characters to compare.
fn width_distance(f: &Installed, widths: &[(char, f64)]) -> Option<f64> {
    let d = data(&f.path)?;
    let face = Face::parse(&d, f.index).ok()?;
    let upem = face.units_per_em().max(1) as f64;
    let (mut diff, mut total, mut n) = (0.0, 0.0, 0);
    for &(c, w) in widths {
        let Some(adv) = face.glyph_index(c).and_then(|g| face.glyph_hor_advance(g)) else { continue };
        if w <= 0.0 {
            continue;
        }
        diff += (adv as f64 * 1000.0 / upem - w).abs();
        total += w;
        n += 1;
    }
    (n >= 3 && total > 0.0).then(|| diff / total)
}

/// The installed faces to try for a document font named `name`, best first:
/// its own family (closest style first); then the common families of its
/// kind, those whose advances are closest to `widths` (the document font's)
/// first, the usual one first when nothing can be compared.
pub fn candidates(name: &str, class: Class, bold: bool, italic: bool, widths: &[(char, f64)]) -> Vec<&'static Installed> {
    let (family, _, _) = pdf_font_style(name);
    let all = installed();
    let distance = |f: &Installed| (f.bold != bold) as u8 * 2 + (f.italic != italic) as u8;
    let faces_of = |wanted: &str| {
        let mut same: Vec<&'static Installed> = all.iter().filter(|f| f.key == wanted).collect();
        same.sort_by_key(|f| distance(f));
        same
    };
    let mut out = faces_of(&family);
    let mut others: Vec<(f64, usize, Vec<&'static Installed>)> = class_families(class)
        .iter()
        .filter(|k| **k != family)
        .map(|k| faces_of(k))
        .enumerate()
        .filter(|(_, faces)| !faces.is_empty())
        .map(|(i, faces)| (width_distance(faces[0], widths).unwrap_or(f64::MAX), i, faces))
        .collect();
    others.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
    out.extend(others.into_iter().flat_map(|(_, _, faces)| faces));
    out
}

/// An installed face, read and found fit to embed.
pub struct SystemFace {
    pub family: String,
    path: PathBuf,
    index: u32,
    data: Arc<Vec<u8>>,
    class: Class,
    italic: bool,
}

impl SystemFace {
    /// Reads `f` if it can be embedded: TrueType outlines, a licence that
    /// allows embedding and subsetting.
    pub fn open(f: &Installed, class: Class) -> Option<SystemFace> {
        let data = data(&f.path)?;
        let face = Face::parse(&data, f.index).ok()?;
        let fits = face.raw_face().table(Tag::from_bytes(b"glyf")).is_some()
            && !matches!(face.permissions(), Some(Permissions::Restricted))
            && face.is_subsetting_allowed();
        let italic = face.is_italic() || f.italic;
        fits.then(|| SystemFace { family: f.family.clone(), path: f.path.clone(), index: f.index, data, class, italic })
    }

    fn face(&self) -> Face<'_> {
        Face::parse(&self.data, self.index).expect("parsed when opened")
    }

    /// The glyph of `c`, if the face has one.
    pub fn glyph(&self, c: char) -> Option<u16> {
        self.face().glyph_index(c).map(|g| g.0).filter(|&g| g != 0)
    }

    /// The same face (file and index) as `other`.
    pub fn same(&self, other: &SystemFace) -> bool {
        self.path == other.path && self.index == other.index
    }
}

/// The installed face to write `text` in, for a document font named `name`:
/// the first candidate that can be embedded and has every character.
pub fn find(name: &str, class: Class, bold: bool, italic: bool, widths: &[(char, f64)], text: &str) -> Option<SystemFace> {
    candidates(name, class, bold, italic, widths)
        .into_iter()
        .filter_map(|f| SystemFace::open(f, class))
        .find(|f| text.chars().all(|c| f.glyph(c).is_some()))
}

/// The family of the installed face that would stand in for `name` (for the
/// app to draw the line as it will be written), if any.
pub fn similar_family(name: &str, class: Class, bold: bool, italic: bool, widths: &[(char, f64)]) -> Option<String> {
    candidates(name, class, bold, italic, widths).into_iter().find_map(|f| SystemFace::open(f, class)).map(|f| f.family)
}

// ── Subsetting ────────────────────────────────────────────────────────────────

fn be16(d: &[u8], o: usize) -> Option<u16> {
    d.get(o..o + 2).map(|b| u16::from_be_bytes([b[0], b[1]]))
}

fn be32(d: &[u8], o: usize) -> Option<u32> {
    d.get(o..o + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
}

fn checksum(d: &[u8]) -> u32 {
    d.chunks(4).fold(0u32, |s, c| {
        let mut b = [0u8; 4];
        b[..c.len()].copy_from_slice(c);
        s.wrapping_add(u32::from_be_bytes(b))
    })
}

/// A standalone TrueType font of face `index` of `data` (a font file or a
/// collection) that keeps only the outlines of `keep` (and of the glyphs they
/// are built from, and glyph 0): the others are empty, glyph ids unchanged.
pub fn subset(data: &[u8], index: u32, keep: &BTreeSet<u16>) -> Result<Vec<u8>, String> {
    let raw = ttf_parser::RawFace::parse(data, index).map_err(|e| e.to_string())?;
    let table = |tag: &[u8; 4]| raw.table(Tag::from_bytes(tag));
    let need = |tag: &[u8; 4]| table(tag).ok_or_else(|| format!("no {} table", String::from_utf8_lossy(tag)));
    let (head, maxp, loca, glyf) = (need(b"head")?, need(b"maxp")?, need(b"loca")?, need(b"glyf")?);
    let n = be16(maxp, 4).ok_or("bad maxp")? as usize;
    let long = be16(head, 50).ok_or("bad head")? == 1;
    let offset = |g: usize| if long { be32(loca, g * 4).map(|v| v as usize) } else { be16(loca, g * 2).map(|v| v as usize * 2) };
    let glyph = |g: usize| -> Option<&[u8]> { glyf.get(offset(g)?..offset(g + 1)?) };

    let mut all: BTreeSet<u16> = keep.iter().copied().filter(|&g| (g as usize) < n).collect();
    all.insert(0);
    let mut work: Vec<u16> = all.iter().copied().collect();
    while let Some(g) = work.pop() {
        let Some(d) = glyph(g as usize) else { continue };
        if d.len() < 10 || !matches!(be16(d, 0), Some(c) if (c as i16) < 0) {
            continue;
        }
        // A composite glyph: keep the glyphs it is made of.
        let mut p = 10;
        while let (Some(flags), Some(part)) = (be16(d, p), be16(d, p + 2)) {
            if (part as usize) < n && all.insert(part) {
                work.push(part);
            }
            p += 4 + if flags & 1 != 0 { 4 } else { 2 };
            p += if flags & 8 != 0 { 2 } else if flags & 0x40 != 0 { 4 } else if flags & 0x80 != 0 { 8 } else { 0 };
            if flags & 0x20 == 0 {
                break;
            }
        }
    }

    let mut new_glyf = Vec::new();
    let mut new_loca = Vec::with_capacity((n + 1) * 4);
    for g in 0..n {
        new_loca.extend((new_glyf.len() as u32).to_be_bytes());
        if all.contains(&(g as u16)) {
            if let Some(d) = glyph(g) {
                new_glyf.extend_from_slice(d);
                new_glyf.resize(new_glyf.len().next_multiple_of(4), 0);
            }
        }
    }
    new_loca.extend((new_glyf.len() as u32).to_be_bytes());
    let mut new_head = head.to_vec();
    new_head.get_mut(8..12).ok_or("bad head")?.fill(0);
    new_head.get_mut(50..52).ok_or("bad head")?.copy_from_slice(&[0, 1]);

    let mut tables: Vec<([u8; 4], Vec<u8>)> = vec![
        (*b"head", new_head),
        (*b"hhea", need(b"hhea")?.to_vec()),
        (*b"hmtx", need(b"hmtx")?.to_vec()),
        (*b"maxp", maxp.to_vec()),
        (*b"loca", new_loca),
        (*b"glyf", new_glyf),
    ];
    for tag in [b"cvt ", b"fpgm", b"prep", b"OS/2", b"name", b"cmap"] {
        if let Some(t) = table(tag) {
            tables.push((*tag, t.to_vec()));
        }
    }
    if let Some(post) = table(b"post").filter(|p| p.len() >= 32) {
        // Without its glyph names (format 3).
        let mut p = post[..32].to_vec();
        p[..4].copy_from_slice(&0x0003_0000u32.to_be_bytes());
        tables.push((*b"post", p));
    }
    Ok(write_sfnt(tables))
}

fn write_sfnt(mut tables: Vec<([u8; 4], Vec<u8>)>) -> Vec<u8> {
    tables.sort_by_key(|t| t.0);
    let num = tables.len() as u16;
    let mut selector = 0u16;
    while (1u32 << (selector + 1)) <= num as u32 {
        selector += 1;
    }
    let range = (1u16 << selector) * 16;
    let mut out = Vec::new();
    out.extend(0x0001_0000u32.to_be_bytes());
    for v in [num, range, selector, num * 16 - range] {
        out.extend(v.to_be_bytes());
    }
    let mut offset = 12 + 16 * tables.len();
    let mut head_at = None;
    for (tag, data) in &tables {
        if tag == b"head" {
            head_at = Some(offset);
        }
        out.extend(tag);
        out.extend(checksum(data).to_be_bytes());
        out.extend((offset as u32).to_be_bytes());
        out.extend((data.len() as u32).to_be_bytes());
        offset += data.len().next_multiple_of(4);
    }
    for (_, data) in &tables {
        out.extend(data);
        out.resize(out.len().next_multiple_of(4), 0);
    }
    if let Some(at) = head_at {
        let adjust = 0xB1B0_AFBAu32.wrapping_sub(checksum(&out));
        out[at + 8..at + 12].copy_from_slice(&adjust.to_be_bytes());
    }
    out
}

// ── PDF font ──────────────────────────────────────────────────────────────────

/// Writes at `id` of `doc` a Type0 font (Identity-H: two bytes per glyph id,
/// as `encode` writes text) embedding `face` subset to `used` (glyph → the
/// character it shows, for copy and search).
pub fn write_font(doc: &mut Document, id: ObjectId, face: &SystemFace, used: &BTreeMap<u16, char>) -> Result<(), String> {
    let f = face.face();
    let upem = f.units_per_em().max(1) as f64;
    let em = |v: f64| Object::Integer((v * 1000.0 / upem).round() as i64);
    let ps: String = f
        .names()
        .into_iter()
        .filter(|n| n.name_id == ttf_parser::name_id::POST_SCRIPT_NAME)
        .find_map(|n| n.to_string())
        .unwrap_or_else(|| face.family.clone())
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .collect();
    // A subset tag of six capitals, from the glyphs it holds.
    let mut h: u32 = 2_166_136_261;
    for g in used.keys() {
        h = (h ^ *g as u32).wrapping_mul(16_777_619);
    }
    let tag: String = (0..6).map(|i| (b'A' + ((h >> (i * 5)) % 26) as u8) as char).collect();
    let base = format!("{tag}+{ps}");

    let program = subset(&face.data, face.index, &used.keys().copied().collect())?;
    let mut file = Stream::new(dictionary! { "Length1" => program.len() as i64 }, program);
    let _ = file.compress();
    let file_id = doc.add_object(file);
    let bbox = f.global_bounding_box();
    let flags = 32 | if face.italic { 64 } else { 0 } | match face.class { Class::Serif => 2, Class::Mono => 1, Class::Sans => 0 };
    let descriptor = doc.add_object(dictionary! {
        "Type" => "FontDescriptor", "FontName" => Object::Name(base.clone().into_bytes()), "Flags" => flags,
        "FontBBox" => vec![em(bbox.x_min as f64), em(bbox.y_min as f64), em(bbox.x_max as f64), em(bbox.y_max as f64)],
        "ItalicAngle" => Object::Real(f.italic_angle()), "Ascent" => em(f.ascender() as f64), "Descent" => em(f.descender() as f64),
        "CapHeight" => em(f.capital_height().unwrap_or(f.ascender()) as f64), "StemV" => 80, "FontFile2" => file_id,
    });
    let mut widths = Vec::new();
    for g in used.keys() {
        let w = f.glyph_hor_advance(ttf_parser::GlyphId(*g)).unwrap_or(0) as f64;
        widths.push(Object::Integer(*g as i64));
        widths.push(Object::Array(vec![em(w)]));
    }
    let cid = doc.add_object(dictionary! {
        "Type" => "Font", "Subtype" => "CIDFontType2", "BaseFont" => Object::Name(base.clone().into_bytes()),
        "CIDSystemInfo" => dictionary! { "Registry" => Object::string_literal("Adobe"), "Ordering" => Object::string_literal("Identity"), "Supplement" => 0 },
        "FontDescriptor" => descriptor, "DW" => 0, "W" => widths, "CIDToGIDMap" => "Identity",
    });
    let mut cmap = String::from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
    );
    let entries: Vec<(&u16, &char)> = used.iter().collect();
    for block in entries.chunks(100) {
        cmap.push_str(&format!("{} beginbfchar\n", block.len()));
        for (g, c) in block {
            let utf16: String = c.encode_utf16(&mut [0; 2]).iter().map(|u| format!("{u:04X}")).collect();
            cmap.push_str(&format!("<{g:04X}> <{utf16}>\n"));
        }
        cmap.push_str("endbfchar\n");
    }
    cmap.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
    let mut to_unicode = Stream::new(dictionary! {}, cmap.into_bytes());
    let _ = to_unicode.compress();
    let to_unicode = doc.add_object(to_unicode);
    doc.objects.insert(
        id,
        Object::Dictionary(dictionary! {
            "Type" => "Font", "Subtype" => "Type0", "BaseFont" => Object::Name(base.into_bytes()),
            "Encoding" => "Identity-H", "DescendantFonts" => vec![Object::Reference(cid)], "ToUnicode" => to_unicode,
        }),
    );
    Ok(())
}

/// `text` as the font written by `write_font` shows it (two bytes per glyph),
/// noting in `used` each glyph it takes; `None` if `face` lacks a character.
pub fn encode(face: &SystemFace, text: &str, used: &mut BTreeMap<u16, char>) -> Option<Object> {
    let mut bytes = Vec::with_capacity(text.len() * 2);
    for c in text.chars() {
        let g = face.glyph(c)?;
        used.entry(g).or_insert(c);
        bytes.extend(g.to_be_bytes());
    }
    Some(Object::String(bytes, StringFormat::Hexadecimal))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pdf_font_names_give_the_family_and_style() {
        assert_eq!(pdf_font_style("ArialMT"), ("arial".into(), false, false));
        assert_eq!(pdf_font_style("ABCDEF+Arial-BoldMT"), ("arial".into(), true, false));
        assert_eq!(pdf_font_style("TimesNewRomanPS-BoldItalicMT"), ("timesnewroman".into(), true, true));
        assert_eq!(pdf_font_style("TimesNewRomanPSMT"), ("timesnewroman".into(), false, false));
        assert_eq!(pdf_font_style("Calibri,Bold"), ("calibri".into(), true, false));
        assert_eq!(pdf_font_style("Calibri-Light"), ("calibrilight".into(), false, false));
        assert_eq!(pdf_font_style("SegoeUI-SemiboldItalic"), ("segoeuisemibold".into(), false, true));
        assert_eq!(pdf_font_style("CourierNewPSMT"), ("couriernew".into(), false, false));
        assert_eq!(pdf_font_style("Times-Roman"), ("times".into(), false, false));
    }

    #[test]
    fn registry_entries_give_the_faces_and_their_style() {
        assert_eq!(registry_faces("Arial Bold Italic (TrueType)"), [("Arial Bold Italic".to_string(), 0)]);
        assert_eq!(registry_faces("Cambria & Cambria Math (TrueType)"), [("Cambria".to_string(), 0), ("Cambria Math".to_string(), 1)]);
        assert_eq!(face_style("Arial Bold Italic"), ("Arial".into(), true, true));
        assert_eq!(face_style("Segoe UI Semibold"), ("Segoe UI Semibold".into(), false, false));
        assert_eq!(key("Segoe UI Semibold"), pdf_font_style("SegoeUI-Semibold").0);
        assert_eq!(key("Times New Roman"), pdf_font_style("TimesNewRomanPSMT").0);
    }

    /// Arial as installed on Windows; `None` elsewhere (the test is then skipped).
    fn arial() -> Option<SystemFace> {
        let f = candidates("ArialMT", Class::Sans, false, false, &[]).into_iter().find(|f| f.key == "arial" && !f.bold && !f.italic)?;
        SystemFace::open(f, Class::Sans)
    }

    #[test]
    fn the_document_family_comes_first_then_the_usual_font_of_its_kind() {
        if installed().iter().all(|f| f.key != "arial") {
            eprintln!("skipped: no installed Arial");
            return;
        }
        let c = candidates("ABCDEF+Arial-BoldMT", Class::Sans, true, false, &[]);
        assert_eq!((c[0].family.as_str(), c[0].bold, c[0].italic), ("Arial", true, false));
        let c = candidates("NoSuchFont-Bold", Class::Serif, true, false, &[]);
        assert_eq!(c[0].key, "timesnewroman", "without widths, the usual font: {:?}", c[0]);
        assert!(c[0].bold && !c[0].italic);
    }

    #[test]
    fn a_font_that_is_not_installed_gets_the_family_closest_in_widths() {
        let has = |k: &str| installed().iter().any(|f| f.key == k);
        if !(has("arial") && has("verdana")) {
            eprintln!("skipped: no installed Arial and Verdana");
            return;
        }
        // DejaVu Sans (Linux): wide, like Verdana. Advances in 1/1000 em.
        let dejavu = [('a', 613.0), ('e', 615.0), ('n', 634.0), ('o', 612.0), ('r', 411.0), ('t', 392.0), ('A', 684.0), (' ', 318.0)];
        let c = candidates("BAAAAA+DejaVuSans", Class::Sans, false, false, &dejavu);
        assert_eq!(c[0].family, "Verdana", "{:?}", &c[..3]);
        // Liberation Sans (Linux): Arial's widths.
        let liberation = [('a', 556.0), ('e', 556.0), ('n', 556.0), ('o', 556.0), ('r', 333.0), ('t', 278.0), ('A', 667.0), (' ', 278.0)];
        let c = candidates("LiberationSans", Class::Sans, false, false, &liberation);
        assert_eq!(c[0].family, "Arial", "{:?}", &c[..3]);
    }

    #[test]
    fn a_subset_keeps_the_outlines_used_and_empties_the_others() {
        let Some(face) = arial() else {
            eprintln!("skipped: no installed Arial");
            return;
        };
        let (h, z) = (face.glyph('H').unwrap(), face.glyph('Z').unwrap());
        let font = subset(&face.data, face.index, &[h].into()).unwrap();
        let sub = Face::parse(&font, 0).expect("the subset is a valid font");
        assert_eq!(sub.number_of_glyphs(), face.face().number_of_glyphs(), "glyph ids are kept");
        let outline = |g: u16| {
            struct Count(usize);
            impl ttf_parser::OutlineBuilder for Count {
                fn move_to(&mut self, _: f32, _: f32) { self.0 += 1 }
                fn line_to(&mut self, _: f32, _: f32) { self.0 += 1 }
                fn quad_to(&mut self, _: f32, _: f32, _: f32, _: f32) { self.0 += 1 }
                fn curve_to(&mut self, _: f32, _: f32, _: f32, _: f32, _: f32, _: f32) { self.0 += 1 }
                fn close(&mut self) {}
            }
            let mut c = Count(0);
            sub.outline_glyph(ttf_parser::GlyphId(g), &mut c);
            c.0
        };
        assert!(outline(h) > 0, "H is drawn");
        assert_eq!(outline(z), 0, "Z is left out");
        assert!(font.len() < face.data.len() / 2, "{} of {} bytes", font.len(), face.data.len());
        assert_eq!(sub.glyph_hor_advance(ttf_parser::GlyphId(h)), face.face().glyph_hor_advance(ttf_parser::GlyphId(h)));
    }
}
