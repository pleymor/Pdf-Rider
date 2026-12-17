//! What redaction must do, page content by page content. The documents are
//! built here; the text is read back with lopdf's own text extraction (it
//! decodes the fonts independently of this module), the glyph positions with
//! `glyphs`. The browser check (e2e/redact.e2e.mjs) reads the redacted files
//! again with pdf.js.

use super::*;
use crate::pdf::ocr_text;
use lopdf::{dictionary, Dictionary, Object, ObjectId, Stream, StringFormat};

// ── Documents ────────────────────────────────────────────────────────────────

/// One 612 × 792 page drawing `content`, with `resources`.
fn page_doc(content: &str, resources: Dictionary) -> Document {
    pages_doc(&[content], resources)
}

/// Pages drawing `contents`, sharing `resources`.
fn pages_doc(contents: &[&str], resources: Dictionary) -> Document {
    let mut doc = Document::with_version("1.7");
    let pages_id = doc.new_object_id();
    let res_id = doc.add_object(resources);
    let mut kids = Vec::new();
    for c in contents {
        let content = doc.add_object(Stream::new(dictionary! {}, c.as_bytes().to_vec()));
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Contents" => content, "Resources" => res_id,
        });
        kids.push(Object::Reference(page));
    }
    let count = kids.len() as i64;
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => count }));
    let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", cat);
    doc
}

fn helvetica() -> Dictionary {
    dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding" }
}

fn fonts(doc_fonts: Dictionary) -> Dictionary {
    dictionary! { "Font" => doc_fonts }
}

fn mark(page: u32, x: f64, y: f64, w: f64, h: f64) -> Mark {
    Mark { page, x, y, width: w, height: h }
}

fn text(doc: &Document, page: u32) -> String {
    doc.extract_text(&[page]).unwrap_or_default()
}

fn page_id(doc: &Document, page: u32) -> ObjectId {
    doc.get_pages()[&page]
}

fn content(doc: &Document, page: u32) -> String {
    String::from_utf8_lossy(&doc.get_page_content(page_id(doc, page)).unwrap()).into_owned()
}

/// Every stream of the document, decoded, and every string (as text), as one text.
fn everything(doc: &Document) -> String {
    fn strings(o: &Object, s: &mut String) {
        match o {
            Object::String(b, _) => {
                s.push_str(&crate::pdf::writer::pdf_text_to_string(b).unwrap_or_else(|| String::from_utf8_lossy(b).into_owned()));
                s.push(' ');
            }
            Object::Array(a) => a.iter().for_each(|v| strings(v, s)),
            Object::Dictionary(d) => d.iter().for_each(|(_, v)| strings(v, s)),
            Object::Stream(st) => {
                st.dict.iter().for_each(|(_, v)| strings(v, s));
                s.push_str(&String::from_utf8_lossy(&st.decompressed_content().unwrap_or_else(|_| st.content.clone())));
            }
            _ => {}
        }
    }
    let mut s = String::new();
    for o in doc.objects.values() {
        strings(o, &mut s);
        s.push('\n');
    }
    strings(&Object::Dictionary(doc.trailer.clone()), &mut s);
    s
}

/// Saved and read back, as a viewer would see it.
fn reloaded(doc: &mut Document) -> Document {
    let mut bytes = Vec::new();
    doc.prune_objects();
    doc.save_to(&mut bytes).unwrap();
    Document::load_mem(&bytes).unwrap()
}

fn redact(doc: &mut Document, marks: &[Mark]) -> Report {
    redact_document(doc, marks, &[], &[]).unwrap()
}

/// Helvetica widths of the characters used below (thousandths of an em).
fn helv(s: &str) -> f64 {
    s.chars()
        .map(|c| match c {
            'H' | 'C' | 'R' | 'D' => 722.0,
            'e' | 'o' | 'n' | 'd' | 'p' | 'u' => 556.0,
            'l' | 'i' => 222.0,
            ' ' | 't' => 278.0,
            'S' | 'E' => 667.0,
            'T' => 611.0,
            'W' => 944.0,
            'r' => 333.0,
            _ => panic!("width of {c} not listed"),
        })
        .sum()
}

// ── Text ─────────────────────────────────────────────────────────────────────

#[test]
fn text_under_a_mark_is_removed_and_the_rest_of_the_line_stays_in_place() {
    let mut doc = page_doc("BT /F1 12 Tf 72 700 Td (Hello SECRET World) Tj ET", fonts(dictionary! { "F1" => helvetica() }));
    let before = glyphs(&doc, 1).unwrap();
    assert_eq!(before.len(), 18);
    // "SECRET" starts after "Hello " and spans its own width, at 12 pt.
    let x = 72.0 + helv("Hello ") * 0.012;
    let w = helv("SECRET") * 0.012;
    let report = redact(&mut doc, &[mark(1, x - 0.5, 696.0, w + 1.0, 14.0)]);
    let doc = reloaded(&mut doc);

    let t = text(&doc, 1);
    assert!(t.contains("Hello") && t.contains("World"), "the rest of the line stays text: {t:?}");
    assert!(!t.contains("SECRET") && !t.contains("SECR") && !t.contains("CRET"), "the marked word is gone: {t:?}");
    assert_eq!(report.glyphs, 6);
    let after = glyphs(&doc, 1).unwrap();
    let kept: Vec<&Glyph> = before.iter().filter(|g| !(g.rect.x0 >= x - 0.1 && g.rect.x1 <= x + w + 0.1)).collect();
    assert_eq!(after.len(), kept.len());
    for (a, b) in after.iter().zip(kept) {
        assert_eq!(a.code, b.code);
        assert!((a.rect.x0 - b.rect.x0).abs() < 1e-3 && (a.rect.y0 - b.rect.y0).abs() < 1e-3, "{a:?} moved from {b:?}");
    }
    assert!(content(&doc, 1).contains(" re"), "a black box is drawn over the mark");
    assert!(!everything(&doc).contains("SECRET"), "nowhere in the file");
}

