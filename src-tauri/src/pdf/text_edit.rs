//! Editing the text already on a page (#66).
//!
//! The page's content stream is read operator by operator, following the
//! graphics and text state, and the text it draws is cut into *runs*: the
//! text shown one after the other inside one `BT` … `ET`, in the same font,
//! size, colour and render mode, on the same baseline. A run is what the user
//! edits: a line, or the part of a line in one font.
//!
//! Saving an edit removes the run's text-showing operators from the content
//! (the old text is gone, not covered) and shows the new text in their place,
//! at the same text matrix, in the same font when every new character is in
//! it, else in a similar standard font (Helvetica, Times or Courier, WinAnsi).
//! Every other operator of the page is kept as it was. When text drawn after
//! the run, in the same text object, went on from where the run ended, the
//! text matrix is put back where the old run left it, so that text does not
//! move. The page gets one new content stream in the incremental update;
//! PDF Rider's own annotation stream stays a separate entry after it.
//!
//! Limits of this first version (the issue's scoped plan): one run at a time,
//! no reflow; text in Form XObjects, Type3 fonts, CID fonts other than
//! Identity-H, rotated or skewed text and pages holding inline images are not
//! offered for editing. A subset font only holds the glyphs the document
//! uses: only those characters are taken as available in it.

use std::collections::{HashMap, HashSet};

use lopdf::content::{Content, Operation};
use lopdf::{dictionary, Encoding, Dictionary, Document, IncrementalDocument, Object, ObjectId, Stream, StringFormat};
use serde::{Deserialize, Serialize};

use super::models::RgbColor;

/// One run of text on a page, in PDF user space.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextRun {
    /// Identifies the run on its page (index of its first text-showing operator).
    pub id: u32,
    /// Index of its font in `PageText::fonts`.
    pub font: u32,
    pub text: String,
    /// Where its baseline starts.
    pub x: f64,
    pub y: f64,
    /// Length of its baseline.
    pub width: f64,
    /// Font size in user space.
    pub size: f64,
    pub color: RgbColor,
    /// Drawn in render mode 3 (neither filled nor stroked): an OCR text layer.
    pub invisible: bool,
}

/// A font of the page, as far as editing needs it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunFont {
    /// Its base font name, without a subset prefix.
    pub name: String,
    /// The characters new text can use in it (besides the space).
    pub chars: String,
    /// The standard font used instead when a character is missing.
    pub fallback: String,
    /// The installed font used instead, when there is one (the same family,
    /// or the usual one of its kind): the app draws the line in it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub similar: Option<String>,
}

/// The editable text of a page.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageText {
    pub runs: Vec<TextRun>,
    pub fonts: Vec<RunFont>,
    /// The document holds a digital signature (an edit invalidates it).
    pub signed: bool,
    /// Why nothing on the page can be edited, when it cannot be read at all.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unsupported: Option<String>,
}

/// One edit, as the frontend sends it on save.
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextEdit {
    /// 1-based page number.
    pub page: u32,
    /// `TextRun::id`.
    pub run: u32,
    /// The run's text when it was edited: the edit is refused if the page changed since.
    pub original: String,
    /// The new text; empty removes the run.
    pub content: String,
}

/// Error prefix when the run is no longer on the page as it was edited.
pub const STALE: &str = "TEXT_EDIT_STALE";
/// Error prefix when a new character is neither in the run's font nor in WinAnsi.
pub const UNSUPPORTED_CHARS: &str = "TEXT_EDIT_UNSUPPORTED_CHARS";

/// Standard 14 fonts used instead of a font missing a character: Helvetica,
/// Times and Courier, regular, bold, italic and bold italic.
const FALLBACKS: [[&str; 4]; 3] = [
    ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"],
    ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"],
    ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"],
];

/// Spacing written for a space missing from a subset font, in thousandths of an em.
const DEFAULT_SPACE: f64 = 250.0;

// ── Fonts ────────────────────────────────────────────────────────────────────

/// What editing needs to know about one font of the page.
struct FontModel {
    name: String,
    /// Type1/TrueType (one byte per code) or Type0 Identity-H (two bytes).
    supported: bool,
    two_byte: bool,
    /// Embedded as a subset (`ABCDEF+Name`): only the glyphs the document uses are in it.
    subset: bool,
    to_unicode: Option<Encoding<'static>>,
    /// Code → character from the font's encoding (simple fonts).
    table: Option<[Option<char>; 256]>,
    /// Glyph advances, in thousandths of an em.
    widths: HashMap<u32, f64>,
    default_width: f64,
    /// The advances are the font's own (not estimated).
    widths_known: bool,
    fallback: &'static str,
}

fn deref<'a>(doc: &'a Document, o: &'a Object) -> &'a Object {
    match o {
        Object::Reference(id) => doc.get_object(*id).unwrap_or(o),
        _ => o,
    }
}

fn num(o: &Object) -> Option<f64> {
    match o {
        Object::Integer(i) => Some(*i as f64),
        Object::Real(f) => Some(*f as f64),
        _ => None,
    }
}

/// The font's ToUnicode map, parsed by lopdf (its parser is reached through a
/// stand-in Identity-H font dictionary).
fn to_unicode(doc: &Document, font: &Dictionary) -> Option<Encoding<'static>> {
    let tu = font.get(b"ToUnicode").ok()?.clone();
    let stand_in = dictionary! { "Type" => "Font", "Encoding" => "Identity-H", "ToUnicode" => tu };
    match stand_in.get_font_encoding(doc) {
        Ok(Encoding::UnicodeMapEncoding(m)) => Some(Encoding::UnicodeMapEncoding(m)),
        _ => None,
    }
}

/// A standard one-byte encoding (lopdf's tables, copied out through a stand-in font).
fn one_byte_table(name: &[u8]) -> Option<[Option<u16>; 256]> {
    if !matches!(name, b"WinAnsiEncoding" | b"MacRomanEncoding" | b"StandardEncoding") {
        return None;
    }
    let stand_in = dictionary! { "Type" => "Font", "Encoding" => Object::Name(name.to_vec()) };
    match stand_in.get_font_encoding(&Document::new()) {
        Ok(Encoding::OneByteEncoding(t)) => Some(*t),
        _ => None,
    }
}

impl FontModel {
    fn load(doc: &Document, font: &Dictionary) -> FontModel {
        let name_of = |d: &Dictionary| d.get(b"BaseFont").and_then(Object::as_name).map(|n| String::from_utf8_lossy(n).into_owned()).unwrap_or_default();
        let raw = name_of(font);
        let subset = raw.len() > 7 && raw.as_bytes()[6] == b'+' && raw.bytes().take(6).all(|b| b.is_ascii_uppercase());
        let name = if subset { raw[7..].to_string() } else { raw };
        let subtype = font.get(b"Subtype").and_then(Object::as_name).unwrap_or(b"");
        let encoding = font.get(b"Encoding").map(|e| deref(doc, e));
        let to_unicode = to_unicode(doc, font);

        let mut model = FontModel {
            fallback: "Helvetica",
            name,
            supported: false,
            two_byte: false,
            subset,
            to_unicode,
            table: None,
            widths: HashMap::new(),
            default_width: 500.0,
            widths_known: false,
        };
        let mut descriptor: Option<&Dictionary> = None;
        match subtype {
            b"Type1" | b"MMType1" | b"TrueType" => {
                model.supported = true;
                descriptor = font.get(b"FontDescriptor").ok().and_then(|d| deref(doc, d).as_dict().ok());
                let flags = descriptor.and_then(|d| d.get(b"Flags").ok()).and_then(num).unwrap_or(0.0) as i64;
                model.table = simple_table(encoding.ok(), flags & 4 != 0, &model.name);
                // One-byte codes: FirstChar within 0..=255, and no widths past 255.
                let first = font.get(b"FirstChar").ok().and_then(|f| num(deref(doc, f))).filter(|f| (0.0..=255.0).contains(f));
                if let (Some(first), Ok(widths)) = (first, font.get(b"Widths")) {
                    let first = first as u32;
                    if let Ok(arr) = deref(doc, widths).as_array() {
                        for (i, w) in arr.iter().take(256 - first as usize).enumerate() {
                            model.widths.insert(first + i as u32, num(deref(doc, w)).unwrap_or(0.0));
                        }
                        model.widths_known = true;
                        model.default_width = descriptor.and_then(|d| d.get(b"MissingWidth").ok()).and_then(num).unwrap_or(0.0);
                    }
                }
            }
            b"Type0" if matches!(encoding.and_then(Object::as_name), Ok(b"Identity-H")) && model.to_unicode.is_some() => {
                model.supported = true;
                model.two_byte = true;
                model.widths_known = true;
                model.default_width = 1000.0;
                let desc = font
                    .get(b"DescendantFonts")
                    .ok()
                    .and_then(|d| deref(doc, d).as_array().ok())
                    .and_then(|a| a.first())
                    .and_then(|d| deref(doc, d).as_dict().ok());
                if let Some(desc) = desc {
                    descriptor = desc.get(b"FontDescriptor").ok().and_then(|d| deref(doc, d).as_dict().ok());
                    if let Some(dw) = desc.get(b"DW").ok().and_then(|o| num(deref(doc, o))) {
                        model.default_width = dw;
                    }
                    if let Ok(w) = desc.get(b"W").map(|o| deref(doc, o)).and_then(Object::as_array) {
                        read_cid_widths(doc, w, &mut model.widths);
                    }
                }
            }
            _ => {}
        }
        model.fallback = fallback_for(&model.name, descriptor);
        model
    }

    fn codes(&self, bytes: &[u8]) -> Vec<u32> {
        if self.two_byte {
            bytes.chunks(2).map(|c| c.iter().fold(0u32, |a, &b| (a << 8) | b as u32)).collect()
        } else {
            bytes.iter().map(|&b| b as u32).collect()
        }
    }

    fn code_bytes(&self, code: u32) -> Vec<u8> {
        if self.two_byte { vec![(code >> 8) as u8, code as u8] } else { vec![code as u8] }
    }

