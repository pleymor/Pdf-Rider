//! Text markup: highlight, underline and strike through.
//!
//! Unlike PDF Rider's other annotations, which are drawn into the page
//! content (see `writer`), a text markup is saved as a standard PDF
//! annotation: /Highlight, /Underline or /StrikeOut, with the /QuadPoints of
//! the marked text and an appearance stream, so that Acrobat, Edge,
//! SumatraPDF and other readers show it (and list it as a comment). Its
//! editable copy stays in `CCAnnot` with the others; the ids of the
//! annotation objects are kept there too (`AnnotationMeta::annot_ids`) so
//! that a new save replaces them, the display copy hides them (the overlay
//! draws them) and flattening draws them from the current list. Annotations
//! made by other readers are never touched.

use std::collections::HashSet;

use lopdf::{dictionary, Document, Object, ObjectId, Stream};

use super::models::{MarkupAnnotation, MarkupStyle};

/// Where the underline runs, as a share of the quad's height from its top
/// edge (same value in src/text-markup.ts).
pub const UNDERLINE_AT: f64 = 0.95;
/// Where the strike-through line runs, likewise.
pub const STRIKE_AT: f64 = 0.6;
/// Width of the underline and strike-through line, as a share of the quad's height.
pub const LINE_SHARE: f64 = 0.06;
/// Thinnest line, in points.
pub const MIN_LINE: f64 = 0.5;

/// Graphics state resource name of the multiply blend of highlights.
pub const MULTIPLY_GS: &str = "PRMultiply";

fn subtype(style: MarkupStyle) -> &'static str {
    match style {
        MarkupStyle::Highlight => "Highlight",
        MarkupStyle::Underline => "Underline",
        MarkupStyle::Strikeout => "StrikeOut",
    }
}

/// Point at `t` (share of the height from the top edge) on the left and the
/// right side of a quad, and the line width there.
fn line_at(q: &[f64; 8], t: f64) -> ([f64; 2], [f64; 2], f64) {
    let [ulx, uly, urx, ury, llx, lly, lrx, lry] = *q;
    let p = [ulx + t * (llx - ulx), uly + t * (lly - uly)];
    let r = [urx + t * (lrx - urx), ury + t * (lry - ury)];
    let h = ((llx - ulx).powi(2) + (lly - uly).powi(2)).sqrt();
    (p, r, (h * LINE_SHARE).max(MIN_LINE))
}

/// The drawing of `ann` in PDF user space. A highlight needs the multiply
/// graphics state `MULTIPLY_GS` in the resources: it tints the paper and
/// leaves the text as dark as it was, like a highlighter pen.
pub fn markup_ops(ann: &MarkupAnnotation) -> String {
    let c = &ann.color;
    let mut ops = String::from("q\n");
    match ann.style {
        MarkupStyle::Highlight => {
            ops.push_str(&format!("/{MULTIPLY_GS} gs\n{:.4} {:.4} {:.4} rg\n", c.r_f(), c.g_f(), c.b_f()));
            for q in &ann.quads {
                ops.push_str(&format!(
                    "{:.4} {:.4} m {:.4} {:.4} l {:.4} {:.4} l {:.4} {:.4} l h\n",
                    q[0], q[1], q[2], q[3], q[6], q[7], q[4], q[5],
                ));
            }
            if !ann.quads.is_empty() {
                ops.push_str("f\n");
            }
        }
        MarkupStyle::Underline | MarkupStyle::Strikeout => {
            let t = if ann.style == MarkupStyle::Underline { UNDERLINE_AT } else { STRIKE_AT };
            ops.push_str(&format!("{:.4} {:.4} {:.4} RG\n0 J\n", c.r_f(), c.g_f(), c.b_f()));
            for q in &ann.quads {
                let (p, r, w) = line_at(q, t);
                ops.push_str(&format!("{w:.4} w\n{:.4} {:.4} m {:.4} {:.4} l S\n", p[0], p[1], r[0], r[1]));
            }
        }
    }
    ops.push_str("Q\n");
    ops
}

/// The annotation's /Rect: every quad, and the width of a line, inside.
pub fn rect(ann: &MarkupAnnotation) -> [f64; 4] {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for q in &ann.quads {
        for i in (0..8).step_by(2) {
            x0 = x0.min(q[i]);
            x1 = x1.max(q[i]);
            y0 = y0.min(q[i + 1]);
            y1 = y1.max(q[i + 1]);
        }
    }
    if x0 > x1 {
        return [ann.x, ann.y, ann.x + ann.width, ann.y + ann.height];
    }
    let pad = 1.0;
    [x0 - pad, y0 - pad, x1 + pad, y1 + pad]
}