#[test]
fn letters_only_touched_by_the_edge_of_a_mark_stay() {
    let mut doc = page_doc("BT /F1 12 Tf 72 700 Td (Hello World) Tj ET", fonts(dictionary! { "F1" => helvetica() }));
    // From the middle of the space to just before "W" ends: the space is
    // half covered, "W" 90 %: both go; "Hello" is not touched.
    let space = 72.0 + helv("Hello") * 0.012;
    redact(&mut doc, &[mark(1, space + 1.0, 690.0, helv(" W") * 0.012 - 2.0, 30.0)]);
    let t = text(&reloaded(&mut doc), 1);
    assert!(t.contains("Hello") && t.contains("orld") && !t.contains('W'), "{t:?}");
    // A mark grazing the top of the line (above the letters' middle) takes nothing.
    let mut doc = page_doc("BT /F1 12 Tf 72 700 Td (Hello World) Tj ET", fonts(dictionary! { "F1" => helvetica() }));
    redact(&mut doc, &[mark(1, 60.0, 708.0, 200.0, 20.0)]);
    assert!(text(&reloaded(&mut doc), 1).contains("Hello World"));
}

#[test]
fn spacing_kerning_scaling_and_transforms_are_followed() {
    // Widths given by the font; TJ kerning, character and word spacing,
    // horizontal scaling, a scaled CTM and a text matrix.
    let widths: Vec<Object> = (32..=126).map(|c: i64| Object::Integer(if c == 32 { 250 } else { 500 })).collect();
    let font = dictionary! {
        "Type" => "Font", "Subtype" => "TrueType", "BaseFont" => "Mono", "FirstChar" => 32, "LastChar" => 126,
        "Widths" => widths, "Encoding" => "WinAnsiEncoding",
    };
    let src = "q 2 0 0 2 10 20 cm BT /F1 10 Tf 1 Tc 3 Tw 80 Tz 1 0 0 1 20 300 Tm [(AB) -500 (CD) -200 ( KEEP)] TJ 0 -14 TD (next line) Tj T* (third) ' ET Q";
    let mut doc = page_doc(src, fonts(dictionary! { "F1" => font }));
    let before = glyphs(&doc, 1).unwrap();
    // "CD": find their boxes and mark exactly them.
    let c = before[2].rect;
    let d = before[3].rect;
    assert!(c.x1 <= d.x0 + 1e-6 && c.width() > 0.0);
    redact(&mut doc, &[mark(1, c.x0, c.y0, d.x1 - c.x0, c.height())]);
    let doc = reloaded(&mut doc);
    let after = glyphs(&doc, 1).unwrap();
    assert_eq!(after.len(), before.len() - 2);
    let t = text(&doc, 1);
    // (lopdf's extraction skips the ' operator: "third" is checked by its position below.)
    assert!(t.contains("AB") && t.contains("KEEP") && t.contains("next line") && !t.contains("CD"), "{t:?}");
    let expect: Vec<&Glyph> = before.iter().enumerate().filter(|(i, _)| *i != 2 && *i != 3).map(|(_, g)| g).collect();
    for (a, b) in after.iter().zip(expect) {
        assert!((a.rect.x0 - b.rect.x0).abs() < 1e-3 && (a.rect.y0 - b.rect.y0).abs() < 1e-3, "{a:?} moved from {b:?}");
    }
}

/// A Type0 font with Identity-H codes and widths per CID.
fn type0(encoding: Object) -> Dictionary {
    let desc = dictionary! {
        "Type" => "Font", "Subtype" => "CIDFontType2", "BaseFont" => "Some-CID",
        "CIDSystemInfo" => dictionary! { "Registry" => Object::string_literal("Adobe"), "Ordering" => Object::string_literal("Identity"), "Supplement" => 0 },
        "DW" => 1000,
        "W" => vec![Object::Integer(1), Object::Array(vec![600.into(), 600.into(), 600.into()]), Object::Integer(10), Object::Integer(20), Object::Integer(300)],
    };
    dictionary! { "Type" => "Font", "Subtype" => "Type0", "BaseFont" => "Some-CID", "Encoding" => encoding, "DescendantFonts" => vec![Object::Dictionary(desc)] }
}

#[test]
fn two_byte_codes_of_composite_fonts_are_measured_per_glyph() {
    // CIDs 1 2 3 (600 wide), 10 (300), 30 (DW 1000), 2.
    let mut doc = page_doc("BT /F2 20 Tf 100 400 Td <00010002000300 0A001E0002> Tj ET", fonts(dictionary! { "F2" => type0(Object::Name(b"Identity-H".to_vec())) }));
    let g = glyphs(&doc, 1).unwrap();
    let w: Vec<f64> = g.iter().map(|g| (g.rect.width() * 1000.0).round() / 1000.0).collect();
    assert_eq!(w, vec![12.0, 12.0, 12.0, 6.0, 20.0, 12.0]);
    // Mark the fourth and fifth glyphs.
    redact(&mut doc, &[mark(1, g[3].rect.x0, g[3].rect.y0, g[4].rect.x1 - g[3].rect.x0, 20.0)]);
    let after = glyphs(&reloaded(&mut doc), 1).unwrap();
    assert_eq!(after.iter().map(|g| g.code).collect::<Vec<_>>(), vec![1, 2, 3, 2]);
    assert!((after[3].rect.x0 - g[5].rect.x0).abs() < 1e-3, "the last glyph stays in place");
}