    fn decode(&self, code: u32) -> Option<String> {
        if let Some(enc) = &self.to_unicode {
            if let Ok(s) = enc.bytes_to_string(&self.code_bytes(code)) {
                if !s.is_empty() && !s.contains('\u{FFFD}') && !s.contains('\0') {
                    return Some(s);
                }
            }
        }
        if self.two_byte {
            return None;
        }
        self.table.as_ref().and_then(|t| t[code as usize]).map(String::from)
    }

    /// A code that shows `c`: of the codes that do, one the page uses (a
    /// subset font may hold no glyph for the others), then one with a width.
    fn encode(&self, c: char, used: Option<&HashSet<u32>>) -> Option<u32> {
        if let Some(enc) = &self.to_unicode {
            let bytes = enc.string_to_bytes(&c.to_string());
            if bytes.len() == if self.two_byte { 2 } else { 1 } {
                let code = self.codes(&bytes)[0];
                if self.decode(code).as_deref() == Some(c.to_string().as_str()) {
                    return Some(code);
                }
            }
        }
        if self.two_byte {
            return None;
        }
        let codes = self.table.as_ref()?.iter().enumerate().filter(|(_, x)| **x == Some(c)).map(|(p, _)| p as u32);
        codes.max_by_key(|&code| {
            let in_use = used.is_some_and(|u| u.contains(&code));
            let wide = !self.widths_known || self.width(code) > 0.0;
            // max_by_key keeps the last of equals: prefer the lowest code among them.
            (in_use, wide, std::cmp::Reverse(code))
        })
    }

    fn width(&self, code: u32) -> f64 {
        *self.widths.get(&code).unwrap_or(&self.default_width)
    }

    /// The advances (thousandths of an em) of the characters the page shows
    /// in this font, when they are the font's own: to find a font like it.
    fn char_widths(&self, used: Option<&HashSet<u32>>) -> Vec<(char, f64)> {
        if !self.widths_known {
            return Vec::new();
        }
        let mut chars: Vec<char> = self.available(used).into_iter().collect();
        chars.sort_unstable();
        chars.into_iter().filter_map(|c| self.encode(c, used).map(|code| (c, self.width(code)))).collect()
    }

    /// The characters new text can use in this font (the space aside).
    fn available(&self, used: Option<&HashSet<u32>>) -> HashSet<char> {
        let mut out = HashSet::new();
        if !self.supported {
            return out;
        }
        let single = |s: String| {
            let mut it = s.chars();
            match (it.next(), it.next()) {
                (Some(c), None) if !c.is_control() && c != ' ' => Some(c),
                _ => None,
            }
        };
        if self.subset || self.two_byte {
            for &code in used.into_iter().flatten() {
                if let Some(c) = self.decode(code).and_then(single) {
                    out.insert(c);
                }
            }
        } else {
            for code in 0..256u32 {
                if self.widths_known && self.width(code) <= 0.0 {
                    continue;
                }
                if let Some(c) = self.decode(code).and_then(single) {
                    out.insert(c);
                }
            }
        }
        out
    }

    /// The code of a space that can be shown in this font, if any.
    fn space_code(&self, used: Option<&HashSet<u32>>) -> Option<u32> {
        let code = self.encode(' ', used)?;
        if (self.subset || self.two_byte) && !used.is_some_and(|u| u.contains(&code)) {
            return None;
        }
        if self.widths_known && self.width(code) <= 0.0 {
            return None;
        }
        Some(code)
    }
}

/// The base encoding with its /Differences applied, for a simple font.
fn simple_table(encoding: Option<&Object>, symbolic: bool, name: &str) -> Option<[Option<char>; 256]> {
    let (base, diffs) = match encoding {
        Some(Object::Name(n)) => (Some(n.as_slice()), None),
        Some(Object::Dictionary(d)) => (d.get(b"BaseEncoding").and_then(Object::as_name).ok(), d.get(b"Differences").and_then(Object::as_array).ok()),
        _ => (None, None),
    };
    let base_table = match base.and_then(one_byte_table) {
        Some(t) => Some(t),
        // No base encoding: the standard one, unless the font has its own (symbolic).
        None if !symbolic && name != "Symbol" && name != "ZapfDingbats" => one_byte_table(b"StandardEncoding"),
        None => None,
    };
    if base_table.is_none() && diffs.is_none() {
        return None;
    }
    let mut table = [None; 256];
    if let Some(t) = base_table {
        for (i, u) in t.iter().enumerate() {
            table[i] = u.and_then(|u| char::from_u32(u as u32));
        }
    }
    let mut code = 0usize;
    for d in diffs.into_iter().flatten() {
        match d {
            Object::Integer(i) => code = (*i).clamp(0, 255) as usize,
            Object::Name(n) => {
                if code < 256 {
                    table[code] = glyph_char(&String::from_utf8_lossy(n));
                }
                code += 1;
            }
            _ => {}
        }
    }
    Some(table)
}

/// Reads a CID font's /W array: `c [w1 w2 …]` or `c_first c_last w`.
/// Codes are two bytes (0..=0xFFFF); a malformed array is read only so far
/// (`budget` widths in all), so that it cannot take forever.
fn read_cid_widths(doc: &Document, w: &[Object], out: &mut HashMap<u32, f64>) {
    const MAX_CODE: u32 = 0xFFFF;
    let mut budget: u32 = 4 * (MAX_CODE + 1);
    let mut i = 0;
    while i < w.len() {
        let Some(first) = num(deref(doc, &w[i])).filter(|f| (0.0..=MAX_CODE as f64).contains(f)) else { break };
        let first = first as u32;
        match w.get(i + 1).map(|o| deref(doc, o)) {
            Some(Object::Array(list)) => {
                for (c, v) in (first..=MAX_CODE).zip(list.iter()) {
                    if budget == 0 {
                        return;
                    }
                    budget -= 1;
                    out.insert(c, num(deref(doc, v)).unwrap_or(0.0));
                }
                i += 2;
            }
            Some(last) => {
                let (Some(last), Some(width)) = (num(last), w.get(i + 2).and_then(|o| num(deref(doc, o)))) else { break };
                let last = last.clamp(0.0, MAX_CODE as f64) as u32;
                for c in first..=last {
                    if budget == 0 {
                        return;
                    }
                    budget -= 1;
                    out.insert(c, width);
                }
                i += 3;
            }
            None => break,
        }
    }
}

/// The standard font closest to `name` (and its descriptor's flags).
fn fallback_for(name: &str, descriptor: Option<&Dictionary>) -> &'static str {
    let n = name.to_ascii_lowercase();
    let get = |k: &[u8]| descriptor.and_then(|d| d.get(k).ok()).and_then(num);
    let flags = get(b"Flags").unwrap_or(0.0) as i64;
    let has = |words: &[&str]| words.iter().any(|w| n.contains(w));
    let sans = has(&["sans", "arial", "helvetica", "verdana", "tahoma", "calibri", "segoe", "gothic"]);
    let family = if flags & 1 != 0 || has(&["courier", "mono", "consol", "typewriter"]) {
        2
    } else if !sans && (flags & 2 != 0 || has(&["times", "serif", "georgia", "garamond", "cambria", "minion", "book", "palatino", "cmr", "roman"])) {
        1
    } else {
        0
    };
    let bold = has(&["bold", "black", "heavy", "semibold", "demi"]) || get(b"FontWeight").is_some_and(|w| w >= 600.0) || flags & (1 << 18) != 0;
    let italic = has(&["italic", "oblique"]) || flags & 64 != 0 || get(b"ItalicAngle").is_some_and(|a| a != 0.0);
    FALLBACKS[family][(bold as usize) | ((italic as usize) << 1)]
}

/// The character of an Adobe glyph name (Latin-1 and WinAnsi glyphs, `uniXXXX`, `uXXXX`).
fn glyph_char(name: &str) -> Option<char> {
    let name = name.split('.').next().unwrap_or(name);
    if let Some(hex) = name.strip_prefix("uni").filter(|h| h.len() == 4) {
        return u32::from_str_radix(hex, 16).ok().and_then(char::from_u32);
    }
    if let Some(hex) = name.strip_prefix('u').filter(|h| (4..=6).contains(&h.len()) && h.chars().all(|c| c.is_ascii_hexdigit())) {
        return u32::from_str_radix(hex, 16).ok().and_then(char::from_u32);
    }
    if name.len() == 1 && name.as_bytes()[0].is_ascii_alphabetic() {
        return name.chars().next();
    }
    const ASCII: [&str; 95] = [
        "space", "exclam", "quotedbl", "numbersign", "dollar", "percent", "ampersand", "quotesingle", "parenleft",
        "parenright", "asterisk", "plus", "comma", "hyphen", "period", "slash", "zero", "one", "two", "three", "four",
        "five", "six", "seven", "eight", "nine", "colon", "semicolon", "less", "equal", "greater", "question", "at",
        "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P", "Q", "R", "S", "T", "U", "V",
        "W", "X", "Y", "Z", "bracketleft", "backslash", "bracketright", "asciicircum", "underscore", "grave", "a", "b",
        "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x",
        "y", "z", "braceleft", "bar", "braceright", "asciitilde",
    ];
    const LATIN1: [&str; 96] = [
        "nbspace", "exclamdown", "cent", "sterling", "currency", "yen", "brokenbar", "section", "dieresis", "copyright",
        "ordfeminine", "guillemotleft", "logicalnot", "sfthyphen", "registered", "macron", "degree", "plusminus",
        "twosuperior", "threesuperior", "acute", "mu", "paragraph", "periodcentered", "cedilla", "onesuperior",
        "ordmasculine", "guillemotright", "onequarter", "onehalf", "threequarters", "questiondown", "Agrave", "Aacute",
        "Acircumflex", "Atilde", "Adieresis", "Aring", "AE", "Ccedilla", "Egrave", "Eacute", "Ecircumflex",
        "Edieresis", "Igrave", "Iacute", "Icircumflex", "Idieresis", "Eth", "Ntilde", "Ograve", "Oacute",
        "Ocircumflex", "Otilde", "Odieresis", "multiply", "Oslash", "Ugrave", "Uacute", "Ucircumflex", "Udieresis",
        "Yacute", "Thorn", "germandbls", "agrave", "aacute", "acircumflex", "atilde", "adieresis", "aring", "ae",
        "ccedilla", "egrave", "eacute", "ecircumflex", "edieresis", "igrave", "iacute", "icircumflex", "idieresis",
        "eth", "ntilde", "ograve", "oacute", "ocircumflex", "otilde", "odieresis", "divide", "oslash", "ugrave",
        "uacute", "ucircumflex", "udieresis", "yacute", "thorn", "ydieresis",
    ];
    if let Some(i) = ASCII.iter().position(|n| *n == name) {
        return char::from_u32(0x20 + i as u32);
    }
    if let Some(i) = LATIN1.iter().position(|n| *n == name) {
        return char::from_u32(0xA0 + i as u32);
    }
    Some(match name {
        "quoteright" => '\u{2019}',
        "quoteleft" => '\u{2018}',
        "quotedblleft" => '\u{201C}',
        "quotedblright" => '\u{201D}',
        "quotesinglbase" => '\u{201A}',
        "quotedblbase" => '\u{201E}',
        "endash" => '\u{2013}',
        "emdash" => '\u{2014}',
        "bullet" => '\u{2022}',
        "ellipsis" => '\u{2026}',
        "Euro" => '\u{20AC}',
        "dagger" => '\u{2020}',
        "daggerdbl" => '\u{2021}',
        "perthousand" => '\u{2030}',
        "guilsinglleft" => '\u{2039}',
        "guilsinglright" => '\u{203A}',
        "OE" => '\u{152}',
        "oe" => '\u{153}',
        "Scaron" => '\u{160}',
        "scaron" => '\u{161}',
        "Zcaron" => '\u{17D}',
        "zcaron" => '\u{17E}',
        "Ydieresis" => '\u{178}',
        "trademark" => '\u{2122}',
        "florin" => '\u{192}',
        "circumflex" => '\u{2C6}',
        "tilde" => '\u{2DC}',
        "dotlessi" => '\u{131}',
        "minus" => '\u{2212}',
        "fraction" => '\u{2044}',
        "fi" => '\u{FB01}',
        "fl" => '\u{FB02}',
        _ => return None,
    })
}

