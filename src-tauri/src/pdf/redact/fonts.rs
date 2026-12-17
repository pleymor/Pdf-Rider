//! How wide each glyph of a font is, so that redaction knows where every
//! letter of a text lies: simple fonts (/Widths, or Adobe's metrics of the
//! 14 standard fonts), Type 3 fonts (/FontMatrix), and composite fonts with
//! Identity or embedded CMaps (/W, /DW). A font this module cannot measure
//! is `None`: its text is then handled from an upper bound of its extent.

use std::collections::HashMap;

use lopdf::{Dictionary, Document, Object};

use super::core14::{Core14, CORE14, MAC_ROMAN_ENCODING, STANDARD_ENCODING, WIN_ANSI_ENCODING};

/// How a string's bytes split into character codes.
#[derive(Debug, Clone)]
enum Codes {
    One,
    Two,
    /// Code space ranges of an embedded CMap: (bytes, low, high).
    Ranges(Vec<(usize, u32, u32)>),
}

#[derive(Debug, Clone)]
pub struct Font {
    codes: Codes,
    /// Width of each code, in text space units per unit of font size.
    widths: HashMap<u32, f64>,
    default_width: f64,
    /// Code → CID through an embedded CMap (composite fonts); identity otherwise.
    cids: Option<HashMap<u32, u32>>,
    cid_ranges: Vec<(u32, u32, u32)>,
    /// Top and bottom of the glyphs, in text space units per unit of font size.
    pub ascent: f64,
    pub descent: f64,
    /// Word spacing applies to the single-byte code 32.
    one_byte: bool,
}

/// One character code of a string: its value, its bytes in the string, its width.
#[derive(Debug, Clone)]
pub struct Code {
    pub code: u32,
    pub bytes: std::ops::Range<usize>,
    pub width: f64,
    pub is_space: bool,
}

/// Whether the font may write top to bottom: a composite font whose CMap is
/// not known to be horizontal.
pub fn writes_vertically(doc: &Document, font: &Dictionary) -> bool {
    if font.get(b"Subtype").ok().and_then(|o| o.as_name().ok()) != Some(b"Type0".as_slice()) {
        return false;
    }
    match font.get(b"Encoding").ok().map(|o| deref(doc, o)) {
        Some(Object::Name(n)) => !(n.ends_with(b"-H") || n == b"H"),
        Some(Object::Stream(s)) => {
            if s.dict.get(b"WMode").ok().and_then(|o| o.as_i64().ok()) == Some(1) {
                return true;
            }
            let data = s.decompressed_content().unwrap_or_else(|_| s.content.clone());
            let text = String::from_utf8_lossy(&data);
            let t: Vec<&str> = text.split_whitespace().collect();
            t.windows(2).any(|w| (w[0] == "/WMode" && w[1] == "1") || (w[1] == "usecmap" && (w[0].ends_with("-V") || w[0] == "/V")))
        }
        _ => true,
    }
}

fn deref<'a>(doc: &'a Document, o: &'a Object) -> &'a Object {
    match o {
        Object::Reference(r) => doc.get_object(*r).unwrap_or(o),
        _ => o,
    }
}

fn number(doc: &Document, o: &Object) -> Option<f64> {
    match deref(doc, o) {
        Object::Integer(i) => Some(*i as f64),
        Object::Real(r) => Some(*r as f64),
        _ => None,
    }
}

fn dict<'a>(doc: &'a Document, d: &'a Dictionary, key: &[u8]) -> Option<&'a Dictionary> {
    deref(doc, d.get(key).ok()?).as_dict().ok()
}

fn name(doc: &Document, d: &Dictionary, key: &[u8]) -> Option<String> {
    match deref(doc, d.get(key).ok()?) {
        Object::Name(n) => Some(String::from_utf8_lossy(n).into_owned()),
        _ => None,
    }
}