#[test]
fn invisible_ocr_words_under_a_mark_are_removed() {
    let words = vec![
        ocr_text::OcrWord { text: "Invoice".into(), x0: 50.0, y0: 700.0, x1: 130.0, y1: 700.0, x2: 50.0, y2: 714.0 },
        ocr_text::OcrWord { text: "IBAN".into(), x0: 140.0, y0: 700.0, x1: 180.0, y1: 700.0, x2: 140.0, y2: 714.0 },
        ocr_text::OcrWord { text: "FR7630006000011234567890189".into(), x0: 190.0, y0: 700.0, x1: 460.0, y1: 700.0, x2: 190.0, y2: 714.0 },
    ];
    let layer = String::from_utf8(ocr_text::text_layer_ops(&words)).unwrap();
    let src = format!("q q 612 0 0 792 0 0 cm /Im0 Do Q{layer}");
    let img = Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 1, "Height" => 1, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8 }, vec![255]);
    let mut doc = page_doc("", Dictionary::new());
    let img_id = doc.add_object(img);
    let font_id = doc.add_object(ocr_text::ocr_font());
    let pid = page_id(&doc, 1);
    let content_id = doc.add_object(Stream::new(dictionary! {}, src.into_bytes()));
    let page = doc.get_object_mut(pid).unwrap().as_dict_mut().unwrap();
    page.set("Contents", content_id);
    page.set("Resources", dictionary! { "XObject" => dictionary! { "Im0" => img_id }, "Font" => dictionary! { ocr_text::OCR_FONT_KEY => font_id } });

    // The whole page is a white image: under the mark it is blacked out, not dropped.
    let report = redact(&mut doc, &[mark(1, 185.0, 695.0, 280.0, 24.0)]);
    let doc = reloaded(&mut doc);
    let t = text(&doc, 1);
    assert!(t.contains("Invoice") && t.contains("IBAN"), "{t:?}");
    assert!(!t.contains("FR76") && !t.contains("0189"), "{t:?}");
    assert_eq!(report.images, 1, "the scan under the mark is edited");
}

#[test]
fn text_in_a_hidden_layer_is_removed_too() {
    let src = "/OC /Hidden BDC BT /F1 12 Tf 72 500 Td (HIDDENWORD) Tj ET EMC BT /F1 12 Tf 72 400 Td (Visible) Tj ET";
    let mut doc = page_doc(src, fonts(dictionary! { "F1" => helvetica() }));
    redact(&mut doc, &[mark(1, 60.0, 490.0, 200.0, 25.0)]);
    let doc = reloaded(&mut doc);
    let t = text(&doc, 1);
    assert!(!t.contains("HIDDEN") && t.contains("Visible"), "{t:?}");
}

#[test]
fn the_alternate_text_of_what_a_mark_removed_goes_with_it() {
    let src = "/Span <</ActualText (Jean Dupont) /MCID 0>> BDC BT /F1 12 Tf 72 500 Td (J. D.) Tj ET EMC /Span <</ActualText (Kept)>> BDC BT /F1 12 Tf 72 300 Td (K) Tj ET EMC";
    let mut doc = page_doc(src, fonts(dictionary! { "F1" => helvetica() }));
    redact(&mut doc, &[mark(1, 60.0, 490.0, 100.0, 25.0)]);
    let all = everything(&reloaded(&mut doc));
    assert!(!all.contains("Jean Dupont"), "the ActualText of the removed span is gone");
    assert!(all.contains("(Kept)"), "the other span keeps its own, as it was");
}

// ── Images ───────────────────────────────────────────────────────────────────

/// A white 100 × 100 RGB image drawn over (100, 100)–(300, 300).
fn image_doc(filter: Option<&str>) -> (Document, ObjectId) {
    let mut doc = page_doc("q 200 0 0 200 100 100 cm /Im1 Do Q", Dictionary::new());
    let mut st = Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 100, "Height" => 100, "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8 }, vec![255; 100 * 100 * 3]);
    if filter == Some("FlateDecode") {
        st.compress().unwrap();
    }
    let id = doc.add_object(st);
    let pid = page_id(&doc, 1);
    doc.get_object_mut(pid).unwrap().as_dict_mut().unwrap().set("Resources", dictionary! { "XObject" => dictionary! { "Im1" => id } });
    (doc, id)
}

/// The samples of the image the page draws (the only one).
fn drawn_image(doc: &Document) -> (Dictionary, Vec<u8>) {
    let pid = page_id(doc, 1);
    let res = doc.get_dictionary(pid).unwrap().get(b"Resources").unwrap();
    let res = match res { Object::Reference(r) => doc.get_dictionary(*r).unwrap(), o => o.as_dict().unwrap() };
    let xo = match res.get(b"XObject").unwrap() { Object::Reference(r) => doc.get_dictionary(*r).unwrap(), o => o.as_dict().unwrap() };
    let used: Vec<String> = crate::pdf::redact::lexer::lex(&doc.get_page_content(pid).unwrap()).unwrap()
        .into_iter().filter(|o| o.operator == "Do").map(|o| String::from_utf8_lossy(o.operands[0].as_name().unwrap()).into_owned()).collect();
    assert_eq!(used.len(), 1, "one image drawn: {used:?}");
    let id = xo.get(used[0].as_bytes()).unwrap().as_reference().unwrap();
    let st = doc.get_object(id).unwrap().as_stream().unwrap();
    let data = if st.dict.has(b"Filter") && st.dict.get(b"Filter").unwrap().as_name().ok() != Some(b"DCTDecode") { st.decompressed_content().unwrap() } else { st.content.clone() };
    (st.dict.clone(), data)
}

