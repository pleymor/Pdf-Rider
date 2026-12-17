//! Sticky notes (/Text annotations).
//!
//! A note PDF Rider makes is saved like text markup and drawings (see
//! `markup`, `ink`): a standard /Text annotation with its comment
//! (/Contents), its icon's appearance and no Print flag (notes are not
//! printed, as in other readers); its editable copy stays in `CCAnnot` and
//! its id joins `AnnotationMeta::annot_ids`, so that a new save replaces it.
//!
//! The notes other readers made are read from the file
//! (`read_foreign_notes`), with their object id: a save changes them in
//! place (`update_note`: their author, dates and replies stay) and takes off
//! the page those deleted in PDF Rider. The display copy hides every note
//! (PDF Rider shows them over the page); flattening keeps them as notes.

use std::collections::{HashMap, HashSet};

use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream, StringFormat};

use super::models::{Annotation, NoteAnnotation, RgbColor};
use super::writer::pdf_text_to_string;

/// NoZoom and NoRotate, as other readers set them; not Print.
pub const NOTE_FLAGS: i64 = 8 | 16;
/// The colour of a note that names none (/C): a sticky note's yellow.
pub const NOTE_COLOR: RgbColor = RgbColor { r: 0xf2, g: 0xc2, b: 0x00 };

/// `s` as a PDF text string: bytes when ASCII, UTF-16BE with its BOM otherwise.
pub fn text_string(s: &str) -> Object {
    let bytes = if s.is_ascii() {
        s.as_bytes().to_vec()
    } else {
        let mut b = vec![0xFE, 0xFF];
        b.extend(s.encode_utf16().flat_map(u16::to_be_bytes));
        b
    };
    Object::String(bytes, StringFormat::Literal)
}

fn num(v: f64) -> Object {
    Object::Real(v as f32)
}

fn rect_obj(ann: &NoteAnnotation) -> Object {
    Object::Array([ann.x, ann.y, ann.x + ann.width, ann.y + ann.height].iter().map(|&v| num(v)).collect())
}

fn color_obj(c: &RgbColor) -> Object {
    Object::Array(vec![num(c.r_f()), num(c.g_f()), num(c.b_f())])
}

/// The icon (a speech bubble, as on screen: src/notes.ts) in a 20 × 20 box.
pub fn icon_ops(c: &RgbColor) -> String {
    format!(
        "q\n{:.4} {:.4} {:.4} rg\n0.169 0.133 0 RG\n1.2 w\n1 j\n1 J\n\
         3 16.5 m 17 16.5 l 18.5 16.5 18.5 15 18.5 15 c 18.5 6.5 l 18.5 5 17 5 17 5 c 9 5 l 5 1.5 l 5 5 l 3 5 l \
         1.5 5 1.5 6.5 1.5 6.5 c 1.5 15 l 1.5 16.5 3 16.5 3 16.5 c h B\n\
         5 12.5 m 15 12.5 l S\n5 9 m 11.5 9 l S\nQ\n",
        c.r_f(), c.g_f(), c.b_f()
    )
}