/// The standard font a /BaseFont names (without a subset prefix; the usual
/// Windows names of the same faces included).
fn core14(base: &str) -> Option<&'static Core14> {
    let base = match base.find('+') {
        Some(6) => &base[7..],
        _ => base,
    };
    let lower = base.to_ascii_lowercase().replace([' ', '-', ','], "");
    let bold = lower.contains("bold");
    let italic = lower.contains("italic") || lower.contains("oblique");
    let family = if lower.starts_with("courier") {
        "Courier"
    } else if lower.starts_with("helvetica") || lower.starts_with("arial") {
        "Helvetica"
    } else if lower.starts_with("times") {
        "Times"
    } else if lower.starts_with("symbol") {
        return CORE14.iter().find(|f| f.name == "Symbol");
    } else if lower.starts_with("zapfdingbats") {
        return CORE14.iter().find(|f| f.name == "ZapfDingbats");
    } else {
        return None;
    };
    let name = match (family, bold, italic) {
        ("Times", false, false) => "Times-Roman".to_string(),
        ("Times", true, false) => "Times-Bold".to_string(),
        ("Times", false, true) => "Times-Italic".to_string(),
        ("Times", true, true) => "Times-BoldItalic".to_string(),
        (f, false, false) => f.to_string(),
        (f, true, false) => format!("{f}-Bold"),
        (f, false, true) => format!("{f}-Oblique"),
        (f, true, true) => format!("{f}-BoldOblique"),
    };
    CORE14.iter().find(|f| f.name == name)
}

fn core14_width(f: &Core14, glyph: &str) -> Option<f64> {
    if f.fixed > 0 {
        return Some(f.fixed as f64);
    }
    f.widths.binary_search_by(|(n, _)| n.cmp(&glyph)).ok().map(|i| f.widths[i].1 as f64)
}