#[test]
fn an_image_partly_under_a_mark_loses_those_pixels_only() {
    for filter in [None, Some("FlateDecode")] {
        let (mut doc, original) = image_doc(filter);
        // The left half of the image, from its bottom to 3/4 of its height.
        let report = redact(&mut doc, &[mark(1, 90.0, 90.0, 110.0, 160.0)]);
        assert_eq!(report.images, 1);
        let doc = reloaded(&mut doc);
        let (dict, px) = drawn_image(&doc);
        assert_eq!(dict.get(b"Width").unwrap().as_i64().unwrap(), 100);
        let at = |x: usize, y: usize| px[(y * 100 + x) * 3];
        // Image rows go top-down: row 99 is at the bottom of the page.
        assert_eq!(at(10, 90), 0, "under the mark: black");
        assert_eq!(at(49, 30), 0, "up to the mark's top edge (row 25)");
        assert_eq!(at(10, 10), 255, "above the mark: kept");
        assert_eq!(at(80, 90), 255, "right of the mark: kept");
        assert!(!is_image(&doc, original), "the original image is no longer in the file");
    }
}

#[test]
fn an_image_entirely_under_a_mark_is_dropped() {
    let (mut doc, _) = image_doc(None);
    redact(&mut doc, &[mark(1, 50.0, 50.0, 300.0, 300.0)]);
    let doc = reloaded(&mut doc);
    assert!(!content(&doc, 1).contains("Do"), "{}", content(&doc, 1));
}

#[test]
fn a_jpeg_partly_under_a_mark_is_edited() {
    let mut jpeg = Vec::new();
    let img = image::GrayImage::from_pixel(64, 64, image::Luma([255u8]));
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 95).encode_image(&img).unwrap();
    let mut doc = page_doc("q 64 0 0 64 0 0 cm /Im1 Do Q", Dictionary::new());
    let id = doc.add_object(Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 64, "Height" => 64, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8, "Filter" => "DCTDecode" }, jpeg));
    let pid = page_id(&doc, 1);
    doc.get_object_mut(pid).unwrap().as_dict_mut().unwrap().set("Resources", dictionary! { "XObject" => dictionary! { "Im1" => id } });
    redact(&mut doc, &[mark(1, 0.0, 0.0, 32.0, 64.0)]);
    let doc = reloaded(&mut doc);
    let (dict, data) = drawn_image(&doc);
    assert_eq!(dict.get(b"Filter").unwrap().as_name().unwrap(), b"DCTDecode");
    let decoded = image::load_from_memory(&data).unwrap().to_luma8();
    assert!(decoded.get_pixel(5, 30)[0] < 40, "left half black");
    assert!(decoded.get_pixel(60, 30)[0] > 215, "right half white");
}

// ── Vector drawings ──────────────────────────────────────────────────────────

/// Every vertex of every path the page draws, in default user space.
fn path_points(doc: &Document) -> Vec<(f64, f64)> {
    let ops = crate::pdf::redact::lexer::lex(&doc.get_page_content(page_id(doc, 1)).unwrap()).unwrap();
    let nums = |o: &crate::pdf::redact::lexer::Op| o.operands.iter().map(|v| v.as_float().map(|f| f as f64).or_else(|_| v.as_i64().map(|i| i as f64)).unwrap()).collect::<Vec<f64>>();
    let mut pts = Vec::new();
    for o in &ops {
        if !matches!(o.operator.as_str(), "m" | "l" | "c" | "re") {
            continue;
        }
        let v = nums(o);
        match o.operator.as_str() {
            "m" | "l" => pts.push((v[0], v[1])),
            "c" => pts.extend([(v[0], v[1]), (v[2], v[3]), (v[4], v[5])]),
            "re" => pts.extend([(v[0], v[1]), (v[0] + v[2], v[1]), (v[0], v[1] + v[3]), (v[0] + v[2], v[1] + v[3])]),
            _ => {}
        }
    }
    pts
}

#[test]
fn drawings_under_a_mark_are_cut_away_and_the_others_kept_as_they_were() {
    let src = "0 0 1 rg 100 100 200 200 re f\n1 0 0 RG 2 w 50 500 m 550 500 l S\n0 g 400 600 m 410 600 l 410 610 l h f\n0 0 1 rg 150 150 20 20 re f";
    let mut doc = page_doc(src, Dictionary::new());
    let hole = Rect::new(140.0, 140.0, 200.0, 200.0);
    let report = redact(&mut doc, &[mark(1, 140.0, 140.0, 60.0, 60.0), mark(1, 250.0, 480.0, 20.0, 40.0)]);
    assert_eq!(report.paths, 3, "the big square and the line are cut, the small square dropped");
    let doc = reloaded(&mut doc);
    let c = content(&doc, 1);
    assert!(c.contains("400 600 m 410 600 l 410 610 l h f"), "an untouched drawing is copied as it was: {c}");
    // Nothing drawn inside the first mark, but the black box.
    let inside: Vec<(f64, f64)> = path_points(&doc).into_iter().filter(|&(x, y)| hole.grow(-0.01).contains_point(x, y)).collect();
    assert!(inside.is_empty(), "{inside:?}\n{c}");
    // The line is cut around the second mark (with its half-width).
    assert!(path_points(&doc).iter().any(|&(x, y)| (y - 500.0).abs() < 1e-6 && x > 268.0 && x < 272.0), "{c}");
}

// ── Form XObjects, annotations, forms ────────────────────────────────────────

