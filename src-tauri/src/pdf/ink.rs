//! Freehand drawing (ink).
//!
//! Like text markup (see `markup`), a drawing is saved as a standard PDF
//! annotation, /Ink, with the /InkList of its strokes and an appearance
//! stream, so that other readers show it. Its editable copy stays in
//! `CCAnnot`; its id joins `AnnotationMeta::annot_ids`, so that a new save
//! replaces it, the display copy hides it and flattening draws it from the
//! current list.

use lopdf::{dictionary, Document, Object, ObjectId, Stream};

use super::models::{InkAnnotation, InkNib};

/// Width factor at no pressure; full pressure adds `PRESSURE_SPAN` (same
/// values in src/ink.ts). Medium pressure (0.5) keeps the chosen width.
pub const PRESSURE_MIN: f64 = 0.4;
pub const PRESSURE_SPAN: f64 = 1.2;

/// Line width at pressure `p` (0–1) for a pen of width `base`.
pub fn pressure_width(base: f64, p: f64) -> f64 {
    base * (PRESSURE_MIN + PRESSURE_SPAN * p.clamp(0.0, 1.0))
}

/// The calligraphy nib's angle, as the signature's (NIB_ANGLE_DEG in
/// src/signature-ink.ts): up and to the right.
pub const NIB_ANGLE_DEG: f64 = 30.0;
/// The nib's hairline, as a share of its width (HAIRLINE_WIDTH / NIB_WIDTH
/// in src/signature-ink.ts), so a stroke along its edge stays visible.
pub const NIB_HAIRLINE: f64 = 1.4 / 4.6;

/// Half of a calligraphy nib `width` wide, as a vector in PDF user space (y up).
pub fn nib_half(width: f64) -> (f64, f64) {
    let a = NIB_ANGLE_DEG.to_radians();
    (a.cos() * width / 2.0, a.sin() * width / 2.0)
}

/// The pressures of stroke `i`, when the pen gave them (as many as its points).
fn pressures_of(ann: &InkAnnotation, i: usize) -> Option<&[f64]> {
    let p = ann.pressures.as_ref()?.get(i)?;
    (p.len() * 2 == ann.strokes[i].len()).then_some(p.as_slice())
}

/// The drawing of `ann` in PDF user space: round caps and joins; one path
/// per stroke, or one line per segment where the pen's pressure sets its
/// width (as src/annotation-draw.ts draws it on screen).
pub fn ink_ops(ann: &InkAnnotation) -> String {
    if ann.nib == Some(InkNib::Calligraphy) {
        return calligraphy_ops(ann);
    }
    let c = &ann.color;
    let mut ops = format!("q\n{:.4} {:.4} {:.4} RG\n1 J\n1 j\n", c.r_f(), c.g_f(), c.b_f());
    for (i, s) in ann.strokes.iter().enumerate() {
        let n = s.len() / 2;
        if n == 0 {
            continue;
        }
        let pt = |k: usize| (s[2 * k], s[2 * k + 1]);
        match pressures_of(ann, i) {
            Some(p) if n > 1 => {
                for k in 0..n - 1 {
                    let w = pressure_width(ann.stroke_width, (p[k] + p[k + 1]) / 2.0);
                    let ((x0, y0), (x1, y1)) = (pt(k), pt(k + 1));
                    ops.push_str(&format!("{w:.4} w\n{x0:.4} {y0:.4} m {x1:.4} {y1:.4} l S\n"));
                }
            }
            p => {
                let w = p.map_or(ann.stroke_width, |p| pressure_width(ann.stroke_width, p[0]));
                ops.push_str(&format!("{w:.4} w\n"));
                let (x0, y0) = pt(0);
                ops.push_str(&format!("{x0:.4} {y0:.4} m"));
                // A tap: a dot, drawn by the round caps of a line of no length.
                let rest: Vec<usize> = if n == 1 { vec![0] } else { (1..n).collect() };
                for k in rest {
                    let (x, y) = pt(k);
                    ops.push_str(&format!(" {x:.4} {y:.4} l"));
                }
                ops.push_str(" S\n");
            }
        }
    }
    ops.push_str("Q\n");
    ops
}