// ── Reading the page ─────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq)]
struct Mat([f64; 6]);

const IDENTITY: Mat = Mat([1.0, 0.0, 0.0, 1.0, 0.0, 0.0]);

impl Mat {
    /// `self × other` (PDF row-vector convention: `self` applies first).
    fn then(self, o: Mat) -> Mat {
        let [a, b, c, d, e, f] = self.0;
        let [a2, b2, c2, d2, e2, f2] = o.0;
        Mat([a * a2 + b * c2, a * b2 + b * d2, c * a2 + d * c2, c * b2 + d * d2, e * a2 + f * c2 + e2, e * b2 + f * d2 + f2])
    }
    fn translate(x: f64, y: f64) -> Mat {
        Mat([1.0, 0.0, 0.0, 1.0, x, y])
    }
    fn apply(self, x: f64, y: f64) -> (f64, f64) {
        let [a, b, c, d, e, f] = self.0;
        (a * x + c * y + e, b * x + d * y + f)
    }
    fn operands(self) -> Vec<Object> {
        self.0.iter().map(|&v| Object::Real(v as f32)).collect()
    }
}

#[derive(Clone)]
struct GState {
    ctm: Mat,
    fill: [u8; 3],
    font: Option<Vec<u8>>,
    size: f64,
    tc: f64,
    tw: f64,
    th: f64,
    tl: f64,
    ts: f64,
    tr: i64,
}

impl Default for GState {
    fn default() -> Self {
        GState { ctm: IDENTITY, fill: [0, 0, 0], font: None, size: 0.0, tc: 0.0, tw: 0.0, th: 1.0, tl: 0.0, ts: 0.0, tr: 0 }
    }
}

/// One text-showing operator.
struct Show {
    op: usize,
    font: Vec<u8>,
    size: f64,
    th: f64,
    fill: [u8; 3],
    tr: i64,
    start: (f64, f64),
    end: (f64, f64),
    size_user: f64,
    upright: bool,
    text: String,
    decodable: bool,
    bt: usize,
    /// No operator that is not text state came between the previous show and this one.
    joined: bool,
    /// The text matrix after it: line matrix and advance along the line.
    tlm_end: Mat,
    adv_end: f64,
    /// The next show in its text object goes on from where it ends (no positioning between).
    continued: bool,
}

/// A run: shows (indices into `Analysis::shows`) and their text.
struct Run {
    shows: Vec<usize>,
    text: String,
}

struct Analysis {
    ops: Vec<Operation>,
    /// Content streams kept as they are (PDF Rider's annotation streams), in order.
    kept: Vec<ObjectId>,
    fonts: HashMap<Vec<u8>, FontModel>,
    used: HashMap<Vec<u8>, HashSet<u32>>,
    shows: Vec<Show>,
    /// The runs that can be edited.
    runs: Vec<Run>,
}

fn color(nums: &[f64]) -> [u8; 3] {
    let c = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    match nums {
        [g] => [c(*g); 3],
        [r, g, b] => [c(*r), c(*g), c(*b)],
        [cy, m, y, k] => [c((1.0 - cy) * (1.0 - k)), c((1.0 - m) * (1.0 - k)), c((1.0 - y) * (1.0 - k))],
        _ => [0, 0, 0],
    }
}

/// The page's content streams, in order.
fn content_streams(doc: &Document, page_id: ObjectId) -> Vec<ObjectId> {
    let Ok(page) = doc.get_dictionary(page_id) else { return vec![] };
    let refs = |arr: &[Object]| arr.iter().filter_map(|o| o.as_reference().ok()).collect::<Vec<_>>();
    match page.get(b"Contents") {
        Ok(Object::Reference(id)) => match doc.get_object(*id) {
            Ok(Object::Array(arr)) => refs(arr),
            _ => vec![*id],
        },
        Ok(Object::Array(arr)) => refs(arr),
        _ => vec![],
    }
}

/// What a content stream's bytes are, walked token by token.
enum Piece {
    /// A literal or hexadecimal string (kept as it is).
    Str,
    /// A comment, to its line end.
    Comment,
    /// NUL, tab, LF, FF, CR or space.
    Space,
    /// `<<`, `>>`, `[`, `]`, `{` or `}`.
    Delim,
    /// A name, number or operator.
    Word,
}

/// The pieces of `content`, with their byte ranges.
fn pieces(content: &[u8]) -> Vec<(Piece, std::ops::Range<usize>)> {
    let space = |b: u8| matches!(b, 0 | 9 | 10 | 12 | 13 | 32);
    let delim = |b: u8| b"()<>[]{}/%".contains(&b);
    let mut out = Vec::new();
    let mut i = 0;
    while i < content.len() {
        let start = i;
        let b = content[i];
        let piece = if space(b) {
            i += 1;
            Piece::Space
        } else if b == b'%' {
            while i < content.len() && content[i] != b'\n' && content[i] != b'\r' {
                i += 1;
            }
            Piece::Comment
        } else if b == b'(' {
            let mut depth = 0usize;
            while i < content.len() {
                match content[i] {
                    b'\\' => i += 1,
                    b'(' => depth += 1,
                    b')' => {
                        depth -= 1;
                        if depth == 0 {
                            i += 1;
                            break;
                        }
                    }
                    _ => {}
                }
                i += 1;
            }
            Piece::Str
        } else if b == b'<' && content.get(i + 1) != Some(&b'<') {
            while i < content.len() && content[i] != b'>' {
                i += 1;
            }
            i += 1;
            Piece::Str
        } else if (b == b'<' || b == b'>') && content.get(i + 1) == Some(&b) {
            i += 2;
            Piece::Delim
        } else if b"[]{}>)".contains(&b) {
            i += 1;
            Piece::Delim
        } else {
            i += 1; // a name's slash, or the word's first byte
            while i < content.len() && !space(content[i]) && !delim(content[i]) {
                i += 1;
            }
            Piece::Word
        };
        out.push((piece, start..i.min(content.len())));
    }
    out
}

/// `content` without its comments, and with NUL and form feeds as plain spaces
/// (strings kept as they are): what lopdf reads to the end.
fn clean_content(content: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(content.len());
    for (piece, range) in pieces(content) {
        match piece {
            Piece::Comment => out.push(b' '),
            Piece::Space => out.push(if matches!(content[range.start], 0 | 12) { b' ' } else { content[range.start] }),
            _ => out.extend_from_slice(&content[range]),
        }
    }
    out
}

/// How many operators `content` holds: words that are neither names, numbers
/// nor true, false and null.
fn operator_count(content: &[u8]) -> usize {
    pieces(content)
        .into_iter()
        .filter(|(piece, range)| {
            let word = &content[range.clone()];
            matches!(piece, Piece::Word)
                && !matches!(word[0], b'/' | b'0'..=b'9' | b'+' | b'-' | b'.')
                && !matches!(word, b"true" | b"false" | b"null")
        })
        .count()
}

/// Whether the content holds an inline image: a `BI` token followed by an `ID` one.
fn has_inline_image(content: &[u8]) -> bool {
    let delim = |b: u8| b.is_ascii_whitespace() || b"()<>[]{}/%".contains(&b);
    let token_at = |i: usize, t: &[u8]| {
        content[i..].starts_with(t)
            && (i == 0 || delim(content[i - 1]))
            && !matches!(content.get(i + t.len()), Some(&b) if !delim(b))
    };
    match (0..content.len()).find(|&i| token_at(i, b"BI")) {
        Some(bi) => (bi + 2..content.len()).any(|j| token_at(j, b"ID")),
        None => false,
    }
}