/// Adds `ann` to the page as a /Text annotation, with its icon's appearance,
/// at the end of the page's /Annots. The page (in `doc`) must hold its
/// /Annots array inline, or none. Returns the annotation's id.
pub fn add_note_annotation(doc: &mut Document, page_id: ObjectId, ann: &NoteAnnotation) -> Result<ObjectId, String> {
    let mut ap = Stream::new(
        dictionary! {
            "Type" => "XObject",
            "Subtype" => "Form",
            "BBox" => vec![0.into(), 0.into(), 20.into(), 20.into()],
        },
        icon_ops(&ann.color).into_bytes(),
    );
    let _ = ap.compress();
    let ap_id = doc.add_object(Object::Stream(ap));
    let annot = dictionary! {
        "Type" => "Annot",
        "Subtype" => "Text",
        "Rect" => rect_obj(ann),
        "Contents" => text_string(&ann.contents),
        "Name" => "Comment",
        "Open" => ann.open,
        "C" => color_obj(&ann.color),
        "F" => NOTE_FLAGS,
        "P" => Object::Reference(page_id),
        "AP" => dictionary! { "N" => Object::Reference(ap_id) },
    };
    // Its date; never an author: no name of the user goes into the file.
    let mut annot = annot;
    if let Some(m) = ann.modified.as_deref().and_then(iso_to_pdf_date) {
        annot.set("M", Object::String(m.into_bytes(), StringFormat::Literal));
    }
    let annot_id = doc.add_object(Object::Dictionary(annot));
    super::markup::append_annot(doc, page_id, annot_id)?;
    Ok(annot_id)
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

fn is_text_annot(d: &Dictionary) -> bool {
    matches!(d.get(b"Subtype"), Ok(Object::Name(n)) if n == b"Text")
}

/// /C as RGB: gray, RGB and CMYK; none (or transparent) is yellow.
fn color_of(doc: &Document, d: &Dictionary) -> RgbColor {
    let v: Vec<f64> = match d.get(b"C").map(|o| deref(doc, o)) {
        Ok(Object::Array(a)) => a.iter().filter_map(|o| number(doc, o)).collect(),
        _ => vec![],
    };
    let byte = |f: f64| (f.clamp(0.0, 1.0) * 255.0).round() as u8;
    match v[..] {
        [g] => RgbColor { r: byte(g), g: byte(g), b: byte(g) },
        [r, g, b] => RgbColor { r: byte(r), g: byte(g), b: byte(b) },
        [c, m, y, k] => RgbColor { r: byte((1.0 - c) * (1.0 - k)), g: byte((1.0 - m) * (1.0 - k)), b: byte((1.0 - y) * (1.0 - k)) },
        _ => NOTE_COLOR,
    }
}

/// The note `id` (a /Text annotation) as PDF Rider edits it, on page `page`.
pub fn read_note(doc: &Document, id: ObjectId, page: u32) -> Option<NoteAnnotation> {
    let d = doc.get_dictionary(id).ok()?;
    if !is_text_annot(d) {
        return None;
    }
    let r: Vec<f64> = deref(doc, d.get(b"Rect").ok()?).as_array().ok()?.iter().filter_map(|o| number(doc, o)).collect();
    let [x0, y0, x1, y1] = r[..] else { return None };
    let contents = match d.get(b"Contents").map(|o| deref(doc, o)) {
        Ok(Object::String(b, _)) => pdf_text_to_string(b).unwrap_or_default(),
        _ => String::new(),
    };
    let open = matches!(d.get(b"Open").map(|o| deref(doc, o)), Ok(Object::Boolean(true)));
    let text = |key: &[u8]| -> Option<String> {
        match d.get(key).map(|o| deref(doc, o)) {
            Ok(Object::String(b, _)) => pdf_text_to_string(b).filter(|t| !t.trim().is_empty()),
            _ => None,
        }
    };
    let modified = text(b"M").or_else(|| text(b"CreationDate")).and_then(|m| pdf_date_to_iso(&m));
    Some(NoteAnnotation {
        page,
        x: x0.min(x1),
        y: y0.min(y1),
        width: (x1 - x0).abs(),
        height: (y1 - y0).abs(),
        color: color_of(doc, d),
        contents,
        open,
        source: Some([id.0, id.1 as u32]),
        author: text(b"T"),
        modified,
    })
}

/// A PDF date (`D:YYYYMMDDHHmmSS` and its zone, all but the year optional)
/// as an ISO 8601 date; without a zone, a local time.
pub fn pdf_date_to_iso(s: &str) -> Option<String> {
    let s = s.trim();
    let s = s.strip_prefix("D:").unwrap_or(s);
    let digits: String = s.chars().take_while(char::is_ascii_digit).take(14).collect();
    if digits.len() < 4 || !digits.len().is_multiple_of(2) {
        return None;
    }
    let field = |i: usize, default: &str| digits.get(i..i + 2).unwrap_or(default).to_string();
    let date = format!(
        "{}-{}-{}T{}:{}:{}",
        &digits[..4], field(4, "01"), field(6, "01"), field(8, "00"), field(10, "00"), field(12, "00")
    );
    let zone = &s[digits.len()..];
    let tz = match zone.chars().next() {
        Some('Z') => "Z".to_string(),
        Some(sign @ ('+' | '-')) => {
            let z: String = zone[1..].chars().filter(char::is_ascii_digit).collect();
            let (h, m) = (z.get(..2)?, z.get(2..4).unwrap_or("00"));
            format!("{sign}{h}:{m}")
        }
        _ => String::new(),
    };
    Some(date + &tz)
}

/// An ISO 8601 date (as the frontend's `toISOString`) as a PDF date.
pub fn iso_to_pdf_date(s: &str) -> Option<String> {
    let (date, rest) = (s.get(..19)?, s.get(19..).unwrap_or(""));
    let b = date.as_bytes();
    if [4, 7].iter().any(|&i| b[i] != b'-') || b[10] != b'T' || [13, 16].iter().any(|&i| b[i] != b':') {
        return None;
    }
    let digits: String = date.chars().filter(char::is_ascii_digit).collect();
    if digits.len() != 14 {
        return None;
    }
    // Fractions of a second dropped; the zone as PDF writes it.
    let zone = rest.trim_start_matches(|c: char| c == '.' || c.is_ascii_digit());
    let tz = match zone.chars().next() {
        Some('Z') => "Z".to_string(),
        Some(sign @ ('+' | '-')) => {
            let z: String = zone[1..].chars().filter(char::is_ascii_digit).collect();
            format!("{sign}{}'{}'", z.get(..2)?, z.get(2..4).unwrap_or("00"))
        }
        _ => String::new(),
    };
    Some(format!("D:{digits}{tz}"))
}

/// The page's /Annots entries that are references.
fn annot_refs(doc: &Document, page_id: ObjectId) -> Vec<ObjectId> {
    let Ok(page) = doc.get_dictionary(page_id) else { return vec![] };
    let arr = match page.get(b"Annots").map(|o| deref(doc, o)) {
        Ok(Object::Array(a)) => a,
        _ => return vec![],
    };
    arr.iter().filter_map(|o| o.as_reference().ok()).collect()
}

/// The /Text annotations of the page that are not in `own` (PDF Rider's).
pub fn foreign_note_ids(doc: &Document, page_id: ObjectId, own: &HashSet<ObjectId>) -> Vec<ObjectId> {
    annot_refs(doc, page_id)
        .into_iter()
        .filter(|id| !own.contains(id) && doc.get_dictionary(*id).is_ok_and(is_text_annot))
        .collect()
}

/// Every note other readers made (the /Text annotations not in `own`), in page order.
pub fn read_foreign_notes(doc: &Document, own: &HashSet<ObjectId>) -> Vec<NoteAnnotation> {
    doc.get_pages()
        .into_iter()
        .flat_map(|(n, page_id)| {
            foreign_note_ids(doc, page_id, own).into_iter().filter_map(move |id| read_note(doc, id, n))
        })
        .collect()
}

/// The /Popup annotation of note `id`, if it has one.
pub fn popup_of(doc: &Document, id: ObjectId) -> Option<ObjectId> {
    doc.get_dictionary(id).ok()?.get(b"Popup").ok()?.as_reference().ok()
}

/// Writes the comment, place, colour, date and open state of `ann` into the
/// note `id` (and its popup's open state), keeping the rest of it (its
/// author, replies; its look unless its colour changed). Both must be
/// in `doc`.
pub fn update_note(doc: &mut Document, id: ObjectId, ann: &NoteAnnotation) -> Result<(), String> {
    let popup = popup_of(doc, id);
    let recoloured = doc.get_dictionary(id).map(|d| color_of(doc, d) != ann.color).unwrap_or(false);
    let d = doc.get_object_mut(id).and_then(Object::as_dict_mut).map_err(|e| e.to_string())?;
    d.set("Rect", rect_obj(ann));
    d.set("Contents", text_string(&ann.contents));
    d.set("C", color_obj(&ann.color));
    d.set("Open", ann.open);
    if let Some(m) = ann.modified.as_deref().and_then(iso_to_pdf_date) {
        d.set("M", Object::String(m.into_bytes(), StringFormat::Literal));
    }
    // Its old look is in its old colour: readers draw it again from /C.
    if recoloured {
        d.remove(b"AP");
    }
    if let Some(p) = popup {
        if let Ok(pd) = doc.get_object_mut(p).and_then(Object::as_dict_mut) {
            pd.set("Open", ann.open);
        }
    }
    Ok(())
}

/// The page's notes (/Text) and their popups.
pub fn notes_and_popups(doc: &Document, page_id: ObjectId) -> HashSet<ObjectId> {
    let notes = foreign_note_ids(doc, page_id, &HashSet::new());
    let mut ids: HashSet<ObjectId> = notes.iter().copied().collect();
    for id in annot_refs(doc, page_id) {
        let Ok(d) = doc.get_dictionary(id) else { continue };
        let popup = matches!(d.get(b"Subtype"), Ok(Object::Name(n)) if n == b"Popup");
        if popup && matches!(d.get(b"Parent"), Ok(Object::Reference(p)) if ids.contains(p) || notes.contains(p)) {
            ids.insert(id);
        }
    }
    ids
}

/// The notes of `annotations` that are other readers' notes still in the
/// file (`prev`), by object id: they stay where they are.
pub fn kept_foreign_notes<'a>(
    prev: &Document,
    annotations: &'a [Annotation],
    own: &HashSet<ObjectId>,
) -> HashMap<ObjectId, &'a NoteAnnotation> {
    annotations
        .iter()
        .filter_map(|a| match a {
            Annotation::Note(n) => {
                let [num, gen] = n.source?;
                let id = (num, gen as u16);
                (!own.contains(&id) && read_note(prev, id, n.page).is_some()).then_some((id, n))
            }
            _ => None,
        })
        .collect()
}

