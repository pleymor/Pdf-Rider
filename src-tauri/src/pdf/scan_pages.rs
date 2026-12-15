//! A cleaned copy of a scanned document: each cleaned page's content becomes
//! its cleaned layers (`crate::cleanup::Layers`: a background JPEG and the ink
//! as a black 1-bit mask over it), placed where the old page was drawn, with
//! the words read again by the OCR as invisible text under them. Annotations,
//! form fields, links, page sizes and rotation are kept; the pages not cleaned
//! are left as they are.

use lopdf::{dictionary, Document, Object, ObjectId, Stream};

use crate::cleanup::Layers;
use crate::pdf::ocr_text::{ocr_font, text_layer_ops, OcrWord, OCR_FONT_KEY};

/// The resource name of the cleaned page's ink mask.
pub const SCAN_IMAGE_KEY: &str = "PdfRiderScan";
/// The resource name of the cleaned page's background.
pub const SCAN_BACKGROUND_KEY: &str = "PdfRiderBg";

pub struct CleanedPage {
    /// 1-based page number.
    pub page: u32,
    pub layers: Layers,
    /// Maps the images' unit square to the page's user space (`cm` operands).
    pub matrix: [f64; 6],
    /// The words read on the cleaned page, in user space.
    pub words: Vec<OcrWord>,
}