fn analyze(doc: &Document, page_id: ObjectId, skip: &HashSet<ObjectId>) -> Result<Analysis, String> {
    let mut bytes = Vec::new();
    let mut kept = Vec::new();
    for id in content_streams(doc, page_id) {
        if skip.contains(&id) {
            kept.push(id);
            continue;
        }
        let stream = doc.get_object(id).and_then(Object::as_stream).map_err(|_| "decode".to_string())?;
        let data = if stream.dict.has(b"Filter") { stream.decompressed_content().map_err(|_| "decode".to_string())? } else { stream.content.clone() };
        bytes.extend_from_slice(&data);
        bytes.push(b'\n');
    }
    // lopdf writes an inline image back as a stream object: such a page is not rewritten.
    if has_inline_image(&bytes) {
        return Err("inlineImage".into());
    }
    // lopdf stops at what it cannot read and returns what came before: a
    // comment or NUL padding would cut the page short, and the rest would be
    // lost on save. Read without them, and only content read to its end.
    let bytes = clean_content(&bytes);
    let ops = Content::decode(&bytes).map_err(|_| "decode".to_string())?.operations;
    if ops.len() != operator_count(&bytes) {
        return Err("decode".into());
    }
    if ops.iter().any(|o| o.operator == "BI") {
        return Err("inlineImage".into());
    }
    let fonts: HashMap<Vec<u8>, FontModel> = doc
        .get_page_fonts(page_id)
        .unwrap_or_default()
        .into_iter()
        .map(|(k, d)| (k, FontModel::load(doc, d)))
        .collect();

    let mut used: HashMap<Vec<u8>, HashSet<u32>> = HashMap::new();
    let mut shows: Vec<Show> = Vec::new();
    let mut gs = GState::default();
    let mut stack: Vec<GState> = Vec::new();
    let (mut tlm, mut adv, mut bt) = (IDENTITY, 0.0f64, 0usize);
    let mut joined = false;
    let mut positioned = true;

    for (i, op) in ops.iter().enumerate() {
        let nums: Vec<f64> = op.operands.iter().filter_map(num).collect();
        let line = |tlm: &mut Mat, adv: &mut f64, tx: f64, ty: f64| {
            *tlm = Mat::translate(tx, ty).then(*tlm);
            *adv = 0.0;
        };
        match op.operator.as_str() {
            "q" => stack.push(gs.clone()),
            "Q" => gs = stack.pop().unwrap_or_default(),
            "cm" if nums.len() == 6 => gs.ctm = Mat([nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]]).then(gs.ctm),
            "BT" => {
                tlm = IDENTITY;
                adv = 0.0;
                bt += 1;
                joined = false;
                positioned = true;
            }
            "ET" => {
                joined = false;
                positioned = true;
            }
            "Tf" => {
                gs.font = op.operands.first().and_then(|o| o.as_name().ok()).map(<[u8]>::to_vec);
                gs.size = nums.first().copied().unwrap_or(gs.size);
            }
            "Tc" => gs.tc = nums.first().copied().unwrap_or(0.0),
            "Tw" => gs.tw = nums.first().copied().unwrap_or(0.0),
            "Tz" => gs.th = nums.first().copied().unwrap_or(100.0) / 100.0,
            "TL" => gs.tl = nums.first().copied().unwrap_or(0.0),
            "Ts" => gs.ts = nums.first().copied().unwrap_or(0.0),
            "Tr" => gs.tr = nums.first().copied().unwrap_or(0.0) as i64,
            "Td" | "TD" if nums.len() == 2 => {
                if op.operator == "TD" {
                    gs.tl = -nums[1];
                }
                line(&mut tlm, &mut adv, nums[0], nums[1]);
                positioned = true;
            }
            "Tm" if nums.len() == 6 => {
                tlm = Mat([nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]]);
                adv = 0.0;
                positioned = true;
            }
            "T*" => {
                line(&mut tlm, &mut adv, 0.0, -gs.tl);
                positioned = true;
            }
            "g" | "rg" | "k" => gs.fill = color(&nums),
            "sc" | "scn" if !nums.is_empty() && op.operands.iter().all(|o| num(o).is_some()) => gs.fill = color(&nums),
            "cs" => gs.fill = [0, 0, 0],
            "Tj" | "'" | "\"" | "TJ" => {
                if op.operator == "\"" && nums.len() >= 2 {
                    gs.tw = nums[0];
                    gs.tc = nums[1];
                }
                if op.operator != "Tj" && op.operator != "TJ" {
                    line(&mut tlm, &mut adv, 0.0, -gs.tl);
                    positioned = true;
                }
                let items: Vec<&Object> = match op.operands.last() {
                    Some(Object::Array(a)) if op.operator == "TJ" => a.iter().collect(),
                    Some(o @ Object::String(..)) => vec![o],
                    _ => vec![],
                };
                let Some(key) = gs.font.clone() else { continue };
                let font = fonts.get(&key);
                // Only numbers (a TJ that moves without showing): positioning, not text.
                if !items.iter().any(|o| matches!(o, Object::String(..))) {
                    for o in items {
                        adv -= num(o).unwrap_or(0.0) / 1000.0 * gs.size * gs.th;
                    }
                    continue;
                }
                let start_tm = Mat::translate(adv, 0.0).then(tlm);
                let mut text = String::new();
                // A show with the wrong operands (a `"` without its two numbers) is drawn, not offered.
                let well_formed = match op.operator.as_str() {
                    "\"" => op.operands.len() == 3 && num(&op.operands[0]).is_some() && num(&op.operands[1]).is_some(),
                    _ => op.operands.len() == 1,
                };
                let mut decodable = well_formed && font.is_some_and(|f| f.supported);
                let font_used = used.entry(key.clone()).or_default();
                for o in items {
                    match o {
                        Object::String(s, _) => {
                            let Some(font) = font else { break };
                            for code in font.codes(s) {
                                font_used.insert(code);
                                match font.decode(code) {
                                    Some(t) => text.push_str(&t),
                                    None => decodable = false,
                                }
                                let space = !font.two_byte && code == 32;
                                adv += (font.width(code) / 1000.0 * gs.size + gs.tc + if space { gs.tw } else { 0.0 }) * gs.th;
                            }
                        }
                        o => {
                            let n = num(o).unwrap_or(0.0);
                            adv -= n / 1000.0 * gs.size * gs.th;
                            if n <= -200.0 && !text.is_empty() && !text.ends_with(' ') {
                                text.push(' ');
                            }
                        }
                    }
                }
                let t0 = start_tm.then(gs.ctm);
                let t1 = Mat::translate(adv, 0.0).then(tlm).then(gs.ctm);
                let [a, b, c, d, _, _] = t0.0;
                let upright = a > 0.0 && d > 0.0 && b.abs() <= 1e-3 * a && c.abs() <= 1e-3 * d;
                if !positioned {
                    if let Some(prev) = shows.last_mut().filter(|p| p.bt == bt) {
                        prev.continued = true;
                    }
                }
                shows.push(Show {
                    op: i,
                    font: key,
                    size: gs.size,
                    th: gs.th,
                    fill: gs.fill,
                    tr: gs.tr,
                    start: t0.apply(0.0, gs.ts),
                    end: t1.apply(0.0, gs.ts),
                    size_user: gs.size * d,
                    upright,
                    text,
                    decodable,
                    bt,
                    joined,
                    tlm_end: tlm,
                    adv_end: adv,
                    continued: false,
                });
                joined = true;
                positioned = false;
            }
            // Marked content and state that does not change filled text.
            "BDC" | "BMC" | "EMC" | "MP" | "DP" | "gs" | "G" | "RG" | "K" | "SC" | "SCN" | "CS" | "w" | "J" | "j"
            | "M" | "d" | "ri" | "i" | "sc" | "scn" | "cm" | "Td" | "TD" | "Tm" => {}
            _ => joined = false,
        }
    }

    // Group the shows into runs.
    let mut groups: Vec<Vec<usize>> = Vec::new();
    for (k, s) in shows.iter().enumerate() {
        let join = groups.last().and_then(|g| g.last()).is_some_and(|&p| {
            let p = &shows[p];
            let gap = s.start.0 - p.end.0;
            let em = s.size_user.abs().max(0.01);
            s.joined && p.bt == s.bt && p.font == s.font && p.size == s.size && p.fill == s.fill && p.tr == s.tr
                && p.upright && s.upright && (s.start.1 - p.end.1).abs() < 0.2 * em && gap > -0.3 * em && gap < 0.8 * em
        });
        if join {
            groups.last_mut().unwrap().push(k);
        } else {
            groups.push(vec![k]);
        }
    }
    let mut runs = Vec::new();
    for g in groups {
        let first = &shows[g[0]];
        let last = &shows[*g.last().unwrap()];
        let Some(font) = fonts.get(&first.font) else { continue };
        if !g.iter().all(|&k| shows[k].decodable && shows[k].upright) || first.size_user <= 0.0 {
            continue;
        }
        // What follows depends on where the run ends: only with the font's own widths.
        if last.continued && !font.widths_known {
            continue;
        }
        let mut text = String::new();
        for (n, &k) in g.iter().enumerate() {
            let s = &shows[k];
            if n > 0 {
                let gap = s.start.0 - shows[g[n - 1]].end.0;
                if gap > 0.15 * s.size_user && !text.ends_with(' ') && !s.text.starts_with(' ') {
                    text.push(' ');
                }
            }
            text.push_str(&s.text);
        }
        if text.trim().is_empty() {
            continue;
        }
        runs.push(Run { shows: g, text });
    }
    Ok(Analysis { ops, kept, fonts, used, shows, runs })
}

/// The editable text of page `page` (1-based). `skip`: content streams that
/// are not page text (PDF Rider's annotation streams).
pub fn page_text(doc: &Document, page: u32, skip: &HashSet<ObjectId>) -> Result<PageText, String> {
    let page_id = *doc.get_pages().get(&page).ok_or_else(|| format!("page {page} not found in document"))?;
    let signed = has_signature(doc);
    let a = match analyze(doc, page_id, skip) {
        Ok(a) => a,
        Err(reason) => return Ok(PageText { runs: vec![], fonts: vec![], signed, unsupported: Some(reason) }),
    };
    let mut fonts: Vec<RunFont> = Vec::new();
    let mut font_index: HashMap<&[u8], u32> = HashMap::new();
    let mut runs = Vec::new();
    for run in &a.runs {
        let first = &a.shows[run.shows[0]];
        let last = &a.shows[*run.shows.last().unwrap()];
        let index = *font_index.entry(first.font.as_slice()).or_insert_with(|| {
            let f = &a.fonts[&first.font];
            let mut chars: Vec<char> = f.available(a.used.get(&first.font)).into_iter().collect();
            chars.sort_unstable();
            let (class, bold, italic) = super::system_font::style_of_standard(f.fallback);
            let similar = super::system_font::similar_family(&f.name, class, bold, italic, &f.char_widths(a.used.get(&first.font)));
            fonts.push(RunFont { name: f.name.clone(), chars: chars.into_iter().collect(), fallback: f.fallback.to_string(), similar });
            fonts.len() as u32 - 1
        });
        runs.push(TextRun {
            id: first.op as u32,
            font: index,
            text: run.text.clone(),
            x: first.start.0,
            y: first.start.1,
            width: last.end.0 - first.start.0,
            size: first.size_user,
            color: RgbColor { r: first.fill[0], g: first.fill[1], b: first.fill[2] },
            invisible: first.tr == 3 || first.tr == 7,
        });
    }
    Ok(PageText { runs, fonts, signed, unsupported: None })
}