/// The content of the forms a page draws.
fn drawn_forms(doc: &Document, page: u32) -> String {
    let pid = page_id(doc, page);
    let res = doc.get_dictionary(pid).unwrap().get(b"Resources").unwrap();
    let res = match res { Object::Reference(r) => doc.get_dictionary(*r).unwrap(), o => o.as_dict().unwrap() };
    let xo = match res.get(b"XObject").unwrap() { Object::Reference(r) => doc.get_dictionary(*r).unwrap(), o => o.as_dict().unwrap() };
    let mut out = String::new();
    for op in crate::pdf::redact::lexer::lex(&doc.get_page_content(pid).unwrap()).unwrap() {
        if op.operator == "Do" {
            let id = xo.get(op.operands[0].as_name().unwrap()).unwrap().as_reference().unwrap();
            let st = doc.get_object(id).unwrap().as_stream().unwrap();
            let data = if st.dict.has(b"Filter") { st.decompressed_content().unwrap() } else { st.content.clone() };
            out.push_str(&String::from_utf8_lossy(&data));
        }
    }
    out
}

#[test]
fn a_form_shared_by_two_pages_is_redacted_on_the_marked_page_only() {
    let mut doc = pages_doc(&["q 1 0 0 1 0 0 cm /Fm1 Do Q", "/Fm1 Do"], Dictionary::new());
    let font = doc.add_object(helvetica());
    let form = doc.add_object(Stream::new(
        dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 612.into(), 792.into()], "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } } },
        b"BT /F1 12 Tf 72 600 Td (FORMSECRET) Tj ET BT /F1 12 Tf 72 300 Td (FormKept) Tj ET".to_vec(),
    ));
    let res = doc.add_object(dictionary! { "XObject" => dictionary! { "Fm1" => form } });
    for p in [1, 2] {
        let pid = page_id(&doc, p);
        doc.get_object_mut(pid).unwrap().as_dict_mut().unwrap().set("Resources", res);
    }
    redact(&mut doc, &[mark(1, 60.0, 590.0, 200.0, 25.0)]);
    let doc = reloaded(&mut doc);
    // lopdf's text extraction does not read forms: their content, as drawn by each page.
    let (t1, t2) = (drawn_forms(&doc, 1), drawn_forms(&doc, 2));
    assert!(!t1.contains("FORMSECRET") && t1.contains("FormKept"), "page 1: {t1:?}");
    assert!(t2.contains("FORMSECRET"), "page 2 is not marked: {t2:?}");
}

#[test]
fn annotations_and_form_fields_under_a_mark_are_removed() {
    let mut doc = page_doc("", Dictionary::new());
    let pid = page_id(&doc, 1);
    let note = doc.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Text", "Rect" => vec![100.into(), 100.into(), 120.into(), 120.into()], "Contents" => Object::string_literal("note under") });
    let link = doc.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Link", "Rect" => vec![400.into(), 400.into(), 450.into(), 420.into()] });
    let field = doc.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "T" => Object::string_literal("ssn"), "V" => Object::string_literal("123-45-6789"), "Rect" => vec![100.into(), 200.into(), 200.into(), 220.into()], "P" => pid });
    let other = doc.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "T" => Object::string_literal("city"), "V" => Object::string_literal("Lyon"), "Rect" => vec![300.into(), 600.into(), 400.into(), 620.into()], "P" => pid });
    doc.get_object_mut(pid).unwrap().as_dict_mut().unwrap().set("Annots", vec![note.into(), link.into(), field.into(), other.into()]);
    let acro = doc.add_object(dictionary! { "Fields" => vec![field.into(), other.into()] });
    let cat = doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
    doc.get_object_mut(cat).unwrap().as_dict_mut().unwrap().set("AcroForm", acro);

    let report = redact(&mut doc, &[mark(1, 90.0, 90.0, 120.0, 140.0)]);
    assert_eq!(report.annotations, 2);
    let doc = reloaded(&mut doc);
    let all = everything(&doc);
    assert!(!all.contains("123-45-6789") && !all.contains("note under"), "the note and the field's value are gone");
    assert!(all.contains("Lyon"), "the other field stays");
    let annots = doc.get_dictionary(page_id(&doc, 1)).unwrap().get(b"Annots").unwrap().as_array().unwrap().len();
    assert_eq!(annots, 2, "the link and the other field stay");
}

// ── Metadata ─────────────────────────────────────────────────────────────────

#[test]
fn the_marked_text_leaves_the_metadata_outlines_and_alternate_texts() {
    let mut doc = page_doc("BT /F1 12 Tf 72 700 Td (Patient: Jean Dupont) Tj ET", fonts(dictionary! { "F1" => helvetica() }));
    let info = doc.add_object(dictionary! {
        "Title" => Object::string_literal("Report on Jean Dupont"),
        "Author" => Object::string_literal("Dr. House"),
        "Subject" => Object::String(b"\xFE\xFF\x00J\x00E\x00A\x00N\x00 \x00D\x00U\x00P\x00O\x00N\x00T".to_vec(), StringFormat::Hexadecimal),
    });
    doc.trailer.set("Info", info);
    let xmp = doc.add_object(Stream::new(dictionary! { "Type" => "Metadata", "Subtype" => "XML" }, b"<x:xmpmeta><dc:title>Report on Jean Dupont</dc:title></x:xmpmeta>".to_vec()));
    let cat = doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
    let outlines = doc.new_object_id();
    let item = doc.add_object(dictionary! { "Title" => Object::string_literal("Jean Dupont, history"), "Parent" => outlines });
    doc.objects.insert(outlines, Object::Dictionary(dictionary! { "Type" => "Outlines", "First" => item, "Last" => item, "Count" => 1 }));
    let elem = doc.add_object(dictionary! { "Type" => "StructElem", "S" => "Figure", "Alt" => Object::string_literal("Photo of Jean Dupont") });
    let tree = doc.add_object(dictionary! { "Type" => "StructTreeRoot", "K" => elem });
    let c = doc.get_object_mut(cat).unwrap().as_dict_mut().unwrap();
    c.set("Metadata", xmp);
    c.set("Outlines", outlines);
    c.set("StructTreeRoot", tree);

    // "Patient: " is 44 pt wide at 12 pt: the mark starts on the "J".
    redact_document(&mut doc, &[mark(1, 115.0, 695.0, 200.0, 20.0)], &[], &["Jean Dupont".to_string()]).unwrap();
    let doc = reloaded(&mut doc);
    let all = everything(&doc).to_lowercase();
    assert!(!all.contains("jean dupont") && !all.contains("dupont"), "{all}");
    assert!(all.contains("dr. house") || all.contains("house"), "what was not marked stays");
    assert!(!all.contains("xmpmeta"), "the XMP metadata, which repeats the document information, is dropped");
}