/// Other readers' notes on the page that were deleted in PDF Rider (not in
/// `kept`), and their popups.
pub fn foreign_notes_gone<T>(
    doc: &Document,
    page_id: ObjectId,
    own: &HashSet<ObjectId>,
    kept: &HashMap<ObjectId, T>,
) -> HashSet<ObjectId> {
    foreign_note_ids(doc, page_id, own)
        .into_iter()
        .filter(|id| !kept.contains_key(id))
        .flat_map(|id| std::iter::once(id).chain(popup_of(doc, id)))
        .collect()
}

/// Other readers' notes in `kept` (and their popups) that are not on
/// their page: the app saves from its display copy, which has every note off
/// its page. By page, each note followed by its popup, to put back.
pub fn notes_off_their_page(
    doc: &Document,
    pages: &std::collections::BTreeMap<u32, ObjectId>,
    kept: &HashMap<ObjectId, &NoteAnnotation>,
) -> Vec<(ObjectId, Vec<ObjectId>)> {
    let mut by_page: std::collections::BTreeMap<ObjectId, Vec<ObjectId>> = Default::default();
    let mut notes: Vec<(&ObjectId, &&NoteAnnotation)> = kept.iter().collect();
    notes.sort_by_key(|(id, _)| **id);
    for (&id, n) in notes {
        let Some(&page_id) = pages.get(&n.page) else { continue };
        let on = annot_refs(doc, page_id);
        let missing = std::iter::once(id).chain(popup_of(doc, id)).filter(|i| !on.contains(i));
        by_page.entry(page_id).or_default().extend(missing);
    }
    by_page
        .into_iter()
        .filter(|(_, ids)| !ids.is_empty())
        .collect()
}