/// The operator showing `text` in `font`, when every character is in it; a
/// space missing from a subset is written as spacing.
fn show_in_font(font: &FontModel, used: Option<&HashSet<u32>>, text: &str) -> Option<Operation> {
    let avail = font.available(used);
    let space = font.space_code(used);
    let mut items: Vec<Object> = Vec::new();
    let mut cur: Vec<u8> = Vec::new();
    for c in text.chars() {
        if c == ' ' && space.is_none() {
            if !cur.is_empty() {
                items.push(Object::String(std::mem::take(&mut cur), StringFormat::Hexadecimal));
            }
            items.push(Object::Real(-DEFAULT_SPACE as f32));
            continue;
        }
        let code = if c == ' ' { space? } else if avail.contains(&c) { font.encode(c, used)? } else { return None };
        cur.extend(font.code_bytes(code));
    }
    if !cur.is_empty() {
        items.push(Object::String(cur, StringFormat::Hexadecimal));
    }
    Some(match items.as_slice() {
        [single @ Object::String(..)] => Operation::new("Tj", vec![single.clone()]),
        _ => Operation::new("TJ", vec![Object::Array(items)]),
    })
}

/// The page's /Resources, resolved (its own, else inherited), as a dictionary.
fn effective_resources(doc: &Document, page_id: ObjectId) -> Dictionary {
    let mut cursor = Some(page_id);
    let mut seen = HashSet::new();
    while let Some(id) = cursor {
        if !seen.insert(id) {
            break;
        }
        let Ok(dict) = doc.get_dictionary(id) else { break };
        if let Ok(res) = dict.get(b"Resources") {
            if let Ok(d) = deref(doc, res).as_dict() {
                return d.clone();
            }
        }
        cursor = dict.get(b"Parent").and_then(Object::as_reference).ok();
    }
    Dictionary::new()
}