// ── Pages that need to become pictures ───────────────────────────────────────

#[test]
fn a_font_that_cannot_be_measured_under_a_mark_asks_for_a_picture() {
    let src = "BT /F2 20 Tf 100 400 Td <30423043> Tj ET";
    let doc = page_doc(src, fonts(dictionary! { "F2" => type0(Object::Name(b"UniJIS-UCS2-H".to_vec())) }));
    assert_eq!(plan(&doc, &[mark(1, 90.0, 390.0, 200.0, 40.0)]), vec![NeedsImage { page: 1, reason: "font".into() }]);
    // Far from it, the text cannot be under the mark whatever its widths.
    assert!(plan(&doc, &[mark(1, 100.0, 100.0, 50.0, 50.0)]).is_empty());
    let mut d = doc.clone();
    let err = redact_document(&mut d, &[mark(1, 90.0, 390.0, 200.0, 40.0)], &[], &[]).unwrap_err();
    assert!(err.contains("REDACT_NEEDS_IMAGE"), "{err}");
}

#[test]
fn an_image_that_cannot_be_edited_under_a_mark_asks_for_a_picture() {
    let mut doc = page_doc("q 200 0 0 200 100 100 cm /Im1 Do Q", Dictionary::new());
    let id = doc.add_object(Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 8, "Height" => 8, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 1, "Filter" => "JBIG2Decode" }, vec![0; 16]));
    let pid = page_id(&doc, 1);
    doc.get_object_mut(pid).unwrap().as_dict_mut().unwrap().set("Resources", dictionary! { "XObject" => dictionary! { "Im1" => id } });
    assert_eq!(plan(&doc, &[mark(1, 150.0, 150.0, 20.0, 20.0)]), vec![NeedsImage { page: 1, reason: "image".into() }]);
    // Entirely under a mark, it is simply dropped.
    assert!(plan(&doc, &[mark(1, 0.0, 0.0, 400.0, 400.0)]).is_empty());
}

#[test]
fn a_page_saved_as_a_picture_keeps_nothing_of_its_content() {
    let mut doc = page_doc("BT /F1 12 Tf 72 700 Td (Everything here) Tj ET", fonts(dictionary! { "F1" => helvetica() }));
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 90).encode_image(&image::RgbImage::from_pixel(8, 10, image::Rgb([200, 200, 200]))).unwrap();
    let raster = RasterPage { page: 1, jpeg, width: 8, height: 10, bbox: [0.0, 0.0, 612.0, 792.0] };
    let report = redact_document(&mut doc, &[mark(1, 60.0, 690.0, 100.0, 30.0)], &[raster], &[]).unwrap();
    assert_eq!(report.rasterized, 1);
    let doc = reloaded(&mut doc);
    assert!(!everything(&doc).contains("Everything"));
    assert!(text(&doc, 1).trim().is_empty());
    let c = content(&doc, 1);
    assert!(c.contains("612 0 0 792 0 0 cm") && c.contains("Do"), "{c}");
}

#[test]
fn unmarked_pages_are_left_exactly_as_they_were() {
    let mut doc = pages_doc(&["BT /F1 12 Tf 72 700 Td (One) Tj ET", "BT /F1 12 Tf 72 700 Td (Two) Tj ET"], fonts(dictionary! { "F1" => helvetica() }));
    let before = doc.get_page_content(page_id(&doc, 2)).unwrap();
    redact(&mut doc, &[mark(1, 60.0, 690.0, 100.0, 30.0)]);
    assert_eq!(doc.get_page_content(page_id(&doc, 2)).unwrap(), before);
}

#[test]
fn marked_words_are_cut_from_strings_as_words_not_inside_others() {
    use super::without_terms;
    let t = |s: &str| vec![s.chars().collect::<Vec<char>>()];
    assert_eq!(without_terms("Letter to Lee, Sleep well", &t("lee")).as_deref(), Some("Letter to , Sleep well"));
    assert_eq!(without_terms("Jean Dupont's file", &t("jean dupont")).as_deref(), Some("'s file"));
    assert_eq!(without_terms("Sleep", &t("lee")), None);
    assert_eq!(without_terms("ref:4521-AB", &t("4521-ab")).as_deref(), Some("ref:"));
}

#[test]
fn a_shading_painted_under_a_mark_is_clipped_out_of_it() {
    // A gradient filling the page from a scaled space (the mark must be mapped into it).
    let shading = dictionary! { "ShadingType" => 2, "ColorSpace" => "DeviceGray", "Coords" => vec![0.into(), 0.into(), 1.into(), 0.into()],
        "Function" => dictionary! { "FunctionType" => 2, "Domain" => vec![0.into(), 1.into()], "N" => 1 } };
    let mut doc = page_doc("q 2 0 0 2 0 0 cm 0 0 306 396 re W n /Sh1 sh Q", dictionary! { "Shading" => dictionary! { "Sh1" => shading } });
    let report = redact(&mut doc, &[mark(1, 100.0, 200.0, 50.0, 40.0)]);
    let c = content(&reloaded(&mut doc), 1);
    let (clip, sh) = (c.find("W* n").expect("a clip around the shading"), c.find("/Sh1 sh").unwrap());
    assert!(clip < sh, "{c}");
    // The hole is the mark in the shading's space (halved): 50,100 to 75,120.
    assert!(c.contains("50 100 m") && c.contains("75 120 l"), "{c}");
    assert_eq!(report.paths, 1);
}