fn multiply_resources() -> lopdf::Dictionary {
    dictionary! {
        "ExtGState" => dictionary! {
            MULTIPLY_GS => dictionary! { "Type" => "ExtGState", "BM" => "Multiply" },
        },
    }
}

fn num(v: f64) -> Object {
    Object::Real(v as f32)
}

/// Adds `ann` to the page as a text markup annotation, with its appearance
/// stream, at the end of the page's /Annots. The page (in `doc`) must hold
/// its /Annots array inline, or none. Returns the annotation's id.
pub fn add_markup_annotation(doc: &mut Document, page_id: ObjectId, ann: &MarkupAnnotation) -> Result<ObjectId, String> {
    let r = rect(ann);
    let rect_obj = Object::Array(r.iter().map(|&v| num(v)).collect());
    let mut ap = Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Form",
            "BBox" => rect_obj.clone(),
            "Resources" => multiply_resources(),
        },
        markup_ops(ann).into_bytes(),
    );
    let _ = ap.compress();
    let ap_id = doc.add_object(Object::Stream(ap));

    let quads: Vec<Object> = ann.quads.iter().flat_map(|q| q.iter().map(|&v| num(v))).collect();
    let c = &ann.color;
    let annot = dictionary! {
        "Type" => "Annot",
        "Subtype" => subtype(ann.style),
        "Rect" => rect_obj,
        "QuadPoints" => Object::Array(quads),
        "C" => Object::Array(vec![num(c.r_f()), num(c.g_f()), num(c.b_f())]),
        // Print
        "F" => 4,
        "P" => Object::Reference(page_id),
        "AP" => dictionary! { "N" => Object::Reference(ap_id) },
    };
    let annot_id = doc.add_object(Object::Dictionary(annot));
    append_annot(doc, page_id, annot_id)?;
    Ok(annot_id)
}

/// Puts the annotation `annot_id` at the end of the page's /Annots (inline
/// in `doc`, or none).
pub fn append_annot(doc: &mut Document, page_id: ObjectId, annot_id: ObjectId) -> Result<(), String> {
    let page = doc
        .get_object_mut(page_id)
        .and_then(Object::as_dict_mut)
        .map_err(|e| e.to_string())?;
    let mut annots = match page.get(b"Annots") {
        Ok(Object::Array(a)) => a.clone(),
        Ok(Object::Reference(_)) => return Err("page /Annots is not inline".into()),
        _ => Vec::new(),
    };
    annots.push(Object::Reference(annot_id));
    page.set("Annots", Object::Array(annots));
    Ok(())
}

/// Takes the annotations `ids` off the page's /Annots (inline in `doc`, or
/// none); the others stay, in their order. Returns whether any was there.
pub fn remove_annotations(doc: &mut Document, page_id: ObjectId, ids: &HashSet<ObjectId>) -> Result<bool, String> {
    let page = doc
        .get_object_mut(page_id)
        .and_then(Object::as_dict_mut)
        .map_err(|e| e.to_string())?;
    let annots = match page.get(b"Annots") {
        Ok(Object::Array(a)) => a.clone(),
        Ok(Object::Reference(_)) => return Err("page /Annots is not inline".into()),
        _ => return Ok(false),
    };
    let keep: Vec<Object> = annots
        .iter()
        .filter(|o| !matches!(o, Object::Reference(r) if ids.contains(r)))
        .cloned()
        .collect();
    if keep.len() == annots.len() {
        return Ok(false);
    }
    if keep.is_empty() {
        page.remove(b"Annots");
    } else {
        page.set("Annots", Object::Array(keep));
    }
    Ok(true)
}

/// Whether a page's /Annots (inline or not) holds any of `ids`.
pub fn page_holds_any(doc: &Document, page_id: ObjectId, ids: &HashSet<ObjectId>) -> bool {
    let Ok(page) = doc.get_object(page_id).and_then(Object::as_dict) else { return false };
    let annots = match page.get(b"Annots") {
        Ok(Object::Array(a)) => a,
        Ok(Object::Reference(r)) => match doc.get_object(*r).and_then(Object::as_array) {
            Ok(a) => a,
            Err(_) => return false,
        },
        _ => return false,
    };
    annots.iter().any(|o| matches!(o, Object::Reference(r) if ids.contains(r)))
}