/// Saved by PDF Rider as a standard PDF annotation: text markup, drawings,
/// and notes but other readers' kept in place.
pub fn is_pdf_annotation(ann: &Annotation, kept: &HashSet<ObjectId>) -> bool {
    match ann {
        Annotation::Markup(_) | Annotation::Ink(_) => true,
        Annotation::Note(n) => !n.source.is_some_and(|[num, gen]| kept.contains(&(num, gen as u16))),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn note(contents: &str) -> NoteAnnotation {
        NoteAnnotation {
            page: 1, x: 100.0, y: 680.0, width: 20.0, height: 20.0,
            color: RgbColor { r: 242, g: 194, b: 0 }, contents: contents.into(), open: true, source: None,
            author: None, modified: None,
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

    /// A note made by another reader, with its author and popup, on the page.
    fn foreign(doc: &mut Document, page_id: ObjectId) -> (ObjectId, ObjectId) {
        let popup = doc.new_object_id();
        let id = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Text",
            "Rect" => vec![300.into(), 500.into(), 324.into(), 524.into()],
            "Contents" => Object::String(b"Please check".to_vec(), StringFormat::Literal),
            "T" => Object::String(b"Ana".to_vec(), StringFormat::Literal),
            "M" => Object::String(b"D:20261201120000Z".to_vec(), StringFormat::Literal),
            "C" => vec![Object::Real(0.0), Object::Real(0.5), Object::Real(1.0)],
            "F" => 28,
            "Popup" => popup,
        });
        doc.objects.insert(popup, Object::Dictionary(dictionary! {
            "Type" => "Annot", "Subtype" => "Popup", "Parent" => id,
            "Rect" => vec![324.into(), 400.into(), 500.into(), 524.into()],
            "Open" => false,
        }));
        let link = doc.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Link", "Rect" => vec![0.into(), 0.into(), 10.into(), 10.into()] });
        doc.get_object_mut(page_id).unwrap().as_dict_mut().unwrap()
            .set("Annots", vec![Object::Reference(link), Object::Reference(id), Object::Reference(popup)]);
        (id, popup)
    }

    fn reals(o: &Object) -> Vec<f64> {
        o.as_array().unwrap().iter().map(|v| v.as_float().map(f64::from).or_else(|_| v.as_i64().map(|i| i as f64)).unwrap()).collect()
    }

    #[test]
    fn a_note_is_a_standard_text_annotation_that_is_not_printed() {
        let (mut doc, page_id) = one_page();
        let id = add_note_annotation(&mut doc, page_id, &note("Check this figure")).unwrap();

        let page = doc.get_dictionary(page_id).unwrap();
        assert_eq!(page.get(b"Annots").unwrap().as_array().unwrap(), &vec![Object::Reference(id)]);
        let d = doc.get_dictionary(id).unwrap();
        assert_eq!(d.get(b"Subtype").unwrap().as_name().unwrap(), b"Text");
        assert_eq!(d.get(b"Contents").unwrap().as_str().unwrap(), b"Check this figure");
        assert_eq!(reals(d.get(b"Rect").unwrap()), vec![100.0, 680.0, 120.0, 700.0]);
        assert!(d.get(b"Open").unwrap().as_bool().unwrap());
        assert_eq!(d.get(b"Name").unwrap().as_name().unwrap(), b"Comment");
        let c = reals(d.get(b"C").unwrap());
        assert!((c[0] - 242.0 / 255.0).abs() < 1e-3 && (c[1] - 194.0 / 255.0).abs() < 1e-3 && c[2].abs() < 1e-3, "{c:?}");
        let f = d.get(b"F").unwrap().as_i64().unwrap();
        assert_eq!(f & 4, 0, "not printed");
        assert_eq!(f, NOTE_FLAGS);
        let ap = d.get(b"AP").unwrap().as_dict().unwrap().get(b"N").unwrap().as_reference().unwrap();
        let Object::Stream(s) = doc.get_object(ap).unwrap() else { panic!("AP /N is a stream") };
        assert_eq!(reals(s.dict.get(b"BBox").unwrap()), vec![0.0, 0.0, 20.0, 20.0]);
        let ops = String::from_utf8(s.decompressed_content().unwrap_or_else(|_| s.content.clone())).unwrap();
        assert!(ops.contains("0.9490 0.7608 0.0000 rg"), "the icon in its colour: {ops}");
    }

    #[test]
    fn a_comment_in_any_language_reads_back_as_written() {
        let (mut doc, page_id) = one_page();
        let text = "Vérifier ce tableau — 確認してください\nligne 2";
        let id = add_note_annotation(&mut doc, page_id, &note(text)).unwrap();
        let raw = doc.get_dictionary(id).unwrap().get(b"Contents").unwrap().as_str().unwrap().to_vec();
        assert!(raw.starts_with(&[0xFE, 0xFF]), "UTF-16BE");
        let back = read_note(&doc, id, 1).unwrap();
        assert_eq!(back.contents, text);
        assert_eq!(back.source, Some([id.0, id.1 as u32]));
        assert_eq!((back.x, back.y, back.width, back.height), (100.0, 680.0, 20.0, 20.0));
        assert!(back.open);
        assert_eq!(text_string("plain"), Object::String(b"plain".to_vec(), StringFormat::Literal));
    }

    #[test]
    fn other_readers_notes_are_read_with_their_place_colour_and_object() {
        let (mut doc, page_id) = one_page();
        let (id, _) = foreign(&mut doc, page_id);
        let ours = add_note_annotation(&mut doc, page_id, &note("ours")).unwrap();
        let own: HashSet<ObjectId> = [ours].into();
        assert_eq!(foreign_note_ids(&doc, page_id, &own), vec![id], "the Text annotations only, not ours");
        let notes = read_foreign_notes(&doc, &own);
        assert_eq!(notes.len(), 1);
        let n = &notes[0];
        assert_eq!(n.contents, "Please check");
        assert_eq!((n.page, n.x, n.y, n.width, n.height), (1, 300.0, 500.0, 24.0, 24.0));
        assert_eq!(n.color, RgbColor { r: 0, g: 128, b: 255 });
        assert!(!n.open);
        assert_eq!(n.source, Some([id.0, id.1 as u32]));
    }

    #[test]
    fn a_note_without_colour_is_yellow() {
        let (mut doc, page_id) = one_page();
        let id = doc.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Text", "Rect" => vec![0.into(), 0.into(), 20.into(), 20.into()] });
        doc.get_object_mut(page_id).unwrap().as_dict_mut().unwrap().set("Annots", vec![Object::Reference(id)]);
        let n = read_note(&doc, id, 1).unwrap();
        assert_eq!(n.color, NOTE_COLOR);
        assert_eq!(n.contents, "");
    }

    #[test]
    fn editing_another_readers_note_keeps_its_author_date_and_popup() {
        let (mut doc, page_id) = one_page();
        let (id, popup) = foreign(&mut doc, page_id);
        let mut n = read_note(&doc, id, 1).unwrap();
        n.contents = "Checked — OK".into();
        n.x = 50.0;
        n.y = 60.0;
        n.open = true;
        update_note(&mut doc, id, &n).unwrap();

        let d = doc.get_dictionary(id).unwrap();
        assert_eq!(reals(d.get(b"Rect").unwrap()), vec![50.0, 60.0, 74.0, 84.0], "moved, its size kept");
        assert_eq!(d.get(b"T").unwrap().as_str().unwrap(), b"Ana");
        assert_eq!(d.get(b"Popup").unwrap().as_reference().unwrap(), popup);
        assert!(d.get(b"Open").unwrap().as_bool().unwrap());
        assert!(doc.get_dictionary(popup).unwrap().get(b"Open").unwrap().as_bool().unwrap(), "its popup opens with it");
        assert_eq!(read_note(&doc, id, 1).unwrap().contents, "Checked — OK");
        assert_eq!(popup_of(&doc, id), Some(popup));
        assert_eq!(notes_and_popups(&doc, page_id), [id, popup].into());
    }

    #[test]
    fn other_readers_notes_are_read_with_their_author_and_date() {
        let (mut doc, page_id) = one_page();
        let (id, _) = foreign(&mut doc, page_id);
        let n = read_note(&doc, id, 1).unwrap();
        assert_eq!(n.author.as_deref(), Some("Ana"));
        assert_eq!(n.modified.as_deref(), Some("2026-12-01T12:00:00Z"));
    }

    #[test]
    fn pdf_dates_read_as_iso_dates_and_back() {
        assert_eq!(pdf_date_to_iso("D:20261201120000Z").as_deref(), Some("2026-12-01T12:00:00Z"));
        assert_eq!(pdf_date_to_iso("D:20260302093000+01'00'").as_deref(), Some("2026-03-02T09:30:00+01:00"));
        assert_eq!(pdf_date_to_iso("D:20260302093000-05'30").as_deref(), Some("2026-03-02T09:30:00-05:30"));
        assert_eq!(pdf_date_to_iso("20260302").as_deref(), Some("2026-03-02T00:00:00"), "no D:, no time: local midnight");
        assert_eq!(pdf_date_to_iso("D:2026").as_deref(), Some("2026-01-01T00:00:00"));
        assert_eq!(pdf_date_to_iso("yesterday"), None);
        assert_eq!(iso_to_pdf_date("2026-12-17T14:03:00.000Z").as_deref(), Some("D:20261217140300Z"));
        assert_eq!(iso_to_pdf_date("2026-03-02T09:30:00+01:00").as_deref(), Some("D:20260302093000+01'00'"));
        assert_eq!(iso_to_pdf_date("2026-03-02T09:30:00").as_deref(), Some("D:20260302093000"));
        assert_eq!(iso_to_pdf_date("soon"), None);
    }

    #[test]
    fn a_note_is_saved_with_its_date_and_never_with_an_author() {
        let (mut doc, page_id) = one_page();
        let mut n = note("dated");
        n.modified = Some("2026-12-17T14:03:00.000Z".into());
        n.author = Some("whoever the frontend says".into());
        let id = add_note_annotation(&mut doc, page_id, &n).unwrap();
        let d = doc.get_dictionary(id).unwrap();
        assert_eq!(d.get(b"M").unwrap().as_str().unwrap(), b"D:20261217140300Z");
        assert!(d.get(b"T").is_err(), "no name of the user written into the file");
        // Undated: no /M.
        let id2 = add_note_annotation(&mut doc, page_id, &note("undated")).unwrap();
        assert!(doc.get_dictionary(id2).unwrap().get(b"M").is_err());
    }

    #[test]
    fn editing_another_readers_note_dates_it_and_a_new_colour_drops_its_old_look() {
        let (mut doc, page_id) = one_page();
        let (id, _) = foreign(&mut doc, page_id);
        let ap = doc.add_object(Stream::new(dictionary! {}, b"q Q".to_vec()));
        doc.get_object_mut(id).unwrap().as_dict_mut().unwrap().set("AP", dictionary! { "N" => ap });
        let mut n = read_note(&doc, id, 1).unwrap();
        n.contents = "Edited".into();
        n.modified = Some("2026-12-18T08:00:00.000Z".into());
        update_note(&mut doc, id, &n).unwrap();
        let d = doc.get_dictionary(id).unwrap();
        assert_eq!(d.get(b"M").unwrap().as_str().unwrap(), b"D:20261218080000Z");
        assert_eq!(d.get(b"T").unwrap().as_str().unwrap(), b"Ana", "its author stays");
        assert!(d.get(b"AP").is_ok(), "same colour: its own look stays");
        n.color = RgbColor { r: 0x6c, g: 0xc2, b: 0x4a };
        update_note(&mut doc, id, &n).unwrap();
        assert!(doc.get_dictionary(id).unwrap().get(b"AP").is_err(), "recoloured: readers draw it again in its new colour");
    }

    #[test]
    fn notes_read_and_write_as_the_frontend_sends_them() {
        let json = r#"{"kind":"note","page":2,"x":1,"y":2,"width":20,"height":20,
            "color":{"r":242,"g":194,"b":0},"contents":"Hi","open":false,"ref":[12,0]}"#;
        let a: crate::pdf::models::Annotation = serde_json::from_str(json).unwrap();
        assert_eq!(a.page(), 2);
        let crate::pdf::models::Annotation::Note(n) = &a else { panic!("note") };
        assert_eq!(n.source, Some([12, 0]));
        let back = serde_json::to_value(&a).unwrap();
        assert_eq!(back["kind"], "note");
        assert_eq!(back["ref"], serde_json::json!([12, 0]));
        let ours: crate::pdf::models::Annotation = serde_json::from_str(
            r#"{"kind":"note","page":1,"x":0,"y":0,"width":20,"height":20,"color":{"r":0,"g":0,"b":0},"contents":"","open":true}"#).unwrap();
        assert!(serde_json::to_value(&ours).unwrap().get("ref").is_none(), "ours: no ref");
        let dated: crate::pdf::models::Annotation = serde_json::from_str(
            r#"{"kind":"note","page":1,"x":0,"y":0,"width":20,"height":20,"color":{"r":0,"g":0,"b":0},"contents":"","open":true,
                "author":"Ana","modified":"2026-12-01T12:00:00Z"}"#).unwrap();
        let v = serde_json::to_value(&dated).unwrap();
        assert_eq!((v["author"].as_str(), v["modified"].as_str()), (Some("Ana"), Some("2026-12-01T12:00:00Z")));
        assert!(serde_json::to_value(&ours).unwrap().get("author").is_none(), "none: left out");
    }
}