// ── Nothing of what was removed stays reachable ──────────────────────────────

/// A white 100 × 100 RGB image.
fn white_image(doc: &mut Document) -> ObjectId {
    doc.add_object(Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 100, "Height" => 100, "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8 }, vec![255; 100 * 100 * 3]))
}

fn is_image(doc: &Document, id: ObjectId) -> bool {
    matches!(doc.get_object(id), Ok(Object::Stream(s)) if s.dict.get(b"Subtype").ok().and_then(|o| o.as_name().ok()) == Some(b"Image".as_slice()))
}

fn set_resources(doc: &mut Document, page: u32, res: Object) {
    let pid = page_id(doc, page);
    doc.get_object_mut(pid).unwrap().as_dict_mut().unwrap().set("Resources", res);
}

#[test]
fn an_image_replaced_on_its_page_does_not_stay_through_shared_or_inherited_resources() {
    for inherited in [false, true] {
        let mut doc = pages_doc(&["q 200 0 0 200 100 100 cm /Im1 Do Q", "BT ET"], Dictionary::new());
        let original = white_image(&mut doc);
        let res = dictionary! { "XObject" => dictionary! { "Im1" => original } };
        if inherited {
            for p in [1, 2] {
                let pid = page_id(&doc, p);
                doc.get_object_mut(pid).unwrap().as_dict_mut().unwrap().remove(b"Resources");
            }
            let pages = doc.catalog().unwrap().get(b"Pages").unwrap().as_reference().unwrap();
            doc.get_object_mut(pages).unwrap().as_dict_mut().unwrap().set("Resources", res);
        } else {
            let res = doc.add_object(res);
            for p in [1, 2] {
                set_resources(&mut doc, p, res.into());
            }
        }
        redact(&mut doc, &[mark(1, 90.0, 90.0, 110.0, 160.0)]);
        let doc = reloaded(&mut doc);
        assert!(!is_image(&doc, original), "the original stays in the file (inherited: {inherited})");
        let (_, px) = drawn_image(&doc);
        assert_eq!(px[(90 * 100 + 10) * 3], 0, "page 1 draws the edited copy");
    }
}

#[test]
fn an_image_still_drawn_whole_on_an_unmarked_page_stays_there() {
    let mut doc = pages_doc(&["q 200 0 0 200 100 100 cm /Im1 Do Q", "q 200 0 0 200 100 100 cm /Im1 Do Q"], Dictionary::new());
    let original = white_image(&mut doc);
    let res = doc.add_object(dictionary! { "XObject" => dictionary! { "Im1" => original } });
    for p in [1, 2] {
        set_resources(&mut doc, p, res.into());
    }
    redact(&mut doc, &[mark(1, 90.0, 90.0, 110.0, 160.0)]);
    assert!(is_image(&reloaded(&mut doc), original), "page 2 shows it");
}

#[test]
fn a_form_without_resources_keeps_the_page_images_it_draws() {
    let mut doc = page_doc("0 g 400 400 50 50 re f /Fm1 Do", Dictionary::new());
    let im = white_image(&mut doc);
    let form = doc.add_object(Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 100.into(), 100.into()] }, b"q 10 0 0 10 0 0 cm /Im0 Do Q".to_vec()));
    set_resources(&mut doc, 1, dictionary! { "XObject" => dictionary! { "Im0" => im, "Fm1" => form } }.into());
    redact(&mut doc, &[mark(1, 390.0, 390.0, 70.0, 70.0)]);
    let doc = reloaded(&mut doc);
    let res = doc.get_dictionary(page_id(&doc, 1)).unwrap().get(b"Resources").unwrap().as_dict().unwrap().clone();
    let xo = res.get(b"XObject").unwrap().as_dict().unwrap();
    assert!(xo.get(b"Im0").ok().and_then(|o| o.as_reference().ok()).is_some_and(|id| is_image(&doc, id)), "{xo:?}");
}

#[test]
fn an_annotation_removed_from_its_page_is_not_kept_through_the_structure_tree() {
    let mut doc = page_doc("", Dictionary::new());
    let pid = page_id(&doc, 1);
    let ap = doc.add_object(Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 100.into(), 20.into()] }, b"BT (WIDGETSECRET) Tj ET".to_vec()));
    let w = doc.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "Rect" => vec![100.into(), 200.into(), 200.into(), 220.into()], "AP" => dictionary! { "N" => ap }, "P" => pid });
    doc.get_object_mut(pid).unwrap().as_dict_mut().unwrap().set("Annots", vec![w.into()]);
    let elem = doc.add_object(dictionary! { "Type" => "StructElem", "S" => "Form", "K" => dictionary! { "Type" => "OBJR", "Obj" => w, "Pg" => pid } });
    let tree = doc.add_object(dictionary! { "Type" => "StructTreeRoot", "K" => elem });
    let cat = doc.trailer.get(b"Root").unwrap().as_reference().unwrap();
    doc.get_object_mut(cat).unwrap().as_dict_mut().unwrap().set("StructTreeRoot", tree);
    redact(&mut doc, &[mark(1, 90.0, 190.0, 120.0, 40.0)]);
    assert!(!everything(&reloaded(&mut doc)).contains("WIDGETSECRET"));
}