/// Applies `edits` to the document, as part of an incremental update.
/// `skip`: content streams that are not page text (kept as separate entries).
pub fn apply_text_edits(inc: &mut IncrementalDocument, edits: &[TextEdit], skip: &HashSet<ObjectId>) -> Result<(), String> {
    use super::system_font::{self, SystemFace};
    let mut by_page: std::collections::BTreeMap<u32, Vec<&TextEdit>> = Default::default();
    for e in edits {
        by_page.entry(e.page).or_default().push(e);
    }
    // Installed fonts embedded for missing characters, shared by the pages:
    // the face, its object id (given when a page first uses it), its glyphs.
    let mut embedded: Vec<(SystemFace, Option<ObjectId>, std::collections::BTreeMap<u16, char>)> = Vec::new();
    for (page, edits) in by_page {
        let doc = inc.get_prev_documents();
        let page_id = *doc.get_pages().get(&page).ok_or_else(|| format!("{STALE}: page {page} not found"))?;
        let a = analyze(doc, page_id, skip).map_err(|r| format!("{STALE}: page {page}: {r}"))?;
        let mut replace: HashMap<usize, Vec<Operation>> = HashMap::new();
        let mut after: HashMap<usize, Vec<Operation>> = HashMap::new();
        let mut fallbacks: Vec<(&'static str, String)> = Vec::new();
        // Resource name → index in `embedded`.
        let mut page_embedded: Vec<(String, usize)> = Vec::new();

        for e in edits {
            let run = a
                .runs
                .iter()
                .find(|r| a.shows[r.shows[0]].op as u32 == e.run && r.text == e.original)
                .ok_or_else(|| format!("{STALE}: \"{}\" is no longer on page {page}", e.original))?;
            let first = &a.shows[run.shows[0]];
            let last = &a.shows[*run.shows.last().unwrap()];
            let font = &a.fonts[&first.font];
            let used = a.used.get(&first.font);
            let content: String = e.content.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();

            let mut new_ops = Vec::new();
            let original = &a.ops[first.op];
            match original.operator.as_str() {
                "'" => new_ops.push(Operation::new("T*", vec![])),
                "\"" => {
                    // Only listed with its two numbers (analyze): kept as they were.
                    if let [tw, tc, _] = original.operands.as_slice() {
                        new_ops.push(Operation::new("Tw", vec![tw.clone()]));
                        new_ops.push(Operation::new("Tc", vec![tc.clone()]));
                    }
                    new_ops.push(Operation::new("T*", vec![]));
                }
                _ => {}
            }
            if !content.is_empty() {
                if let Some(show) = show_in_font(font, used, &content) {
                    new_ops.push(show);
                } else {
                    let missing: String = content.chars().filter(|&c| super::ocr_text::win_ansi(c).is_none()).collect();
                    if !missing.is_empty() {
                        return Err(format!("{UNSUPPORTED_CHARS}: {missing}"));
                    }
                    // Visible text: in the document's family taken from this
                    // computer (or the usual one of its kind), embedded.
                    let (class, bold, italic) = system_font::style_of_standard(font.fallback);
                    let invisible = first.tr == 3 || first.tr == 7;
                    let system = (!invisible).then(|| system_font::find(&font.name, class, bold, italic, &font.char_widths(used), &content)).flatten();
                    if let Some(face) = system {
                        let n = embedded.iter().position(|e| e.0.same(&face)).unwrap_or_else(|| {
                            embedded.push((face, None, Default::default()));
                            embedded.len() - 1
                        });
                        let (face, _, used) = &mut embedded[n];
                        let shown = system_font::encode(face, &content, used).ok_or("TEXT_EDIT_FONT: a character is missing")?;
                        let key = format!("PdfRiderEditFont{}", n + 1);
                        if !page_embedded.iter().any(|(k, _)| *k == key) {
                            page_embedded.push((key.clone(), n));
                        }
                        let size = Object::Real(first.size as f32);
                        new_ops.push(Operation::new("Tf", vec![Object::Name(key.into_bytes()), size.clone()]));
                        new_ops.push(Operation::new("Tj", vec![shown]));
                        new_ops.push(Operation::new("Tf", vec![Object::Name(first.font.clone()), size]));
                    } else {
                        let key = format!("PdfRiderEdit{}", font.fallback.replace('-', ""));
                        if !fallbacks.iter().any(|(_, k)| *k == key) {
                            fallbacks.push((font.fallback, key.clone()));
                        }
                        let size = Object::Real(first.size as f32);
                        new_ops.push(Operation::new("Tf", vec![Object::Name(key.into_bytes()), size.clone()]));
                        new_ops.push(Operation::new("Tj", vec![Object::String(super::ocr_text::encode_win_ansi(&content), StringFormat::Hexadecimal)]));
                        new_ops.push(Operation::new("Tf", vec![Object::Name(first.font.clone()), size]));
                    }
                }
            }
            replace.insert(first.op, new_ops);
            for &k in &run.shows[1..] {
                replace.insert(a.shows[k].op, vec![]);
            }
            if last.continued {
                // Put the text matrix back where the old run left it.
                let mut restore = vec![Operation::new("Tm", last.tlm_end.operands())];
                let scale = last.size * last.th;
                if last.adv_end != 0.0 && scale != 0.0 {
                    restore.push(Operation::new("TJ", vec![Object::Array(vec![Object::Real((-last.adv_end * 1000.0 / scale) as f32)])]));
                }
                after.insert(last.op, restore);
            }
        }

        let mut ops = Vec::with_capacity(a.ops.len() + 8);
        for (i, op) in a.ops.into_iter().enumerate() {
            match replace.remove(&i) {
                Some(r) => ops.extend(r),
                None => ops.push(op),
            }
            if let Some(r) = after.remove(&i) {
                ops.extend(r);
            }
        }
        let encoded = Content { operations: ops }.encode().map_err(|e| e.to_string())?;
        let resources = if fallbacks.is_empty() && page_embedded.is_empty() {
            None
        } else {
            let mut res = effective_resources(doc, page_id);
            let mut font_dict = res.get(b"Font").ok().and_then(|f| deref(doc, f).as_dict().ok()).cloned().unwrap_or_default();
            for (base, key) in &fallbacks {
                let id = inc.new_document.add_object(dictionary! {
                    "Type" => "Font", "Subtype" => "Type1", "BaseFont" => Object::Name(base.as_bytes().to_vec()),
                    "Encoding" => "WinAnsiEncoding",
                });
                font_dict.set(key.as_bytes().to_vec(), Object::Reference(id));
            }
            for (key, n) in &page_embedded {
                let id = *embedded[*n].1.get_or_insert_with(|| inc.new_document.new_object_id());
                font_dict.set(key.as_bytes().to_vec(), Object::Reference(id));
            }
            res.set("Font", Object::Dictionary(font_dict));
            Some(res)
        };
        let mut stream = Stream::new(dictionary! {}, encoded);
        let _ = stream.compress();
        let stream_id = inc.new_document.add_object(Object::Stream(stream));
        inc.opt_clone_object_to_new_document(page_id).map_err(|e| e.to_string())?;
        let page_dict = inc.new_document.get_object_mut(page_id).and_then(Object::as_dict_mut).map_err(|e| e.to_string())?;
        let mut contents = vec![Object::Reference(stream_id)];
        contents.extend(a.kept.iter().map(|&id| Object::Reference(id)));
        page_dict.set("Contents", Object::Array(contents));
        if let Some(res) = resources {
            page_dict.set("Resources", Object::Dictionary(res));
        }
    }
    for (face, id, used) in &embedded {
        if let Some(id) = id {
            system_font::write_font(&mut inc.new_document, *id, face, used)?;
        }
    }
    Ok(())
}

/// Whether the document holds a digital signature (editing the pages invalidates it).
pub fn has_signature(doc: &Document) -> bool {
    let Ok(cat) = doc.catalog() else { return false };
    let Some(form) = cat.get(b"AcroForm").ok().and_then(|f| deref(doc, f).as_dict().ok()) else { return false };
    if form.get(b"SigFlags").ok().and_then(num).is_some_and(|f| f as i64 & 1 != 0) {
        return true;
    }
    let mut stack: Vec<&Object> = form.get(b"Fields").ok().and_then(|f| deref(doc, f).as_array().ok()).map(|a| a.iter().collect()).unwrap_or_default();
    let mut seen = 0;
    while let Some(o) = stack.pop() {
        seen += 1;
        if seen > 10_000 {
            break;
        }
        let Ok(field) = deref(doc, o).as_dict() else { continue };
        if field.get(b"FT").and_then(Object::as_name).ok() == Some(b"Sig") && field.has(b"V") {
            return true;
        }
        if let Some(kids) = field.get(b"Kids").ok().and_then(|k| deref(doc, k).as_array().ok()) {
            stack.extend(kids.iter());
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A one-page document: `fonts` is the page's /Font dictionary, `streams` its content streams.
    fn pdf_with(fonts: Dictionary, streams: &[&[u8]], extra: impl FnOnce(&mut Document, ObjectId)) -> Vec<u8> {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let contents: Vec<Object> = streams
            .iter()
            .map(|s| Object::Reference(doc.add_object(Stream::new(dictionary! {}, s.to_vec()))))
            .collect();
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Resources" => dictionary! { "Font" => fonts },
            "Contents" => if contents.len() == 1 { contents[0].clone() } else { Object::Array(contents) },
        });
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! {
            "Type" => "Pages", "Count" => 1, "Kids" => vec![page_id.into()],
        }));
        let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", cat);
        extra(&mut doc, page_id);
        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();
        bytes
    }

    fn pdf(fonts: Dictionary, content: &[u8]) -> Vec<u8> {
        pdf_with(fonts, &[content], |_, _| {})
    }

    /// Helvetica, not embedded, WinAnsi, with its real widths for the ASCII it shows.
    fn helvetica() -> Dictionary {
        // Helvetica AFM widths for 32..=126.
        let w: [i64; 95] = [
            278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556,
            556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278,
            500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469,
            556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500,
            278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
        ];
        dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding",
            "FirstChar" => 32, "LastChar" => 126, "Widths" => w.iter().map(|&x| Object::Integer(x)).collect::<Vec<_>>(),
        }
    }

    fn fonts(entries: Vec<(&str, Dictionary)>) -> Dictionary {
        let mut d = Dictionary::new();
        for (k, v) in entries {
            d.set(k, Object::Dictionary(v));
        }
        d
    }

    fn list(bytes: &[u8]) -> PageText {
        let doc = Document::load_mem(bytes).unwrap();
        page_text(&doc, 1, &HashSet::new()).unwrap()
    }

    fn edited(bytes: &[u8], edits: &[TextEdit]) -> Result<Document, String> {
        edited_skipping(bytes, edits, &HashSet::new())
    }

    fn edited_skipping(bytes: &[u8], edits: &[TextEdit], skip: &HashSet<ObjectId>) -> Result<Document, String> {
        let mut inc = IncrementalDocument::create_from(bytes.to_vec(), Document::load_mem(bytes).unwrap());
        apply_text_edits(&mut inc, edits, skip)?;
        let mut out = Vec::new();
        inc.save_to(&mut out).unwrap();
        assert!(out.starts_with(bytes), "an incremental update: the original bytes are kept");
        Ok(Document::load_mem(&out).unwrap())
    }

    fn edit(run: &TextRun, content: &str) -> TextEdit {
        TextEdit { page: 1, run: run.id, original: run.text.clone(), content: content.into() }
    }

    fn ops(doc: &Document) -> Vec<Operation> {
        let page_id = doc.get_pages()[&1];
        Content::decode(&doc.get_page_content(page_id).unwrap()).unwrap().operations
    }

    /// Every string the page's content shows, as raw bytes.
    fn shown(doc: &Document) -> Vec<Vec<u8>> {
        let mut out = Vec::new();
        for op in ops(doc) {
            for o in &op.operands {
                match o {
                    Object::String(s, _) => out.push(s.clone()),
                    Object::Array(a) => a.iter().for_each(|x| if let Object::String(s, _) = x { out.push(s.clone()) }),
                    _ => {}
                }
            }
        }
        out
    }

    fn shows(doc: &Document, needle: &[u8]) -> bool {
        shown(doc).iter().any(|s| s.windows(needle.len()).any(|w| w == needle))
    }

    const INVOICE: &[u8] = b"BT /F1 12 Tf 72 700 Td (Invoice 2025-03-14) Tj 0 -20 Td (Total: 120.00 EUR) Tj ET";

    #[test]
    fn lines_are_listed_with_their_font_position_and_size() {
        let page = list(&pdf(fonts(vec![("F1", helvetica())]), INVOICE));
        let texts: Vec<&str> = page.runs.iter().map(|r| r.text.as_str()).collect();
        assert_eq!(texts, ["Invoice 2025-03-14", "Total: 120.00 EUR"]);
        let total = &page.runs[1];
        assert_eq!((total.x, total.y, total.size), (72.0, 680.0, 12.0));
        // "Total: 120.00 EUR" in Helvetica 12 pt.
        assert!((total.width - 98.712).abs() < 0.01, "{}", total.width);
        assert_eq!(page.fonts[total.font as usize].name, "Helvetica");
        assert_eq!(page.fonts[total.font as usize].fallback, "Helvetica");
        assert!(!total.invisible);
        assert!(!page.signed);
    }

    #[test]
    fn spacing_in_tj_arrays_reads_as_spaces() {
        let page = list(&pdf(fonts(vec![("F1", helvetica())]), b"BT /F1 10 Tf 50 500 Td [(Hello) -300 (World) 20 (!)] TJ ET"));
        assert_eq!(page.runs[0].text, "Hello World!");
    }

    #[test]
    fn the_old_text_is_removed_and_the_new_one_shown_in_the_same_font_and_place() {
        let bytes = pdf(fonts(vec![("F1", helvetica())]), INVOICE);
        let page = list(&bytes);
        let out = edited(&bytes, &[edit(&page.runs[1], "Total: 135.50 EUR")]).unwrap();
        assert!(!shows(&out, b"120.00"), "the old amount is gone from the content");
        assert!(shows(&out, b"Total: 135.50 EUR"));
        assert!(shows(&out, b"Invoice 2025-03-14"), "the other line is untouched");
        let after = page_text(&out, 1, &HashSet::new()).unwrap();
        let total = after.runs.iter().find(|r| r.text == "Total: 135.50 EUR").expect("listed again");
        assert_eq!((total.x, total.y, total.size), (72.0, 680.0, 12.0));
        assert_eq!(after.fonts[total.font as usize].name, "Helvetica", "same font");
        // No new font resource was needed.
        let res = out.get_dictionary(out.get_pages()[&1]).unwrap().get(b"Resources").unwrap().as_dict().unwrap();
        assert_eq!(res.get(b"Font").unwrap().as_dict().unwrap().len(), 1);
    }

    #[test]
    fn an_empty_edit_removes_the_line() {
        let bytes = pdf(fonts(vec![("F1", helvetica())]), INVOICE);
        let page = list(&bytes);
        let out = edited(&bytes, &[edit(&page.runs[0], "")]).unwrap();
        assert!(!shows(&out, b"Invoice"));
        let after = page_text(&out, 1, &HashSet::new()).unwrap();
        assert_eq!(after.runs.len(), 1);
        assert_eq!((after.runs[0].x, after.runs[0].y), (72.0, 680.0), "the next line keeps its place");
    }

    #[test]
    fn text_shown_after_the_run_in_the_same_text_object_keeps_its_place() {
        // "100" (red) goes on from where "Price: " ended: no positioning between.
        let content = b"BT /F1 12 Tf 72 700 Td (Price: ) Tj 1 0 0 rg (100) Tj ET";
        let bytes = pdf(fonts(vec![("F1", helvetica())]), content);
        let page = list(&bytes);
        assert_eq!(page.runs.len(), 2, "a colour change starts a new run");
        let before = page.runs[1].x;
        let out = edited(&bytes, &[edit(&page.runs[0], "Cost (incl. VAT): ")]).unwrap();
        let after = page_text(&out, 1, &HashSet::new()).unwrap();
        let price = after.runs.iter().find(|r| r.text == "100").unwrap();
        assert!((price.x - before).abs() < 0.01, "{} vs {before}", price.x);
        assert_eq!(price.color.r, 255, "still red");
    }

    /// A TrueType font subset to the glyphs of "Hello World".
    fn subset_font() -> Dictionary {
        let mut widths = vec![Object::Integer(0); 95];
        for c in "Hello World".bytes() {
            widths[(c - 32) as usize] = Object::Integer(600);
        }
        dictionary! {
            "Type" => "Font", "Subtype" => "TrueType", "BaseFont" => "ABCDEF+Arial-BoldMT", "Encoding" => "WinAnsiEncoding",
            "FirstChar" => 32, "LastChar" => 126, "Widths" => widths,
            "FontDescriptor" => dictionary! { "Type" => "FontDescriptor", "FontName" => "ABCDEF+Arial-BoldMT", "Flags" => 32, "ItalicAngle" => 0 },
        }
    }

    #[test]
    fn a_subset_font_offers_only_the_characters_the_document_uses() {
        let bytes = pdf(fonts(vec![("F2", subset_font())]), b"BT /F2 14 Tf 100 600 Td (Hello World) Tj ET");
        let page = list(&bytes);
        let font = &page.fonts[page.runs[0].font as usize];
        assert_eq!(font.name, "Arial-BoldMT");
        let mut chars: Vec<char> = font.chars.chars().collect();
        chars.sort();
        assert_eq!(chars.into_iter().collect::<String>(), "HWdelor");
        assert_eq!(font.fallback, "Helvetica-Bold");

        // Rearranging its glyphs keeps the font.
        let out = edited(&bytes, &[edit(&page.runs[0], "World Hello")]).unwrap();
        assert!(shows(&out, b"World Hello"));
        let fonts_after = out.get_dictionary(out.get_pages()[&1]).unwrap().get(b"Resources").unwrap().as_dict().unwrap()
            .get(b"Font").unwrap().as_dict().unwrap().len();
        assert_eq!(fonts_after, 1);
    }

    #[test]
    fn a_missing_character_is_written_in_the_installed_family_embedded() {
        if super::super::system_font::installed().is_empty() {
            eprintln!("skipped: no installed fonts (not Windows)");
            return;
        }
        let bytes = pdf(fonts(vec![("F2", subset_font())]), b"BT /F2 14 Tf 100 600 Td (Hello World) Tj ET");
        let page = list(&bytes);
        assert_eq!(page.fonts[0].similar.as_deref(), Some("Arial"), "the app draws the line in Arial");
        let out = edited(&bytes, &[edit(&page.runs[0], "Help me")]).unwrap();
        let mut saved = Vec::new();
        out.clone().save_to(&mut saved).unwrap();
        assert_eq!(list(&saved).runs.iter().map(|r| r.text.as_str()).collect::<Vec<_>>(), ["Help me"], "read back as typed");

        let res = out.get_dictionary(out.get_pages()[&1]).unwrap().get(b"Resources").unwrap().as_dict().unwrap();
        let font = match res.get(b"Font").unwrap().as_dict().unwrap().get(b"PdfRiderEditFont1").unwrap() {
            Object::Reference(id) => out.get_dictionary(*id).unwrap(),
            _ => panic!("a font object"),
        };
        assert_eq!(font.get(b"Subtype").unwrap().as_name().unwrap(), b"Type0");
        let base = String::from_utf8_lossy(font.get(b"BaseFont").unwrap().as_name().unwrap()).into_owned();
        assert!(base.ends_with("+Arial-BoldMT"), "the same family and style, subset: {base}");
        let cid = out.get_dictionary(font.get(b"DescendantFonts").unwrap().as_array().unwrap()[0].as_reference().unwrap()).unwrap();
        let fd = out.get_dictionary(cid.get(b"FontDescriptor").unwrap().as_reference().unwrap()).unwrap();
        let file = out.get_object(fd.get(b"FontFile2").unwrap().as_reference().unwrap()).unwrap().as_stream().unwrap();
        let program = file.decompressed_content().unwrap();
        assert!(ttf_parser::Face::parse(&program, 0).is_ok(), "an embedded font program");
        assert!(program.len() < 200_000, "a subset, {} bytes", program.len());
        let names: Vec<String> = ops(&out).iter().filter(|o| o.operator == "Tf")
            .map(|o| String::from_utf8_lossy(o.operands[0].as_name().unwrap()).into_owned()).collect();
        assert_eq!(names.last().map(String::as_str), Some("F2"), "{names:?}");
    }

    #[test]
    fn a_missing_character_switches_the_run_to_a_similar_standard_font() {
        // When no installed font fits (or off Windows).
        super::super::system_font::OFF.with(|o| o.set(true));
        let bytes = pdf(fonts(vec![("F2", subset_font())]), b"BT /F2 14 Tf 100 600 Td (Hello World) Tj ET");
        let page = list(&bytes);
        let out = edited(&bytes, &[edit(&page.runs[0], "Help me")]).unwrap();
        assert!(!shows(&out, b"Hello World"));
        assert!(shows(&out, b"Help me"));
        let res = out.get_dictionary(out.get_pages()[&1]).unwrap().get(b"Resources").unwrap().as_dict().unwrap();
        let fonts_after = res.get(b"Font").unwrap().as_dict().unwrap();
        let added: Vec<String> = fonts_after
            .iter()
            .filter(|(k, _)| k.as_slice() != b"F2")
            .map(|(_, v)| {
                let d = match v { Object::Reference(id) => out.get_dictionary(*id).unwrap(), Object::Dictionary(d) => d, _ => panic!() };
                String::from_utf8_lossy(d.get(b"BaseFont").unwrap().as_name().unwrap()).into_owned()
            })
            .collect();
        assert_eq!(added, ["Helvetica-Bold"]);
        // The original font is set back after the run: what follows is not affected.
        let names: Vec<String> = ops(&out).iter().filter(|o| o.operator == "Tf")
            .map(|o| String::from_utf8_lossy(o.operands[0].as_name().unwrap()).into_owned()).collect();
        assert_eq!(names.last().map(String::as_str), Some("F2"), "{names:?}");
    }

    #[test]
    fn characters_neither_in_the_font_nor_in_win_ansi_are_refused() {
        let bytes = pdf(fonts(vec![("F2", subset_font())]), b"BT /F2 14 Tf 100 600 Td (Hello World) Tj ET");
        let page = list(&bytes);
        let err = edited(&bytes, &[edit(&page.runs[0], "Привет")]).unwrap_err();
        assert!(err.starts_with(UNSUPPORTED_CHARS), "{err}");
    }

    #[test]
    fn an_edit_of_a_run_that_changed_is_refused() {
        let bytes = pdf(fonts(vec![("F1", helvetica())]), INVOICE);
        let page = list(&bytes);
        let mut e = edit(&page.runs[1], "Total: 0");
        e.original = "Total: 999.00 EUR".into();
        assert!(edited(&bytes, &[e]).unwrap_err().starts_with(STALE));
    }

    /// A CID font (Identity-H) whose ToUnicode maps glyphs 1..=6 to "Helo W".
    fn identity_font(doc: &mut Document) -> ObjectId {
        let cmap = b"/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n6 beginbfchar\n<0001> <0048>\n<0002> <0065>\n<0003> <006C>\n<0004> <006F>\n<0005> <0020>\n<0006> <0057>\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n";
        let to_unicode = doc.add_object(Stream::new(dictionary! {}, cmap.to_vec()));
        doc.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type0", "BaseFont" => "QRSTUV+NotoSans", "Encoding" => "Identity-H",
            "ToUnicode" => to_unicode,
            "DescendantFonts" => vec![Object::Dictionary(dictionary! {
                "Type" => "Font", "Subtype" => "CIDFontType2", "BaseFont" => "QRSTUV+NotoSans",
                "CIDSystemInfo" => dictionary! { "Registry" => Object::string_literal("Adobe"), "Ordering" => Object::string_literal("Identity"), "Supplement" => 0 },
                "DW" => 500, "W" => vec![1.into(), vec![700.into(), 550.into(), 250.into(), 600.into(), 260.into(), 900.into()].into()],
            })],
        })
    }

    fn identity_pdf() -> Vec<u8> {
        // "Hello" then "World"? Only the glyphs of "Hello W" are in the subset.
        pdf_with(Dictionary::new(), &[b"BT /F3 20 Tf 60 400 Td <00010002000300030004000500060004> Tj ET"], |doc, page_id| {
            let font = identity_font(doc);
            let page = doc.get_object_mut(page_id).unwrap().as_dict_mut().unwrap();
            page.set("Resources", dictionary! { "Font" => dictionary! { "F3" => font } });
        })
    }

    #[test]
    fn cid_fonts_are_read_and_written_through_their_to_unicode_map() {
        let bytes = identity_pdf();
        let page = list(&bytes);
        assert_eq!(page.runs[0].text, "Hello Wo");
        // Widths from /W: 700+550+250+250+600+260+900+600 thousandths of 20 pt.
        assert!((page.runs[0].width - 82.2).abs() < 0.01, "{}", page.runs[0].width);
        let out = edited(&bytes, &[edit(&page.runs[0], "Hole")]).unwrap();
        assert!(shows(&out, &[0, 1, 0, 4, 0, 3, 0, 2]), "{:?}", shown(&out));
        assert!(!shows(&out, &[0, 6]), "the W is gone");
    }

    #[test]
    fn a_space_missing_from_a_cid_subset_is_written_as_spacing() {
        // A subset without a space glyph: words are spaced with TJ offsets.
        let bytes = pdf_with(Dictionary::new(), &[b"BT /F3 20 Tf 60 400 Td [<0001000200030003> -250 <0004>] TJ ET"], |doc, page_id| {
            let font = identity_font(doc);
            let page = doc.get_object_mut(page_id).unwrap().as_dict_mut().unwrap();
            page.set("Resources", dictionary! { "Font" => dictionary! { "F3" => font } });
        });
        let page = list(&bytes);
        assert_eq!(page.runs[0].text, "Hell o");
        let out = edited(&bytes, &[edit(&page.runs[0], "Hello Hell")]).unwrap();
        let fonts_after = out.get_dictionary(out.get_pages()[&1]).unwrap().get(b"Resources").unwrap().as_dict().unwrap()
            .get(b"Font").unwrap().as_dict().unwrap().len();
        assert_eq!(fonts_after, 1, "kept its own font");
        let tj = ops(&out).into_iter().find(|o| o.operator == "TJ").expect("written as TJ");
        assert_eq!(tj.operands[0].as_array().unwrap().len(), 3, "{tj:?}");
    }

    #[test]
    fn invisible_ocr_text_stays_invisible() {
        let content = b"q 595 0 0 842 0 0 cm Q\nq BT 3 Tr /F1 10 Tf 20 0 0 10 100 202 Tm (Facture) Tj ET Q";
        let bytes = pdf(fonts(vec![("F1", helvetica())]), content);
        let page = list(&bytes);
        assert!(page.runs[0].invisible);
        let out = edited(&bytes, &[edit(&page.runs[0], "Invoice")]).unwrap();
        let after = page_text(&out, 1, &HashSet::new()).unwrap();
        assert_eq!(after.runs[0].text, "Invoice");
        assert!(after.runs[0].invisible);
    }

    #[test]
    fn a_page_in_several_streams_is_edited_and_the_annotation_stream_is_kept_apart() {
        let annot: &[u8] = b"BT /F1 9 Tf 300 300 Td (my note) Tj ET";
        let bytes = pdf_with(fonts(vec![("F1", helvetica())]), &[b"BT /F1 12 Tf 72 700 Td", b"(Invoice 2025) Tj ET", annot], |_, _| {});
        let doc = Document::load_mem(&bytes).unwrap();
        let page_id = doc.get_pages()[&1];
        let annot_id = doc.get_dictionary(page_id).unwrap().get(b"Contents").unwrap().as_array().unwrap()[2].as_reference().unwrap();
        let skip: HashSet<ObjectId> = [annot_id].into();
        let page = page_text(&doc, 1, &skip).unwrap();
        let texts: Vec<&str> = page.runs.iter().map(|r| r.text.as_str()).collect();
        assert_eq!(texts, ["Invoice 2025"], "annotation text is not page text");

        let out = edited_skipping(&bytes, &[edit(&page.runs[0], "Invoice 2026")], &skip).unwrap();
        let contents = out.get_dictionary(page_id).unwrap().get(b"Contents").unwrap().as_array().unwrap().clone();
        assert_eq!(contents.len(), 2);
        assert_eq!(contents[1].as_reference().unwrap(), annot_id, "the annotation stream stays last, as it was");
        assert!(shows(&out, b"Invoice 2026") && !shows(&out, b"2025") && shows(&out, b"my note"));
    }

    #[test]
    fn rotated_text_and_form_xobjects_are_not_offered() {
        let content = b"BT /F1 12 Tf 0 1 -1 0 300 300 Tm (Sideways) Tj ET BT /F1 12 Tf 72 700 Td (Upright) Tj ET";
        let page = list(&pdf(fonts(vec![("F1", helvetica())]), content));
        let texts: Vec<&str> = page.runs.iter().map(|r| r.text.as_str()).collect();
        assert_eq!(texts, ["Upright"]);
    }

    #[test]
    fn a_page_with_an_inline_image_is_not_editable() {
        let content = b"BT /F1 12 Tf 72 700 Td (Hi) Tj ET q 10 0 0 10 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x80 EI Q";
        let page = list(&pdf(fonts(vec![("F1", helvetica())]), content));
        assert!(page.runs.is_empty());
        assert_eq!(page.unsupported.as_deref(), Some("inlineImage"));
    }

    #[test]
    fn a_standard_font_without_widths_is_editable_only_where_nothing_depends_on_its_widths() {
        let bare = dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Times-Roman" };
        let content = b"BT /F1 12 Tf 72 700 Td (Alone) Tj ET BT /F1 12 Tf 72 600 Td (Lead ) Tj 1 0 0 rg (on) Tj ET";
        let page = list(&pdf(fonts(vec![("F1", bare)]), content));
        let texts: Vec<&str> = page.runs.iter().map(|r| r.text.as_str()).collect();
        assert_eq!(texts, ["Alone", "on"]);
        assert_eq!(page.fonts[page.runs[0].font as usize].fallback, "Times-Roman");
    }

    #[test]
    fn differences_encodings_are_decoded_by_glyph_name() {
        let font = dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "XYZABC+CMR10",
            "FirstChar" => 1, "LastChar" => 3, "Widths" => vec![500.into(), 444.into(), 278.into()],
            "Encoding" => dictionary! { "Type" => "Encoding", "Differences" => vec![1.into(), "eacute".into(), "t".into(), "uni00E9".into()] },
        };
        let page = list(&pdf(fonts(vec![("F1", font)]), b"BT /F1 10 Tf 10 10 Td <010203> Tj ET"));
        assert_eq!(page.runs[0].text, "\u{e9}t\u{e9}");
        assert_eq!(page.fonts[0].fallback, "Times-Roman");
    }

    #[test]
    fn a_signed_document_is_recognised() {
        let bytes = pdf_with(fonts(vec![("F1", helvetica())]), &[INVOICE], |doc, _| {
            let sig = doc.add_object(dictionary! { "FT" => "Sig", "T" => Object::string_literal("Signature1"), "V" => dictionary! { "Type" => "Sig" } });
            let cat = doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
            doc.get_object_mut(cat).unwrap().as_dict_mut().unwrap()
                .set("AcroForm", dictionary! { "Fields" => vec![sig.into()], "SigFlags" => 3 });
        });
        assert!(list(&bytes).signed);
        assert!(has_signature(&Document::load_mem(&bytes).unwrap()));
    }

    // ── Content the parser stops early on (review of #66) ────────────────────

    /// Editing the first line keeps everything after it: the second line and the box.
    fn keeps_the_rest(bytes: &[u8]) {
        let page = list(bytes);
        let texts: Vec<&str> = page.runs.iter().map(|r| r.text.as_str()).collect();
        assert_eq!(texts, ["First", "Second"], "{:?}", String::from_utf8_lossy(bytes));
        let doc = edited(bytes, &[edit(&page.runs[0], "Premier")]).unwrap();
        assert!(shows(&doc, b"Premier") && shows(&doc, b"Second"));
        assert!(ops(&doc).iter().any(|o| o.operator == "re"), "the box is still drawn");
    }

    #[test]
    fn comments_in_the_content_do_not_cut_it_short() {
        let f = || fonts(vec![("F1", helvetica())]);
        keeps_the_rest(&pdf(f(), b"BT /F1 12 Tf 72 700 Td (First) Tj ET\n% box\n\n0 0 1 rg 10 10 100 100 re f\nBT /F1 12 Tf 72 680 Td (Second) Tj ET"));
        keeps_the_rest(&pdf(f(), b"BT /F1 12 Tf 72 700 Td (First) Tj ET\n% draw the box\n  0 0 1 rg 10 10 100 100 re f BT /F1 12 Tf 72 680 Td (Second) Tj ET"));
        keeps_the_rest(&pdf(f(), b"BT /F1 12 Tf 72 700 Td (First) Tj ET 10 % c\n10 100 100 re f BT /F1 12 Tf 72 680 Td (Second) Tj ET"));
        // A % in a string is text, not a comment.
        let bytes = pdf(f(), b"BT /F1 12 Tf 72 700 Td (100% done) Tj ET 10 10 100 100 re f BT /F1 12 Tf 72 680 Td (Second) Tj ET");
        let texts: Vec<String> = list(&bytes).runs.into_iter().map(|r| r.text).collect();
        assert_eq!(texts, ["100% done", "Second"]);
    }

    #[test]
    fn padding_at_the_end_of_a_stream_does_not_lose_the_next_ones() {
        let bytes = pdf_with(
            fonts(vec![("F1", helvetica())]),
            &[b"BT /F1 12 Tf 72 700 Td (First) Tj ET\0\0\x0c", b"10 10 100 100 re f BT /F1 12 Tf 72 680 Td (Second) Tj ET"],
            |_, _| {},
        );
        keeps_the_rest(&bytes);
    }

    #[test]
    fn content_that_cannot_be_read_to_its_end_is_not_offered() {
        let bytes = pdf(fonts(vec![("F1", helvetica())]), b"BT /F1 12 Tf 72 700 Td (First) Tj ET } 10 10 100 100 re f BT /F1 12 Tf 72 680 Td (Second) Tj ET");
        let page = list(&bytes);
        assert!(page.runs.is_empty(), "{:?}", page.runs.iter().map(|r| &r.text).collect::<Vec<_>>());
        assert_eq!(page.unsupported.as_deref(), Some("decode"));
        let e = TextEdit { page: 1, run: 4, original: "First".into(), content: "Premier".into() };
        assert!(edited(&bytes, &[e]).unwrap_err().starts_with(STALE));
    }

    #[test]
    fn a_malformed_quote_show_is_not_offered_and_does_not_panic() {
        let bytes = pdf(fonts(vec![("F1", helvetica())]), b"BT /F1 12 Tf 14 TL 72 700 Td (Line) \" 0 -20 Td (Other) Tj ET");
        let page = list(&bytes);
        let texts: Vec<&str> = page.runs.iter().map(|r| r.text.as_str()).collect();
        assert_eq!(texts, ["Other"]);
        let e = TextEdit { page: 1, run: 5, original: "Line".into(), content: "x".into() };
        assert!(edited(&bytes, &[e]).is_err());
    }

    #[test]
    fn absurd_widths_neither_overflow_nor_take_forever() {
        let mut font = helvetica();
        font.set("FirstChar", Object::Integer(u32::MAX as i64));
        font.set("Widths", vec![Object::Integer(500), Object::Integer(500)]);
        let page = list(&pdf(fonts(vec![("F1", font)]), INVOICE));
        assert_eq!(page.runs.len(), 2);

        let doc = Document::with_version("1.7");
        let w: Vec<Object> = (0..5000).flat_map(|_| [Object::Integer(0), Object::Integer(65535), Object::Integer(500)]).collect();
        let mut out = HashMap::new();
        let started = std::time::Instant::now();
        read_cid_widths(&doc, &w, &mut out);
        assert!(started.elapsed() < std::time::Duration::from_secs(2), "{:?}", started.elapsed());
        assert!(out.len() <= 0x10000);
        let mut out = HashMap::new();
        read_cid_widths(&doc, &[Object::Integer(u32::MAX as i64), Object::Integer(u32::MAX as i64), Object::Integer(500)], &mut out);
        read_cid_widths(&doc, &[Object::Integer(u32::MAX as i64), Object::Array(vec![Object::Integer(500), Object::Integer(500)])], &mut out);
    }

    #[test]
    fn a_subset_font_writes_the_codes_the_page_uses() {
        let font = dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "ABCDEF+Sub",
            "Encoding" => dictionary! { "Differences" => vec![1.into(), "a".into(), "a".into(), "b".into()] },
            "FirstChar" => 1, "LastChar" => 3, "Widths" => vec![0.into(), 500.into(), 500.into()],
        };
        let bytes = pdf(fonts(vec![("F1", font)]), b"BT /F1 12 Tf 72 700 Td <0203> Tj ET");
        let page = list(&bytes);
        assert_eq!(page.runs[0].text, "ab");
        let doc = edited(&bytes, &[edit(&page.runs[0], "ba")]).unwrap();
        assert!(shows(&doc, &[3, 2]), "{:?}", shown(&doc));
    }
}