/// The drawing of `ann` with the calligraphy nib (as src/annotation-draw.ts
/// draws it): the area the nib sweeps between consecutive points, one shape
/// per segment, all turning the same way and filled together (nonzero), so
/// a stroke back over itself leaves no hole; then a hairline down the
/// middle. A tap is the nib's short slanted mark. Pressure widens the nib.
fn calligraphy_ops(ann: &InkAnnotation) -> String {
    let c = &ann.color;
    let (r, g, b) = (c.r_f(), c.g_f(), c.b_f());
    let mut ops = format!("q\n{r:.4} {g:.4} {b:.4} rg\n{r:.4} {g:.4} {b:.4} RG\n1 J\n1 j\n");
    let hairline = ann.stroke_width * NIB_HAIRLINE;
    let mut lines = String::new();
    let mut shapes = String::new();
    for (i, s) in ann.strokes.iter().enumerate() {
        let n = s.len() / 2;
        if n == 0 {
            continue;
        }
        let pt = |k: usize| (s[2 * k], s[2 * k + 1]);
        let p = pressures_of(ann, i);
        let width = |k: usize| match p {
            Some(p) if n > 1 => pressure_width(ann.stroke_width, (p[k] + p[k + 1]) / 2.0),
            Some(p) => pressure_width(ann.stroke_width, p[0]),
            None => ann.stroke_width,
        };
        if n == 1 {
            let (x, y) = pt(0);
            let (hx, hy) = nib_half(width(0));
            lines.push_str(&format!("{:.4} w\n{:.4} {:.4} m {:.4} {:.4} l S\n", hairline * 1.5, x - hx, y - hy, x + hx, y + hy));
            continue;
        }
        for k in 0..n - 1 {
            let ((x0, y0), (x1, y1)) = (pt(k), pt(k + 1));
            let (hx, hy) = nib_half(width(k));
            let mut q = [(x0 + hx, y0 + hy), (x1 + hx, y1 + hy), (x1 - hx, y1 - hy), (x0 - hx, y0 - hy)];
            let area: f64 = (0..4).map(|j| q[j].0 * q[(j + 1) % 4].1 - q[(j + 1) % 4].0 * q[j].1).sum();
            if area < 0.0 {
                q.reverse();
            }
            shapes.push_str(&format!(
                "{:.4} {:.4} m {:.4} {:.4} l {:.4} {:.4} l {:.4} {:.4} l h\n",
                q[0].0, q[0].1, q[1].0, q[1].1, q[2].0, q[2].1, q[3].0, q[3].1
            ));
        }
        lines.push_str(&format!("{hairline:.4} w\n"));
        let (x0, y0) = pt(0);
        lines.push_str(&format!("{x0:.4} {y0:.4} m"));
        for k in 1..n {
            let (x, y) = pt(k);
            lines.push_str(&format!(" {x:.4} {y:.4} l"));
        }
        lines.push_str(" S\n");
    }
    if !shapes.is_empty() {
        ops.push_str(&shapes);
        ops.push_str("f\n");
    }
    ops.push_str(&lines);
    ops.push_str("Q\n");
    ops
}

/// The annotation's /Rect: every point, and half the widest line, inside.
pub fn rect(ann: &InkAnnotation) -> [f64; 4] {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::MAX, f64::MAX, f64::MIN, f64::MIN);
    for s in &ann.strokes {
        for k in 0..s.len() / 2 {
            let (x, y) = (s[2 * k], s[2 * k + 1]);
            x0 = x0.min(x);
            x1 = x1.max(x);
            y0 = y0.min(y);
            y1 = y1.max(y);
        }
    }
    if x0 > x1 {
        return [ann.x, ann.y, ann.x + ann.width, ann.y + ann.height];
    }
    let widest = if ann.pressures.is_some() { pressure_width(ann.stroke_width, 1.0) } else { ann.stroke_width };
    let pad = widest / 2.0 + 1.0;
    [x0 - pad, y0 - pad, x1 + pad, y1 + pad]
}