/// Draws `anns` into the page content (flattening): the page must hold its
/// /Resources inline.
pub fn burn_markup(doc: &mut Document, page_id: ObjectId, anns: &[&MarkupAnnotation]) -> Result<(), String> {
    if anns.is_empty() {
        return Ok(());
    }
    let mut ops = String::new();
    for a in anns {
        ops.push_str(&markup_ops(a));
    }
    if anns.iter().any(|a| a.style == MarkupStyle::Highlight) {
        let gs_id = doc.add_object(dictionary! { "Type" => "ExtGState", "BM" => "Multiply" });
        let page = doc
            .get_object_mut(page_id)
            .and_then(Object::as_dict_mut)
            .map_err(|e| e.to_string())?;
        if !page.has(b"Resources") {
            page.set("Resources", lopdf::Dictionary::new());
        }
        let Ok(Object::Dictionary(res)) = page.get_mut(b"Resources") else {
            return Err("Resources is not an inline dict".into());
        };
        if !matches!(res.get(b"ExtGState"), Ok(Object::Dictionary(_))) {
            res.set("ExtGState", lopdf::Dictionary::new());
        }
        if let Ok(Object::Dictionary(gs)) = res.get_mut(b"ExtGState") {
            gs.set(MULTIPLY_GS, Object::Reference(gs_id));
        }
    }
    super::writer::append_content_stream(doc, page_id, ops.into_bytes())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::models::RgbColor;

    fn yellow() -> RgbColor { RgbColor { r: 255, g: 204, b: 0 } }

    /// Two lines of text: 100–300 × 700–714 and 100–200 × 680–694.
    pub(crate) fn two_lines(style: MarkupStyle) -> MarkupAnnotation {
        MarkupAnnotation {
            page: 1, x: 100.0, y: 680.0, width: 200.0, height: 34.0,
            color: yellow(), style,
            quads: vec![
                [100.0, 714.0, 300.0, 714.0, 100.0, 700.0, 300.0, 700.0],
                [100.0, 694.0, 200.0, 694.0, 100.0, 680.0, 200.0, 680.0],
            ],
        }
    }

    fn one_page() -> (Document, ObjectId) {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
        });
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! {
            "Type" => "Pages", "Kids" => vec![page_id.into()], "Count" => 1,
        }));
        let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", cat);
        (doc, page_id)
    }

    fn reals(o: &Object) -> Vec<f64> {
        o.as_array().unwrap().iter().map(|v| v.as_float().map(f64::from).or_else(|_| v.as_i64().map(|i| i as f64)).unwrap()).collect()
    }

    #[test]
    fn a_highlight_is_a_standard_annotation_with_its_quad_points_and_appearance() {
        let (mut doc, page_id) = one_page();
        let ann = two_lines(MarkupStyle::Highlight);
        let id = add_markup_annotation(&mut doc, page_id, &ann).unwrap();

        let page = doc.get_dictionary(page_id).unwrap();
        let annots = page.get(b"Annots").unwrap().as_array().unwrap();
        assert_eq!(annots, &vec![Object::Reference(id)]);

        let d = doc.get_dictionary(id).unwrap();
        assert_eq!(d.get(b"Subtype").unwrap().as_name().unwrap(), b"Highlight");
        let quads = reals(d.get(b"QuadPoints").unwrap());
        assert_eq!(quads, vec![100.0, 714.0, 300.0, 714.0, 100.0, 700.0, 300.0, 700.0,
                               100.0, 694.0, 200.0, 694.0, 100.0, 680.0, 200.0, 680.0]);
        let c = reals(d.get(b"C").unwrap());
        assert!((c[0] - 1.0).abs() < 1e-3 && (c[1] - 0.8).abs() < 1e-3 && c[2].abs() < 1e-3, "{c:?}");
        let r = reals(d.get(b"Rect").unwrap());
        assert!(r[0] <= 100.0 && r[1] <= 680.0 && r[2] >= 300.0 && r[3] >= 714.0, "Rect holds the quads: {r:?}");

        let ap = d.get(b"AP").unwrap().as_dict().unwrap().get(b"N").unwrap().as_reference().unwrap();
        let Object::Stream(s) = doc.get_object(ap).unwrap() else { panic!("AP /N is a stream") };
        assert_eq!(reals(s.dict.get(b"BBox").unwrap()), r, "BBox = Rect: drawn where it is");
        let gs = s.dict.get(b"Resources").unwrap().as_dict().unwrap()
            .get(b"ExtGState").unwrap().as_dict().unwrap()
            .get(MULTIPLY_GS.as_bytes()).unwrap().as_dict().unwrap();
        assert_eq!(gs.get(b"BM").unwrap().as_name().unwrap(), b"Multiply", "the text stays dark under it");
        let ops = String::from_utf8(s.decompressed_content().unwrap()).unwrap();
        assert!(ops.contains(&format!("/{MULTIPLY_GS} gs")), "{ops}");
        assert!(ops.contains("1.0000 0.8000 0.0000 rg"), "{ops}");
        assert!(ops.contains("100.0000 714.0000 m 300.0000 714.0000 l 300.0000 700.0000 l 100.0000 700.0000 l h"), "{ops}");
        assert!(ops.contains("\nf\n"), "filled: {ops}");
    }

    #[test]
    fn underline_and_strike_through_are_lines_under_and_through_each_line() {
        let (mut doc, page_id) = one_page();
        for (style, name, y1) in [
            (MarkupStyle::Underline, &b"Underline"[..], 700.0 + 14.0 * (1.0 - UNDERLINE_AT)),
            (MarkupStyle::Strikeout, &b"StrikeOut"[..], 700.0 + 14.0 * (1.0 - STRIKE_AT)),
        ] {
            let ann = two_lines(style);
            let id = add_markup_annotation(&mut doc, page_id, &ann).unwrap();
            let d = doc.get_dictionary(id).unwrap();
            assert_eq!(d.get(b"Subtype").unwrap().as_name().unwrap(), name);
            let ops = markup_ops(&ann);
            assert!(!ops.contains(" gs"), "no blend for a line: {ops}");
            assert!(ops.contains(&format!("100.0000 {y1:.4} m 300.0000 {y1:.4} l S")), "{ops}");
            assert!(ops.contains(&format!("{:.4} w", 14.0 * LINE_SHARE)), "{ops}");
        }
        let annots = doc.get_dictionary(page_id).unwrap().get(b"Annots").unwrap().as_array().unwrap().len();
        assert_eq!(annots, 2, "added after the ones already there");
    }

    #[test]
    fn removing_takes_off_only_the_given_annotations() {
        let (mut doc, page_id) = one_page();
        let foreign = doc.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Highlight" });
        doc.get_object_mut(page_id).unwrap().as_dict_mut().unwrap().set("Annots", vec![Object::Reference(foreign)]);
        let ours = add_markup_annotation(&mut doc, page_id, &two_lines(MarkupStyle::Highlight)).unwrap();
        let ids = HashSet::from([ours]);
        assert!(page_holds_any(&doc, page_id, &ids));
        assert!(remove_annotations(&mut doc, page_id, &ids).unwrap());
        let annots = doc.get_dictionary(page_id).unwrap().get(b"Annots").unwrap().as_array().unwrap().clone();
        assert_eq!(annots, vec![Object::Reference(foreign)], "another reader's highlight stays");
        assert!(!page_holds_any(&doc, page_id, &ids));
        assert!(!remove_annotations(&mut doc, page_id, &ids).unwrap());
    }

    #[test]
    fn burning_draws_into_the_page_with_the_blend_in_its_resources() {
        let (mut doc, page_id) = one_page();
        let ann = two_lines(MarkupStyle::Highlight);
        burn_markup(&mut doc, page_id, &[&ann]).unwrap();
        let content = String::from_utf8(doc.get_page_content(page_id).unwrap()).unwrap();
        assert!(content.contains(&format!("/{MULTIPLY_GS} gs")), "{content}");
        let page = doc.get_dictionary(page_id).unwrap();
        let gs = page.get(b"Resources").unwrap().as_dict().unwrap()
            .get(b"ExtGState").unwrap().as_dict().unwrap()
            .get(MULTIPLY_GS.as_bytes()).unwrap().as_reference().unwrap();
        assert_eq!(doc.get_dictionary(gs).unwrap().get(b"BM").unwrap().as_name().unwrap(), b"Multiply");
        assert!(!page.has(b"Annots"), "no annotation left to edit");
    }

    #[test]
    fn markup_reads_and_writes_as_the_frontend_sends_it() {
        let json = r#"{"kind":"markup","page":2,"x":1,"y":2,"width":3,"height":4,
            "color":{"r":255,"g":0,"b":0},"style":"strikeout","quads":[[1,6,4,6,1,2,4,2]]}"#;
        let a: crate::pdf::models::Annotation = serde_json::from_str(json).unwrap();
        assert_eq!(a.page(), 2);
        let crate::pdf::models::Annotation::Markup(m) = &a else { panic!("markup") };
        assert_eq!(m.style, MarkupStyle::Strikeout);
        assert_eq!(m.quads, vec![[1.0, 6.0, 4.0, 6.0, 1.0, 2.0, 4.0, 2.0]]);
        let back = serde_json::to_value(&a).unwrap();
        assert_eq!(back["kind"], "markup");
        assert_eq!(back["style"], "strikeout");
    }
}
