//! The invisible text layer of a scanned page: the words the OCR read, written
//! under the page image so they can be selected, copied and searched (a
//! "searchable PDF"), without changing how the page looks or prints.
//!
//! Each word is drawn in text render mode 3 (neither filled nor stroked) with
//! Helvetica in WinAnsiEncoding, every glyph 500/1000 em wide, and a text
//! matrix that stretches the word over the box the OCR found. The page's
//! content is wrapped in `q` … `Q` first, so whatever state it leaves does not
//! move the words, and the words are wrapped in their own `q` … `Q`, so the
//! invisible render mode does not leak into what is drawn after (the burned
//! annotations of a later save).
//!
//! WinAnsiEncoding covers French, English and the other Western European
//! languages. A character outside it is written as `?`.

use std::collections::HashSet;

use lopdf::{dictionary, Dictionary, IncrementalDocument, Object, ObjectId, Stream};
use serde::Deserialize;

/// The resource name of the OCR font on the pages.
pub const OCR_FONT_KEY: &str = "PdfRiderOcr";
/// Advance of every glyph, in thousandths of an em.
const GLYPH_WIDTH: f64 = 500.0;
/// Where the baseline sits in the word's box, from its bottom, as a fraction of
/// its height (room for descenders).
const BASELINE: f64 = 0.2;

/// One word and its box in PDF user space: `p0` is the bottom-left corner,
/// `p1` the bottom-right one, `p2` the top-left one (the box may be rotated,
/// on a page with `/Rotate`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrWord {
    pub text: String,
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
    pub x2: f64,
    pub y2: f64,
}

/// The words read on one page (1-based number).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrPageText {
    pub page: u32,
    pub words: Vec<OcrWord>,
}

/// The WinAnsiEncoding code of `c`, if it has one.
pub fn win_ansi(c: char) -> Option<u8> {
    let u = c as u32;
    match u {
        0x20..=0x7E => Some(u as u8),
        0xA0..=0xFF => Some(u as u8),
        _ => Some(match c {
            '€' => 0x80,
            '‚' => 0x82,
            'ƒ' => 0x83,
            '„' => 0x84,
            '…' => 0x85,
            '†' => 0x86,
            '‡' => 0x87,
            'ˆ' => 0x88,
            '‰' => 0x89,
            'Š' => 0x8A,
            '‹' => 0x8B,
            'Œ' => 0x8C,
            'Ž' => 0x8E,
            '‘' => 0x91,
            '’' => 0x92,
            '“' => 0x93,
            '”' => 0x94,
            '•' => 0x95,
            '–' => 0x96,
            '—' => 0x97,
            '˜' => 0x98,
            '™' => 0x99,
            'š' => 0x9A,
            '›' => 0x9B,
            'œ' => 0x9C,
            'ž' => 0x9E,
            'Ÿ' => 0x9F,
            _ => return None,
        }),
    }
}

/// `text` in WinAnsiEncoding, `?` for what it cannot hold. Control characters
/// are dropped.
pub fn encode_win_ansi(text: &str) -> Vec<u8> {
    text.chars()
        .filter(|c| !c.is_control())
        .map(|c| win_ansi(c).unwrap_or(b'?'))
        .collect()
}