fn num(v: f64) -> Object {
    Object::Real(v as f32)
}

/// Adds `ann` to the page as an /Ink annotation, with its appearance
/// stream, at the end of the page's /Annots. The page (in `doc`) must hold
/// its /Annots array inline, or none. Returns the annotation's id.
pub fn add_ink_annotation(doc: &mut Document, page_id: ObjectId, ann: &InkAnnotation) -> Result<ObjectId, String> {
    let r = rect(ann);
    let rect_obj = Object::Array(r.iter().map(|&v| num(v)).collect());
    let mut ap = Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Form",
            "BBox" => rect_obj.clone(),
        },
        ink_ops(ann).into_bytes(),
    );
    let _ = ap.compress();
    let ap_id = doc.add_object(Object::Stream(ap));

    let ink_list: Vec<Object> = ann
        .strokes
        .iter()
        .filter(|s| s.len() >= 2)
        .map(|s| Object::Array(s.iter().map(|&v| num(v)).collect()))
        .collect();
    let c = &ann.color;
    let annot = dictionary! {
        "Type" => "Annot",
        "Subtype" => "Ink",
        "Rect" => rect_obj,
        "InkList" => Object::Array(ink_list),
        "C" => Object::Array(vec![num(c.r_f()), num(c.g_f()), num(c.b_f())]),
        "BS" => dictionary! { "Type" => "Border", "W" => num(ann.stroke_width), "S" => "S" },
        // Print
        "F" => 4,
        "P" => Object::Reference(page_id),
        "AP" => dictionary! { "N" => Object::Reference(ap_id) },
    };
    let annot_id = doc.add_object(Object::Dictionary(annot));
    super::markup::append_annot(doc, page_id, annot_id)?;
    Ok(annot_id)
}