/// The glyph names of a simple font's 256 codes: its /Encoding (a name, or a
/// dictionary with /BaseEncoding and /Differences) over `builtin`.
fn glyph_names(doc: &Document, font: &Dictionary, builtin: &[&'static str; 256]) -> Vec<String> {
    let base_of = |n: &str| -> &[&'static str; 256] {
        match n {
            "WinAnsiEncoding" => &WIN_ANSI_ENCODING,
            "MacRomanEncoding" => &MAC_ROMAN_ENCODING,
            "StandardEncoding" => &STANDARD_ENCODING,
            _ => builtin,
        }
    };
    let enc = font.get(b"Encoding").ok().map(|o| deref(doc, o));
    let mut names: Vec<String> = match enc {
        Some(Object::Name(n)) => base_of(&String::from_utf8_lossy(n)).iter().map(|s| s.to_string()).collect(),
        Some(Object::Dictionary(d)) => match name(doc, d, b"BaseEncoding") {
            Some(n) => base_of(&n).iter().map(|s| s.to_string()).collect(),
            None => builtin.iter().map(|s| s.to_string()).collect(),
        },
        _ => builtin.iter().map(|s| s.to_string()).collect(),
    };
    if let Some(Object::Dictionary(d)) = enc {
        if let Some(Object::Array(diffs)) = d.get(b"Differences").ok().map(|o| deref(doc, o)) {
            let mut code = 0usize;
            for item in diffs {
                match deref(doc, item) {
                    Object::Integer(i) => code = (*i).clamp(0, 255) as usize,
                    Object::Name(n) => {
                        if code < 256 {
                            names[code] = String::from_utf8_lossy(n).into_owned();
                        }
                        code += 1;
                    }
                    _ => {}
                }
            }
        }
    }
    names
}

/// Ascent and descent from a font descriptor (glyph units), when it gives them.
fn descriptor_metrics(doc: &Document, desc: Option<&Dictionary>) -> Option<(f64, f64)> {
    let d = desc?;
    let ascent = d.get(b"Ascent").ok().and_then(|o| number(doc, o))?;
    let descent = d.get(b"Descent").ok().and_then(|o| number(doc, o)).unwrap_or(-200.0);
    if ascent <= 0.0 {
        return None;
    }
    Some((ascent, descent.min(0.0)))
}

impl Font {
    /// Loads the font `font` (a font dictionary). None when it cannot be measured.
    pub fn load(doc: &Document, font: &Dictionary) -> Option<Font> {
        let subtype = name(doc, font, b"Subtype").unwrap_or_default();
        match subtype.as_str() {
            "Type0" => Self::composite(doc, font),
            "Type3" => Self::type3(doc, font),
            _ => Self::simple(doc, font),
        }
    }

    fn simple(doc: &Document, font: &Dictionary) -> Option<Font> {
        let desc = dict(doc, font, b"FontDescriptor");
        let base = name(doc, font, b"BaseFont").unwrap_or_default();
        let std = core14(&base);
        let mut widths = HashMap::new();
        let missing = desc.and_then(|d| d.get(b"MissingWidth").ok()).and_then(|o| number(doc, o)).unwrap_or(0.0);
        let given = font.get(b"Widths").ok().map(|o| deref(doc, o)).and_then(|o| o.as_array().ok());
        if let Some(arr) = given {
            let first = font.get(b"FirstChar").ok().and_then(|o| number(doc, o)).unwrap_or(0.0) as u32;
            for (i, w) in arr.iter().enumerate() {
                if let Some(w) = number(doc, w) {
                    widths.insert(first + i as u32, w / 1000.0);
                }
            }
        } else {
            // A standard font without /Widths: Adobe's metrics, through its encoding.
            let std = std?;
            for (code, glyph) in glyph_names(doc, font, std.builtin).iter().enumerate() {
                if glyph.is_empty() {
                    continue;
                }
                if let Some(w) = core14_width(std, glyph) {
                    widths.insert(code as u32, w / 1000.0);
                }
            }
        }
        let (ascent, descent) = descriptor_metrics(doc, desc)
            .or_else(|| std.map(|s| (s.ascent as f64, s.descent as f64)))
            .unwrap_or((800.0, -200.0));
        Some(Font {
            codes: Codes::One,
            widths,
            default_width: if given.is_some() { missing / 1000.0 } else { 0.5 },
            cids: None,
            cid_ranges: Vec::new(),
            ascent: ascent / 1000.0,
            descent: descent / 1000.0,
            one_byte: true,
        })
    }

    fn type3(doc: &Document, font: &Dictionary) -> Option<Font> {
        let m: Vec<f64> = deref(doc, font.get(b"FontMatrix").ok()?).as_array().ok()?.iter().filter_map(|o| number(doc, o)).collect();
        if m.len() != 6 || m[1].abs() > 1e-9 || m[2].abs() > 1e-9 || m[0] <= 0.0 {
            return None; // turned or skewed glyphs: not measured
        }
        let arr = deref(doc, font.get(b"Widths").ok()?).as_array().ok()?;
        let first = font.get(b"FirstChar").ok().and_then(|o| number(doc, o)).unwrap_or(0.0) as u32;
        let widths = arr.iter().enumerate().filter_map(|(i, w)| number(doc, w).map(|w| (first + i as u32, w * m[0]))).collect();
        let bbox: Vec<f64> = font.get(b"FontBBox").ok().and_then(|o| deref(doc, o).as_array().ok())
            .map(|a| a.iter().filter_map(|o| number(doc, o)).collect()).unwrap_or_default();
        let (descent, ascent) = if bbox.len() == 4 && bbox[3] > bbox[1] {
            (bbox[1] * m[3] + m[5], bbox[3] * m[3] + m[5])
        } else {
            (-0.2, 0.8)
        };
        Some(Font { codes: Codes::One, widths, default_width: 0.0, cids: None, cid_ranges: Vec::new(), ascent, descent, one_byte: true })
    }

    fn composite(doc: &Document, font: &Dictionary) -> Option<Font> {
        let desc_font = match deref(doc, font.get(b"DescendantFonts").ok()?) {
            Object::Array(a) => deref(doc, a.first()?).as_dict().ok()?,
            _ => return None,
        };
        let (codes, cids, cid_ranges, one_byte) = match deref(doc, font.get(b"Encoding").ok()?) {
            Object::Name(n) if n == b"Identity-H" => (Codes::Two, None, Vec::new(), false),
            Object::Stream(s) => {
                if s.dict.get(b"WMode").ok().and_then(|o| o.as_i64().ok()) == Some(1) {
                    return None; // vertical text
                }
                let data = s.decompressed_content().unwrap_or_else(|_| s.content.clone());
                let cmap = parse_cmap(&data)?;
                if cmap.vertical {
                    return None;
                }
                let one = cmap.space.iter().all(|r| r.0 == 1);
                (Codes::Ranges(cmap.space), Some(cmap.chars), cmap.ranges, one)
            }
            // Identity-V (vertical) and the predefined CMaps (whose tables are
            // not shipped): not measured.
            _ => return None,
        };
        let dw = desc_font.get(b"DW").ok().and_then(|o| number(doc, o)).unwrap_or(1000.0);
        let mut widths = HashMap::new();
        if let Some(Object::Array(w)) = desc_font.get(b"W").ok().map(|o| deref(doc, o)) {
            let mut i = 0;
            while i < w.len() {
                let Some(first) = number(doc, &w[i]) else { break };
                match w.get(i + 1).map(|o| deref(doc, o)) {
                    Some(Object::Array(list)) => {
                        for (k, v) in list.iter().enumerate() {
                            if let Some(v) = number(doc, v) {
                                widths.insert(first as u32 + k as u32, v / 1000.0);
                            }
                        }
                        i += 2;
                    }
                    Some(last) => {
                        let (Some(last), Some(v)) = (number(doc, last), w.get(i + 2).and_then(|o| number(doc, o))) else { break };
                        if last - first > 65535.0 {
                            break;
                        }
                        for c in first as u32..=last as u32 {
                            widths.insert(c, v / 1000.0);
                        }
                        i += 3;
                    }
                    None => break,
                }
            }
        }
        let (ascent, descent) = descriptor_metrics(doc, dict(doc, desc_font, b"FontDescriptor")).unwrap_or((880.0, -120.0));
        Some(Font { codes, widths, default_width: dw / 1000.0, cids, cid_ranges, ascent: ascent / 1000.0, descent: descent / 1000.0, one_byte })
    }

    fn cid(&self, code: u32) -> u32 {
        let Some(chars) = &self.cids else { return code };
        if let Some(c) = chars.get(&code) {
            return *c;
        }
        for &(lo, hi, start) in &self.cid_ranges {
            if code >= lo && code <= hi {
                return start + (code - lo);
            }
        }
        0
    }

    /// The codes of `bytes`, with their widths. None when the bytes do not fit
    /// the font's code space.
    pub fn codes(&self, bytes: &[u8]) -> Option<Vec<Code>> {
        let mut out = Vec::with_capacity(bytes.len());
        let mut i = 0;
        while i < bytes.len() {
            let len = match &self.codes {
                Codes::One => 1,
                Codes::Two => 2,
                Codes::Ranges(ranges) => {
                    let mut found = None;
                    for n in 1..=4 {
                        if i + n > bytes.len() {
                            break;
                        }
                        let v = bytes[i..i + n].iter().fold(0u32, |a, &b| a << 8 | b as u32);
                        if ranges.iter().any(|&(len, lo, hi)| len == n && v >= lo && v <= hi) {
                            found = Some(n);
                            break;
                        }
                    }
                    // Outside every range: the shortest range's length (as viewers do).
                    found.unwrap_or_else(|| ranges.iter().map(|r| r.0).min().unwrap_or(1))
                }
            };
            if i + len > bytes.len() {
                return None;
            }
            let code = bytes[i..i + len].iter().fold(0u32, |a, &b| a << 8 | b as u32);
            let key = if self.cids.is_some() || matches!(self.codes, Codes::Two) { self.cid(code) } else { code };
            let width = self.widths.get(&key).copied().unwrap_or(self.default_width);
            out.push(Code { code, bytes: i..i + len, width, is_space: self.one_byte && len == 1 && code == 32 });
            i += len;
        }
        Some(out)
    }
}

struct CMap {
    space: Vec<(usize, u32, u32)>,
    chars: HashMap<u32, u32>,
    ranges: Vec<(u32, u32, u32)>,
    vertical: bool,
}

/// The parts of an embedded CMap that tell codes and CIDs: its code space,
/// its cidchar and cidrange mappings, its writing mode.
fn parse_cmap(data: &[u8]) -> Option<CMap> {
    let text = String::from_utf8_lossy(data);
    let mut cmap = CMap { space: Vec::new(), chars: HashMap::new(), ranges: Vec::new(), vertical: false };
    let tokens: Vec<&str> = text.split(|c: char| c.is_whitespace() || c == '[' || c == ']').filter(|t| !t.is_empty()).collect();
    let hex = |t: &str| -> Option<(usize, u32)> {
        let h = t.strip_prefix('<')?.strip_suffix('>')?;
        if h.is_empty() || h.len() % 2 != 0 || h.len() > 8 {
            return None;
        }
        Some((h.len() / 2, u32::from_str_radix(h, 16).ok()?))
    };
    let mut i = 0;
    while i < tokens.len() {
        match tokens[i] {
            "/WMode" => {
                cmap.vertical = tokens.get(i + 1) == Some(&"1");
                i += 2;
            }
            "begincodespacerange" => {
                i += 1;
                while i + 1 < tokens.len() && tokens[i] != "endcodespacerange" {
                    let (n, lo) = hex(tokens[i])?;
                    let (_, hi) = hex(tokens[i + 1])?;
                    cmap.space.push((n, lo, hi));
                    i += 2;
                }
            }
            "begincidrange" => {
                i += 1;
                while i + 2 < tokens.len() && tokens[i] != "endcidrange" {
                    let (_, lo) = hex(tokens[i])?;
                    let (_, hi) = hex(tokens[i + 1])?;
                    let start: u32 = tokens[i + 2].parse().ok()?;
                    cmap.ranges.push((lo, hi, start));
                    i += 3;
                }
            }
            "begincidchar" => {
                i += 1;
                while i + 1 < tokens.len() && tokens[i] != "endcidchar" {
                    let (_, c) = hex(tokens[i])?;
                    cmap.chars.insert(c, tokens[i + 1].parse().ok()?);
                    i += 2;
                }
            }
            // A CMap built on another (usecmap) names tables not shipped here.
            "usecmap" => return None,
            _ => i += 1,
        }
    }
    if cmap.space.is_empty() {
        return None;
    }
    Some(cmap)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::dictionary;

    #[test]
    fn standard_fonts_without_widths_use_adobes_metrics() {
        let doc = Document::with_version("1.7");
        let f = Font::load(&doc, &dictionary! { "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding" }).unwrap();
        let w: Vec<f64> = f.codes(b"Wi \xe9").unwrap().iter().map(|c| c.width).collect();
        assert_eq!(w, vec![0.944, 0.222, 0.278, 0.556]);
        assert!(f.codes(b" ").unwrap()[0].is_space);
        let arial = Font::load(&doc, &dictionary! { "Subtype" => "TrueType", "BaseFont" => "ABCDEF+Arial,Bold" }).unwrap();
        assert_eq!(arial.codes(b"W").unwrap()[0].width, 0.944);
        let courier = Font::load(&doc, &dictionary! { "Subtype" => "Type1", "BaseFont" => "Courier" }).unwrap();
        assert_eq!(courier.codes(b"iW").unwrap().iter().map(|c| c.width).collect::<Vec<_>>(), vec![0.6, 0.6]);
        // A font without widths that is not a standard one cannot be measured.
        assert!(Font::load(&doc, &dictionary! { "Subtype" => "TrueType", "BaseFont" => "Calibri" }).is_none());
    }

    #[test]
    fn differences_change_the_glyph_and_its_width() {
        let doc = Document::with_version("1.7");
        let f = Font::load(&doc, &dictionary! {
            "Subtype" => "Type1", "BaseFont" => "Times-Roman",
            "Encoding" => dictionary! { "Differences" => vec![Object::Integer(65), Object::Name(b"W".to_vec())] },
        }).unwrap();
        assert_eq!(f.codes(b"AB").unwrap().iter().map(|c| c.width).collect::<Vec<_>>(), vec![0.944, 0.667]);
    }

    #[test]
    fn embedded_cmaps_split_mixed_length_codes() {
        let cmap = b"/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n2 begincodespacerange <00> <7F> <8140> <FFFF> endcodespacerange\n1 begincidrange <20> <7E> 1 endcidrange\n1 begincidchar <8140> 633 endcidchar endcmap";
        let doc = Document::with_version("1.7");
        let mut d = dictionary! { "Subtype" => "Type0", "DescendantFonts" => vec![Object::Dictionary(dictionary! { "Subtype" => "CIDFontType0", "DW" => 1000, "W" => vec![Object::Integer(633), Object::Array(vec![500.into()])] })] };
        d.set("Encoding", Object::Stream(lopdf::Stream::new(dictionary! {}, cmap.to_vec())));
        let f = Font::load(&doc, &d).unwrap();
        let codes = f.codes(b"A\x81\x40B").unwrap();
        assert_eq!(codes.iter().map(|c| (c.code, c.width)).collect::<Vec<_>>(), vec![(0x41, 1.0), (0x8140, 0.5), (0x42, 1.0)]);
    }
}