/// A number for a content stream: at most 4 decimals, no trailing zeros.
fn num(v: f64) -> String {
    if !v.is_finite() {
        return "0".into();
    }
    let s = format!("{v:.4}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" || s.is_empty() { "0".into() } else { s.to_string() }
}

/// The content stream that draws `words` invisibly. Words whose text or box
/// is empty are skipped. Starts by closing the `q` put before the page content.
pub fn text_layer_ops(words: &[OcrWord]) -> Vec<u8> {
    // A leading newline: the streams of a page are read as one, and the
    // page's last one may end without whitespace.
    let mut ops = String::from("\nQ\nq\nBT\n3 Tr\n");
    ops.push_str(&format!("/{OCR_FONT_KEY} 1 Tf\n"));
    for w in words {
        let bytes = encode_win_ansi(&w.text);
        if bytes.is_empty() {
            continue;
        }
        let (ux, uy) = (w.x1 - w.x0, w.y1 - w.y0);
        let (vx, vy) = (w.x2 - w.x0, w.y2 - w.y0);
        if ux.hypot(uy) < 1e-3 || vx.hypot(vy) < 1e-3 {
            continue;
        }
        // Text space: x along the word, 1 unit = the word's width / its
        // advance; y across it, 1 unit = the box's height.
        let advance = bytes.len() as f64 * GLYPH_WIDTH / 1000.0;
        let (a, b) = (ux / advance, uy / advance);
        let (ox, oy) = (w.x0 + vx * BASELINE, w.y0 + vy * BASELINE);
        let hex: String = bytes.iter().map(|b| format!("{b:02X}")).collect();
        ops.push_str(&format!(
            "{} {} {} {} {} {} Tm <{hex}> Tj\n",
            num(a), num(b), num(vx), num(vy), num(ox), num(oy)
        ));
    }
    ops.push_str("ET\nQ\n");
    ops.into_bytes()
}

/// The font the words are written in (a standard font: nothing embedded).
pub fn ocr_font() -> Dictionary {
    dictionary! {
        "Type" => "Font",
        "Subtype" => "Type1",
        "BaseFont" => "Helvetica",
        "Encoding" => "WinAnsiEncoding",
        "FirstChar" => 32,
        "LastChar" => 255,
        "Widths" => Object::Array(vec![Object::Integer(GLYPH_WIDTH as i64); 224]),
    }
}

/// The page's `/Resources`, resolved: its own, else the nearest ancestor's
/// (inherited), else an empty dictionary.
fn effective_resources(inc: &IncrementalDocument, page_id: ObjectId) -> Dictionary {
    let doc = inc.get_prev_documents();
    let resolve = |o: &Object| -> Option<Dictionary> {
        match o {
            Object::Dictionary(d) => Some(d.clone()),
            Object::Reference(id) => doc.get_object(*id).ok()?.as_dict().ok().cloned(),
            _ => None,
        }
    };
    let mut cursor = Some(page_id);
    let mut seen = HashSet::new();
    while let Some(id) = cursor {
        if !seen.insert(id) {
            break;
        }
        let Ok(dict) = doc.get_object(id).and_then(Object::as_dict) else { break };
        if let Ok(res) = dict.get(b"Resources") {
            if let Some(d) = resolve(res) {
                return d;
            }
        }
        cursor = dict.get(b"Parent").and_then(Object::as_reference).ok();
    }
    Dictionary::new()
}

/// Adds the invisible words of each page to the document, as an incremental
/// update (the original bytes are kept as they are). Pages without words are
/// left alone. Returns the number of pages that got a text layer.
pub fn add_text_layers(inc: &mut IncrementalDocument, pages: &[OcrPageText]) -> Result<usize, String> {
    let page_ids = inc.get_prev_documents().get_pages();
    let mut font_id: Option<ObjectId> = None;
    let mut written = 0;
    for p in pages {
        if p.words.iter().all(|w| encode_win_ansi(&w.text).is_empty()) {
            continue;
        }
        let page_id = *page_ids
            .get(&p.page)
            .ok_or_else(|| format!("page {} not found in document", p.page))?;
        let font = *font_id.get_or_insert_with(|| inc.new_document.add_object(ocr_font()));

        // The page's resources, inline on the page, with the font added. The
        // font dictionary is copied: it may be shared with other pages.
        let mut resources = effective_resources(inc, page_id);
        let mut fonts = match resources.get(b"Font") {
            Ok(Object::Dictionary(d)) => d.clone(),
            Ok(Object::Reference(id)) => inc
                .get_prev_documents()
                .get_object(*id)
                .and_then(Object::as_dict)
                .cloned()
                .unwrap_or_default(),
            _ => Dictionary::new(),
        };
        fonts.set(OCR_FONT_KEY, Object::Reference(font));
        resources.set("Font", Object::Dictionary(fonts));

        let save_id = inc
            .new_document
            .add_object(Object::Stream(Stream::new(dictionary! {}, b"q\n".to_vec())));
        let mut layer = Stream::new(dictionary! {}, text_layer_ops(&p.words));
        let _ = layer.compress();
        let layer_id = inc.new_document.add_object(Object::Stream(layer));

        inc.opt_clone_object_to_new_document(page_id).map_err(|e| e.to_string())?;
        let page = inc
            .new_document
            .get_object_mut(page_id)
            .and_then(Object::as_dict_mut)
            .map_err(|e| e.to_string())?;
        let mut contents = vec![Object::Reference(save_id)];
        match page.get(b"Contents") {
            Ok(Object::Reference(id)) => contents.push(Object::Reference(*id)),
            Ok(Object::Array(arr)) => contents.extend(arr.iter().cloned()),
            _ => {}
        }
        contents.push(Object::Reference(layer_id));
        page.set("Contents", Object::Array(contents));
        page.set("Resources", Object::Dictionary(resources));
        written += 1;
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::content::Content;
    use lopdf::Document;

    fn word(text: &str, x: f64, y: f64, w: f64, h: f64) -> OcrWord {
        OcrWord { text: text.into(), x0: x, y0: y, x1: x + w, y1: y, x2: x, y2: y + h }
    }

    /// A page holding only an image (a scan), its resources given by `res`.
    fn scanned_pdf(resources_on_parent: bool) -> Document {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let img = Stream::new(
            dictionary! {
                "Type" => "XObject", "Subtype" => "Image", "Width" => 2, "Height" => 2,
                "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8,
            },
            vec![255, 0, 0, 255],
        );
        let img_id = doc.add_object(img);
        let res = dictionary! { "XObject" => dictionary! { "Im0" => img_id } };
        let content = doc.add_object(Stream::new(dictionary! {}, b"q 595 0 0 842 0 0 cm /Im0 Do Q".to_vec()));
        let mut page = dictionary! {
            "Type" => "Page", "Parent" => pages_id, "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Contents" => content,
        };
        let mut pages = dictionary! { "Type" => "Pages", "Count" => 1 };
        if resources_on_parent { pages.set("Resources", res); } else { page.set("Resources", res); }
        let page_id = doc.add_object(page);
        pages.set("Kids", vec![page_id.into()]);
        doc.objects.insert(pages_id, Object::Dictionary(pages));
        let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", cat);
        doc
    }

    fn with_text_layer(doc: &mut Document, pages: &[OcrPageText]) -> Document {
        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();
        let mut inc = IncrementalDocument::create_from(bytes.clone(), Document::load_mem(&bytes).unwrap());
        add_text_layers(&mut inc, pages).unwrap();
        let mut out = Vec::new();
        inc.save_to(&mut out).unwrap();
        assert!(out.starts_with(&bytes), "the original bytes are kept (incremental update)");
        Document::load_mem(&out).unwrap()
    }

    #[test]
    fn french_text_is_encoded_in_win_ansi() {
        assert_eq!(encode_win_ansi("Été œuvre 40 €"), vec![0xC9, b't', 0xE9, b' ', 0x9C, b'u', b'v', b'r', b'e', b' ', b'4', b'0', b' ', 0x80]);
        assert_eq!(encode_win_ansi("Garçon — « ok »"), vec![b'G', b'a', b'r', 0xE7, b'o', b'n', b' ', 0x97, b' ', 0xAB, b' ', b'o', b'k', b' ', 0xBB]);
        assert_eq!(encode_win_ansi("Łódź\t"), b"?\xF3d?".to_vec());
    }

    #[test]
    fn numbers_are_short_and_finite() {
        assert_eq!(num(1.0), "1");
        assert_eq!(num(0.12345), "0.1235");
        assert_eq!(num(-0.00001), "0");
        assert_eq!(num(f64::NAN), "0");
    }

    #[test]
    fn a_word_is_stretched_over_its_box_and_invisible() {
        let ops = String::from_utf8(text_layer_ops(&[word("Total", 100.0, 200.0, 50.0, 10.0)])).unwrap();
        // 5 glyphs of 0.5 em = 2.5 units over 50 pt; baseline 2 pt up the 10 pt box.
        assert!(ops.contains("3 Tr"));
        assert!(ops.contains("20 0 0 10 100 202 Tm <546F74616C> Tj"), "{ops}");
        assert!(ops.starts_with("\nQ\nq\n") && ops.ends_with("ET\nQ\n"));
    }

    #[test]
    fn the_words_can_be_read_back_from_the_saved_page() {
        for inherited in [false, true] {
            let mut doc = scanned_pdf(inherited);
            let out = with_text_layer(&mut doc, &[OcrPageText {
                page: 1,
                words: vec![word("Facture ", 50.0, 700.0, 80.0, 14.0), word("n°", 130.0, 700.0, 20.0, 14.0), word("2026-0417", 152.0, 700.0, 90.0, 14.0)],
            }]);
            let text = out.extract_text(&[1]).unwrap();
            assert!(text.contains("Facture") && text.contains("2026-0417"), "{text:?}");

            let page_id = out.get_pages()[&1];
            let page = out.get_dictionary(page_id).unwrap();
            let res = page.get(b"Resources").unwrap().as_dict().unwrap();
            assert!(res.get(b"XObject").unwrap().as_dict().unwrap().has(b"Im0"), "the image stays reachable");
            assert!(res.get(b"Font").unwrap().as_dict().unwrap().has(OCR_FONT_KEY.as_bytes()));

            // q, the scan, then the words: graphics state balanced.
            let content = Content::decode(&out.get_page_content(page_id).unwrap()).unwrap();
            let ops: Vec<&str> = content.operations.iter().map(|o| o.operator.as_str()).collect();
            let depth = ops.iter().fold(0i32, |d, o| match *o { "q" => d + 1, "Q" => d - 1, _ => d });
            assert_eq!(depth, 0, "{ops:?}");
            assert_eq!(ops.first(), Some(&"q"));
            assert!(ops.iter().position(|o| *o == "Do") < ops.iter().position(|o| *o == "Tj"));
        }
    }

    #[test]
    fn pages_without_words_are_left_alone() {
        let mut doc = scanned_pdf(false);
        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();
        let mut inc = IncrementalDocument::create_from(bytes.clone(), Document::load_mem(&bytes).unwrap());
        let n = add_text_layers(&mut inc, &[OcrPageText { page: 1, words: vec![word("\u{7}", 0.0, 0.0, 10.0, 10.0)] }]).unwrap();
        assert_eq!(n, 0);
        assert!(add_text_layers(&mut inc, &[OcrPageText { page: 9, words: vec![word("x", 0.0, 0.0, 1.0, 1.0)] }]).is_err());
    }
}