fn num(v: f64) -> String {
    if !v.is_finite() {
        return "0".into();
    }
    let s = format!("{v:.4}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" || s.is_empty() { "0".into() } else { s.to_string() }
}

/// Replaces the content of each page of `pages` with its cleaned layers and
/// its words, then drops what no page uses any more (the scans replaced), so
/// the copy is not weighed down by them. Returns the number of pages replaced.
pub fn replace_pages(doc: &mut Document, pages: &[CleanedPage]) -> Result<usize, String> {
    let page_ids = doc.get_pages();
    let mut font_id: Option<ObjectId> = None;
    for p in pages {
        let page_id = *page_ids.get(&p.page).ok_or_else(|| format!("page {} not found in document", p.page))?;
        let [a, b, c, d, e, f] = p.matrix;
        let cm = format!("{} {} {} {} {} {} cm", num(a), num(b), num(c), num(d), num(e), num(f));
        let mut ops = b"q\n".to_vec();
        let mut xobjects = lopdf::Dictionary::new();
        if let Some(bg) = &p.layers.background {
            let mut s = Stream::new(
                dictionary! {
                    "Type" => "XObject", "Subtype" => "Image",
                    "Width" => bg.width as i64, "Height" => bg.height as i64,
                    "ColorSpace" => if bg.color { "DeviceRGB" } else { "DeviceGray" },
                    "BitsPerComponent" => 8,
                    "Filter" => "DCTDecode",
                },
                bg.data.clone(),
            );
            s.allows_compression = false;
            xobjects.set(SCAN_BACKGROUND_KEY, Object::Reference(doc.add_object(s)));
            ops.extend(format!("q {cm} /{SCAN_BACKGROUND_KEY} Do Q\n").into_bytes());
        }
        if let Some(mask) = &p.layers.mask {
            // A stencil mask: its 0 samples (black, as G4 decodes ink) paint the fill colour.
            let (w, h) = (p.layers.width as i64, p.layers.height as i64);
            let mut s = Stream::new(
                dictionary! {
                    "Type" => "XObject", "Subtype" => "Image",
                    "Width" => w, "Height" => h,
                    "ImageMask" => true,
                    "BitsPerComponent" => 1,
                    "Filter" => "CCITTFaxDecode",
                    "DecodeParms" => dictionary! { "K" => -1, "Columns" => w, "Rows" => h },
                },
                mask.clone(),
            );
            s.allows_compression = false;
            xobjects.set(SCAN_IMAGE_KEY, Object::Reference(doc.add_object(s)));
            ops.extend(format!("q 0 g {cm} /{SCAN_IMAGE_KEY} Do Q").into_bytes());
        }
        let mut resources = dictionary! { "XObject" => xobjects };
        if !p.words.is_empty() {
            let font = *font_id.get_or_insert_with(|| doc.add_object(ocr_font()));
            resources.set("Font", dictionary! { OCR_FONT_KEY => Object::Reference(font) });
            ops.extend(text_layer_ops(&p.words)); // closes the first q
        } else {
            ops.extend(b"\nQ\n");
        }
        let mut content = Stream::new(dictionary! {}, ops);
        let _ = content.compress();
        let content_id = doc.add_object(Object::Stream(content));

        let page = doc
            .get_object_mut(page_id)
            .and_then(Object::as_dict_mut)
            .map_err(|e| e.to_string())?;
        page.set("Contents", Object::Reference(content_id));
        page.set("Resources", Object::Dictionary(resources));
        // A transparency group described the old content, not the image.
        page.remove(b"Group");
    }
    doc.prune_objects();
    Ok(pages.len())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cleanup::{clean, encode, CleanMode};
    use lopdf::content::Content;

    /// Page 1: a scan with an old OCR layer, a rotation,
    /// an annotation. Page 2: typed text.
    fn source() -> Document {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let img = Stream::new(
            dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 2, "Height" => 2, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8 },
            vec![0, 255, 255, 0],
        );
        let img_id = doc.add_object(img);
        let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding" });
        let c1 = doc.add_object(Stream::new(dictionary! {}, b"q 595 0 0 842 0 0 cm /Im0 Do Q BT 3 Tr /F1 12 Tf 72 700 Td (OLDTEXT) Tj ET".to_vec()));
        let c2 = doc.add_object(Stream::new(dictionary! {}, b"BT /F1 12 Tf 72 700 Td (Typed page) Tj ET".to_vec()));
        let annot = doc.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Text", "Rect" => vec![10.into(), 10.into(), 30.into(), 30.into()] });
        let res = dictionary! { "XObject" => dictionary! { "Im0" => img_id }, "Font" => dictionary! { "F1" => font } };
        let p1 = doc.add_object(dictionary! { "Type" => "Page", "Parent" => pages_id, "Contents" => c1, "Rotate" => 90, "Annots" => vec![annot.into()],
            "Group" => dictionary! { "S" => "Transparency" }, "Resources" => res.clone() });
        let p2 = doc.add_object(dictionary! { "Type" => "Page", "Parent" => pages_id, "Contents" => c2, "Resources" => res });
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! {
            "Type" => "Pages", "Count" => 2, "Kids" => vec![p1.into(), p2.into()],
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
        }));
        let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", cat);
        doc
    }

    fn reopen(doc: Document) -> Document {
        let path = std::env::temp_dir().join(format!("pdf-rider-scan-pages-{}-{:?}.pdf", std::process::id(), std::thread::current().id()));
        let mut doc = doc;
        doc.save(&path).unwrap();
        let doc = Document::load(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        doc
    }

    fn incremental(doc: Document) -> Document {
        let mut bytes = Vec::new();
        let mut doc = doc;
        doc.save_to(&mut bytes).unwrap();
        Document::load_mem(&bytes).unwrap()
    }

    fn word(text: &str, x: f64, y: f64) -> OcrWord {
        OcrWord { text: text.into(), x0: x, y0: y, x1: x + 60.0, y1: y, x2: x, y2: y + 12.0 }
    }

    /// Black text and a red stamp: a mask and a colour background.
    fn cleaned() -> Layers {
        let (w, h) = (64u32, 90u32);
        let mut rgb = vec![230u8; (w * h * 3) as usize];
        for y in 30..40 { for x in 10..50 { let i = ((y * w + x) * 3) as usize; rgb[i..i + 3].copy_from_slice(&[20, 20, 20]); } }
        for y in 60..80 { for x in 20..44 { let i = ((y * w + x) * 3) as usize; rgb[i..i + 3].copy_from_slice(&[200, 30, 40]); } }
        let c = clean(&rgb, w, h, 30.0, CleanMode::Color).unwrap();
        let l = encode(&c, 1.0).unwrap();
        assert!(l.mask.is_some() && l.background.is_some());
        l
    }

    fn xobject<'a>(doc: &'a Document, page: u32, key: &str) -> Option<&'a Stream> {
        let pages = doc.get_pages();
        let res = doc.get_dictionary(pages[&page]).unwrap().get(b"Resources").unwrap().as_dict().unwrap();
        let id = res.get(b"XObject").unwrap().as_dict().unwrap().get(key.as_bytes()).ok()?.as_reference().unwrap();
        doc.get_object(id).unwrap().as_stream().ok()
    }

    #[test]
    fn the_page_becomes_its_cleaned_image_with_the_words_read_again() {
        assert!(source().extract_text(&[1]).unwrap().contains("OLDTEXT"), "the fixture has an old text layer");
        let mut inc = incremental(source());
        let n = replace_pages(&mut inc, &[CleanedPage {
            page: 1, layers: cleaned(),
            matrix: [0.0, 842.0, -595.0, 0.0, 595.0, 0.0],
            words: vec![word("Facture", 72.0, 700.0), word("2026-0417", 140.0, 700.0)],
        }]).unwrap();
        assert_eq!(n, 1);
        let doc = reopen(inc);
        let pages = doc.get_pages();
        let p1 = doc.get_dictionary(pages[&1]).unwrap();

        let text = doc.extract_text(&[1]).unwrap();
        assert!(text.contains("Facture") && text.contains("2026-0417"), "{text:?}");
        assert!(!text.contains("OLDTEXT"), "the old OCR text is gone: {text:?}");
        assert_eq!(p1.get(b"Rotate").unwrap().as_i64().unwrap(), 90, "rotation kept");
        assert!(p1.get(b"Annots").is_ok(), "annotations kept");
        assert!(p1.get(b"Group").is_err());

        let content = Content::decode(&doc.get_page_content(pages[&1]).unwrap()).unwrap();
        let ops: Vec<&str> = content.operations.iter().map(|o| o.operator.as_str()).collect();
        let cms: Vec<_> = content.operations.iter().filter(|o| o.operator == "cm").collect();
        assert_eq!(cms.len(), 2, "background and mask, at the same place");
        for cm in cms {
            assert_eq!(cm.operands.iter().map(|o| o.as_float().unwrap()).collect::<Vec<_>>(), vec![0.0, 842.0, -595.0, 0.0, 595.0, 0.0]);
        }
        let dos: Vec<String> = content.operations.iter().filter(|o| o.operator == "Do").map(|o| String::from_utf8_lossy(o.operands[0].as_name().unwrap()).into_owned()).collect();
        assert_eq!(dos, vec![SCAN_BACKGROUND_KEY, SCAN_IMAGE_KEY], "the background first, the ink over it");
        let (q, qq) = (ops.iter().filter(|o| **o == "q").count(), ops.iter().filter(|o| **o == "Q").count());
        assert_eq!(q, qq, "balanced q/Q: {ops:?}");
        assert!(ops.iter().position(|o| *o == "Do") < ops.iter().position(|o| *o == "Tj"));

        let bg = xobject(&doc, 1, SCAN_BACKGROUND_KEY).unwrap();
        assert_eq!(bg.dict.get(b"Filter").unwrap().as_name().unwrap(), b"DCTDecode");
        assert_eq!(bg.dict.get(b"ColorSpace").unwrap().as_name().unwrap(), b"DeviceRGB");
        assert_eq!(&bg.content[..2], &[0xFF, 0xD8], "the JPEG is stored as is");
        let mask = xobject(&doc, 1, SCAN_IMAGE_KEY).unwrap();
        assert!(mask.dict.get(b"ImageMask").unwrap().as_bool().unwrap());
        assert_eq!(mask.dict.get(b"Filter").unwrap().as_name().unwrap(), b"CCITTFaxDecode");
        let parms = mask.dict.get(b"DecodeParms").unwrap().as_dict().unwrap();
        assert_eq!(parms.get(b"K").unwrap().as_i64().unwrap(), -1);
        assert_eq!(parms.get(b"Columns").unwrap().as_i64().unwrap(), 64);
    }

    #[test]
    fn other_pages_are_untouched() {
        let mut inc = incremental(source());
        replace_pages(&mut inc, &[CleanedPage { page: 1, layers: cleaned(), matrix: [595.0, 0.0, 0.0, 842.0, 0.0, 0.0], words: vec![] }]).unwrap();
        let doc = reopen(inc);
        assert!(doc.extract_text(&[2]).unwrap().contains("Typed page"));
        assert!(doc.extract_text(&[1]).unwrap().trim().is_empty(), "no words: no text");
    }

    #[test]
    fn a_page_of_text_only_has_no_background() {
        let mut inc = incremental(source());
        let layers = Layers { mask: Some(crate::cleanup::g4(&[true, false, false, true], 2, 2)), width: 2, height: 2, background: None };
        replace_pages(&mut inc, &[CleanedPage { page: 1, layers, matrix: [595.0, 0.0, 0.0, 842.0, 0.0, 0.0], words: vec![] }]).unwrap();
        let doc = reopen(inc);
        assert!(xobject(&doc, 1, SCAN_BACKGROUND_KEY).is_none());
        assert!(xobject(&doc, 1, SCAN_IMAGE_KEY).is_some());
    }

    #[test]
    fn a_missing_page_is_an_error() {
        let mut inc = incremental(source());
        let r = replace_pages(&mut inc, &[CleanedPage { page: 9, layers: Layers { mask: None, width: 1, height: 1, background: None }, matrix: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0], words: vec![] }]);
        assert!(r.is_err());
    }
}