#[test]
fn a_tiling_pattern_painted_under_a_mark_asks_for_a_picture_or_goes_with_its_drawing() {
    let mut doc = page_doc("/Pattern cs /P0 scn 100 100 200 200 re f", Dictionary::new());
    let p = doc.add_object(Stream::new(
        dictionary! { "Type" => "Pattern", "PatternType" => 1, "PaintType" => 1, "TilingType" => 1, "BBox" => vec![0.into(), 0.into(), 200.into(), 200.into()], "XStep" => 200, "YStep" => 200, "Resources" => Dictionary::new() },
        b"BT (PATTERNSECRET) Tj ET".to_vec(),
    ));
    set_resources(&mut doc, 1, dictionary! { "Pattern" => dictionary! { "P0" => p } }.into());
    assert_eq!(plan(&doc, &[mark(1, 150.0, 150.0, 20.0, 20.0)]), vec![NeedsImage { page: 1, reason: "pattern".into() }]);
    redact(&mut doc, &[mark(1, 50.0, 50.0, 300.0, 300.0)]);
    assert!(!everything(&reloaded(&mut doc)).contains("PATTERNSECRET"));
}

// ── Text the engine cannot measure ───────────────────────────────────────────

#[test]
fn vertical_text_in_a_font_that_cannot_be_measured_asks_for_a_picture_down_its_column() {
    let codes = "0001".repeat(40);
    let doc = page_doc(&format!("BT /F2 20 Tf 100 700 Td <{codes}> Tj ET"), fonts(dictionary! { "F2" => type0(Object::Name(b"Identity-V".to_vec())) }));
    assert_eq!(plan(&doc, &[mark(1, 90.0, 400.0, 40.0, 30.0)]), vec![NeedsImage { page: 1, reason: "font".into() }]);
}

#[test]
fn the_check_after_saving_counts_text_it_cannot_measure_near_a_mark() {
    let doc = page_doc("BT /F2 20 Tf 100 400 Td <30423043> Tj ET", fonts(dictionary! { "F2" => type0(Object::Name(b"UniJIS-UCS2-H".to_vec())) }));
    assert!(glyphs_left_under(&doc, &[mark(1, 90.0, 390.0, 200.0, 40.0)]) > 0);
    assert_eq!(glyphs_left_under(&doc, &[mark(1, 100.0, 100.0, 50.0, 50.0)]), 0);
}

// ── Strings that are not text, malformed files ───────────────────────────────

#[test]
fn marked_words_leave_text_strings_but_not_appearance_settings() {
    let mut doc = page_doc("", Dictionary::new());
    let w = doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "T" => Object::string_literal("amount"),
        "V" => Object::string_literal("12"), "DA" => Object::string_literal("/Helv 12 Tf 0 g"),
        "Rect" => vec![300.into(), 600.into(), 400.into(), 620.into()],
    });
    let pid = page_id(&doc, 1);
    doc.get_object_mut(pid).unwrap().as_dict_mut().unwrap().set("Annots", vec![w.into()]);
    redact_document(&mut doc, &[mark(1, 10.0, 10.0, 10.0, 10.0)], &[], &["12".to_string()]).unwrap();
    let d = doc.get_dictionary(w).unwrap();
    assert_eq!(d.get(b"DA").unwrap().as_str().unwrap(), b"/Helv 12 Tf 0 g");
    assert_eq!(d.get(b"V").unwrap().as_str().unwrap(), b"");
}

#[test]
fn malformed_images_under_a_mark_ask_for_a_picture_instead_of_crashing() {
    // An image that is its own soft mask, a palette based on itself, a size that overflows.
    for case in 0..3 {
        let mut doc = page_doc("q 200 0 0 200 100 100 cm /Im1 Do Q", Dictionary::new());
        let id = doc.new_object_id();
        let mut dict = dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 2, "Height" => 2, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8 };
        match case {
            0 => dict.set("SMask", id),
            1 => {
                let cs = doc.new_object_id();
                doc.objects.insert(cs, Object::Array(vec![Object::Name(b"Indexed".to_vec()), cs.into(), 1.into(), Object::String(vec![0, 0], StringFormat::Hexadecimal)]));
                dict.set("ColorSpace", cs);
            }
            _ => {
                dict.set("Width", 1i64 << 32);
                dict.set("Height", 1i64 << 32);
            }
        }
        doc.objects.insert(id, Object::Stream(Stream::new(dict, vec![255; 4])));
        set_resources(&mut doc, 1, dictionary! { "XObject" => dictionary! { "Im1" => id } }.into());
        let p = plan(&doc, &[mark(1, 150.0, 150.0, 20.0, 20.0)]);
        assert!(p.iter().all(|n| n.reason == "image"), "case {case}: {p:?}");
    }
}

#[test]
fn text_a_form_clips_away_from_a_mark_is_not_counted_under_it() {
    // A form whose box ends at x = 200 shows text it cannot measure from x = 100.
    let mut doc = page_doc("/Fm1 Do", Dictionary::new());
    let f = type0(Object::Name(b"UniJIS-UCS2-H".to_vec()));
    let form = doc.add_object(Stream::new(
        dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 380.into(), 200.into(), 440.into()], "Resources" => fonts(dictionary! { "F2" => f }) },
        b"BT /F2 20 Tf 100 400 Td <30423043> Tj ET".to_vec(),
    ));
    set_resources(&mut doc, 1, dictionary! { "XObject" => dictionary! { "Fm1" => form } }.into());
    let beside = mark(1, 260.0, 390.0, 100.0, 40.0);
    assert!(plan(&doc, &[beside.clone()]).is_empty());
    assert_eq!(glyphs_left_under(&doc, &[beside]), 0);
    assert!(glyphs_left_under(&doc, &[mark(1, 90.0, 390.0, 60.0, 40.0)]) > 0);
}