/// Draws `anns` into the page content (flattening).
pub fn burn_ink(doc: &mut Document, page_id: ObjectId, anns: &[&InkAnnotation]) -> Result<(), String> {
    if anns.is_empty() {
        return Ok(());
    }
    let ops: String = anns.iter().map(|a| ink_ops(a)).collect();
    super::writer::append_content_stream(doc, page_id, ops.into_bytes())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::models::RgbColor;
    use lopdf::{dictionary, Object};

    /// An arrow-like drawing: a line 100,700 → 200,700 and a dot at 50,650.
    pub(crate) fn drawing(pressures: Option<Vec<Vec<f64>>>) -> InkAnnotation {
        InkAnnotation {
            page: 1, x: 50.0, y: 650.0, width: 150.0, height: 50.0,
            color: RgbColor { r: 30, g: 58, b: 138 }, stroke_width: 2.0,
            strokes: vec![vec![100.0, 700.0, 150.0, 700.0, 200.0, 700.0], vec![50.0, 650.0]],
            pressures,
            nib: None,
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
    fn pressure_keeps_the_width_at_medium_and_ranges_around_it() {
        assert!((pressure_width(2.0, 0.5) - 2.0).abs() < 1e-9);
        assert!((pressure_width(2.0, 0.0) - 2.0 * PRESSURE_MIN).abs() < 1e-9);
        assert!((pressure_width(2.0, 1.0) - 2.0 * (PRESSURE_MIN + PRESSURE_SPAN)).abs() < 1e-9);
        assert_eq!(pressure_width(2.0, 3.0), pressure_width(2.0, 1.0));
    }

    #[test]
    fn a_drawing_is_a_standard_ink_annotation_with_its_ink_list_and_appearance() {
        let (mut doc, page_id) = one_page();
        let ann = drawing(None);
        let id = add_ink_annotation(&mut doc, page_id, &ann).unwrap();

        let page = doc.get_dictionary(page_id).unwrap();
        assert_eq!(page.get(b"Annots").unwrap().as_array().unwrap(), &vec![Object::Reference(id)]);
        let d = doc.get_dictionary(id).unwrap();
        assert_eq!(d.get(b"Subtype").unwrap().as_name().unwrap(), b"Ink");
        let list = d.get(b"InkList").unwrap().as_array().unwrap();
        assert_eq!(list.len(), 2, "one path per stroke");
        assert_eq!(reals(&list[0]), vec![100.0, 700.0, 150.0, 700.0, 200.0, 700.0]);
        assert_eq!(reals(&list[1]), vec![50.0, 650.0]);
        let c = reals(d.get(b"C").unwrap());
        assert!((c[0] - 30.0 / 255.0).abs() < 1e-3 && (c[2] - 138.0 / 255.0).abs() < 1e-3, "{c:?}");
        let bs = d.get(b"BS").unwrap().as_dict().unwrap();
        assert_eq!(reals(&Object::Array(vec![bs.get(b"W").unwrap().clone()])), vec![2.0]);
        assert_eq!(d.get(b"F").unwrap().as_i64().unwrap(), 4, "printed");
        let r = reals(d.get(b"Rect").unwrap());
        assert!(r[0] <= 49.0 && r[1] <= 649.0 && r[2] >= 201.0 && r[3] >= 701.0, "Rect holds the strokes and their width: {r:?}");

        let ap = d.get(b"AP").unwrap().as_dict().unwrap().get(b"N").unwrap().as_reference().unwrap();
        let Object::Stream(s) = doc.get_object(ap).unwrap() else { panic!("AP /N is a stream") };
        assert_eq!(reals(s.dict.get(b"BBox").unwrap()), r, "BBox = Rect: drawn where it is");
        let ops = String::from_utf8(s.decompressed_content().unwrap()).unwrap();
        assert!(ops.contains("0.1176 0.2275 0.5412 RG"), "{ops}");
        assert!(ops.contains("1 J\n1 j"), "round caps and joins: {ops}");
        assert!(ops.contains("2.0000 w\n100.0000 700.0000 m 150.0000 700.0000 l 200.0000 700.0000 l S"), "{ops}");
        assert!(ops.contains("50.0000 650.0000 m 50.0000 650.0000 l S"), "a tap is a dot: {ops}");
    }

    #[test]
    fn pen_pressure_sets_the_width_of_each_segment() {
        let ann = drawing(Some(vec![vec![0.0, 0.5, 1.0], vec![0.5]]));
        let ops = ink_ops(&ann);
        let w1 = pressure_width(2.0, 0.25);
        let w2 = pressure_width(2.0, 0.75);
        assert!(ops.contains(&format!("{w1:.4} w\n100.0000 700.0000 m 150.0000 700.0000 l S")), "{ops}");
        assert!(ops.contains(&format!("{w2:.4} w\n150.0000 700.0000 m 200.0000 700.0000 l S")), "{ops}");
        let r = rect(&ann);
        assert!(r[2] >= 200.0 + pressure_width(2.0, 1.0) / 2.0, "the widest line fits: {r:?}");
    }

    #[test]
    fn the_calligraphy_nib_fills_what_it_sweeps_and_adds_the_hairline() {
        let mut ann = drawing(None);
        ann.nib = Some(InkNib::Calligraphy);
        let ops = ink_ops(&ann);
        // Filled in the colour, the swept shapes together (nonzero).
        assert!(ops.contains("0.1176 0.2275 0.5412 rg"), "{ops}");
        // The nib at 30°, up and to the right (PDF y up), half of 2 pt.
        let (hx, hy) = nib_half(2.0);
        assert!((hx - 30f64.to_radians().cos()).abs() < 1e-9 && (hy - 30f64.to_radians().sin()).abs() < 1e-9);
        let corner = format!("{:.4} {:.4}", 100.0 + hx, 700.0 + hy);
        assert!(ops.contains(&corner), "the first segment's swept shape has the nib's corner: {ops}");
        assert_eq!(ops.matches(" h\n").count(), 2, "one shape per segment: {ops}");
        assert_eq!(ops.matches("\nf\n").count(), 1, "filled once: {ops}");
        // The hairline down the middle, and a tap is the nib's short slanted mark.
        let hairline = 2.0 * NIB_HAIRLINE;
        assert!(ops.contains(&format!("{hairline:.4} w\n100.0000 700.0000 m 150.0000 700.0000 l 200.0000 700.0000 l S")), "{ops}");
        assert!(ops.contains(&format!("{:.4} w\n{:.4} {:.4} m {:.4} {:.4} l S", hairline * 1.5, 50.0 - hx, 650.0 - hy, 50.0 + hx, 650.0 + hy)), "{ops}");
    }

    #[test]
    fn swept_shapes_all_turn_the_same_way_so_a_stroke_back_over_itself_leaves_no_hole() {
        let mut ann = drawing(None);
        ann.nib = Some(InkNib::Calligraphy);
        ann.strokes = vec![vec![100.0, 700.0, 150.0, 700.0, 100.0, 700.0]];
        let ops = ink_ops(&ann);
        let areas: Vec<f64> = ops
            .split(" h\n")
            .filter_map(|q| {
                let nums: Vec<f64> = q.rsplit('\n').next()?.split_whitespace().filter_map(|t| t.parse().ok()).collect();
                (nums.len() == 8).then(|| (0..4).map(|j| nums[2 * j] * nums[(2 * j + 3) % 8] - nums[(2 * j + 2) % 8] * nums[2 * j + 1]).sum())
            })
            .collect();
        assert_eq!(areas.len(), 2, "{ops}");
        assert!(areas.iter().all(|a| *a > 0.0) || areas.iter().all(|a| *a < 0.0), "{areas:?}");
    }

    #[test]
    fn burning_draws_into_the_page() {
        let (mut doc, page_id) = one_page();
        let ann = drawing(None);
        burn_ink(&mut doc, page_id, &[&ann]).unwrap();
        let content = String::from_utf8(doc.get_page_content(page_id).unwrap()).unwrap();
        assert!(content.contains("100.0000 700.0000 m 150.0000 700.0000 l 200.0000 700.0000 l S"), "{content}");
        assert!(!doc.get_dictionary(page_id).unwrap().has(b"Annots"), "no annotation left to edit");
    }

    #[test]
    fn ink_reads_and_writes_as_the_frontend_sends_it() {
        let json = r#"{"kind":"ink","page":2,"x":1,"y":2,"width":3,"height":4,
            "color":{"r":255,"g":0,"b":0},"strokeWidth":2.5,"strokes":[[1,2,4,6]],"pressures":[[0.2,0.7]]}"#;
        let a: crate::pdf::models::Annotation = serde_json::from_str(json).unwrap();
        assert_eq!(a.page(), 2);
        let crate::pdf::models::Annotation::Ink(m) = &a else { panic!("ink") };
        assert_eq!(m.stroke_width, 2.5);
        assert_eq!(m.strokes, vec![vec![1.0, 2.0, 4.0, 6.0]]);
        assert_eq!(m.pressures, Some(vec![vec![0.2, 0.7]]));
        let back = serde_json::to_value(&a).unwrap();
        assert_eq!(back["kind"], "ink");
        assert_eq!(back["strokeWidth"], 2.5);
        let mouse: crate::pdf::models::Annotation = serde_json::from_str(
            r#"{"kind":"ink","page":1,"x":0,"y":0,"width":0,"height":0,"color":{"r":0,"g":0,"b":0},"strokeWidth":2,"strokes":[[1,2]]}"#).unwrap();
        assert!(serde_json::to_value(&mouse).unwrap().get("pressures").is_none(), "no pressure, no key");
        assert!(serde_json::to_value(&mouse).unwrap().get("nib").is_none(), "the round tip, no key");
        let nib: crate::pdf::models::Annotation = serde_json::from_str(
            r#"{"kind":"ink","page":1,"x":0,"y":0,"width":0,"height":0,"color":{"r":0,"g":0,"b":0},"strokeWidth":2,"strokes":[[1,2]],"nib":"calligraphy"}"#).unwrap();
        let crate::pdf::models::Annotation::Ink(n) = &nib else { panic!("ink") };
        assert_eq!(n.nib, Some(InkNib::Calligraphy));
        assert_eq!(serde_json::to_value(&nib).unwrap()["nib"], "calligraphy");
    }
}
