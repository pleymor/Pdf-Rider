//! Redact: the commands behind the Redact tool (see pdf/redact).

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use lopdf::{Document, Object};
use serde::Deserialize;

use crate::pdf::load::load_document;
use crate::pdf::models::Annotation;
use crate::pdf::protect::{with_lock, Lock};
use crate::pdf::redact::{self, geom::Rect, Mark, NeedsImage, RasterPage, Report};
use crate::pdf::writer::{self, FormFieldValue};
use crate::pdf::{flatten, markup, note};

/// A page saved as a picture, as the frontend sends it (the JPEG in base64).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RasterPageArg {
    pub page: u32,
    pub jpeg: String,
    pub width: u32,
    pub height: u32,
    pub bbox: [f64; 4],
}

/// The pages of `input_path` whose marks need them saved as pictures.
#[tauri::command]
pub async fn redaction_plan(input_path: String, marks: Vec<Mark>) -> Result<Vec<NeedsImage>, String> {
    tauri::async_runtime::spawn_blocking(move || redaction_plan_plain(&input_path, &marks)).await.map_err(|e| e.to_string())?
}

pub fn redaction_plan_plain(input_path: &str, marks: &[Mark]) -> Result<Vec<NeedsImage>, String> {
    let doc = load_document(input_path).map_err(|e| e.to_string())?;
    Ok(redact::plan(&doc, marks))
}

/// Writes a redacted copy of `input_path` to `output_path`. See `apply_redactions_plain`.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn apply_redactions(
    input_path: String,
    output_path: String,
    marks: Vec<Mark>,
    annotations: Vec<Annotation>,
    rotation_delta: i64,
    form_fields: Vec<FormFieldValue>,
    raster_pages: Vec<RasterPageArg>,
    terms: Vec<String>,
    lock: Option<Lock>,
) -> Result<Report, String> {
    tauri::async_runtime::spawn_blocking(move || {
        use base64::Engine;
        let raster = raster_pages
            .into_iter()
            .map(|r| {
                let jpeg = base64::engine::general_purpose::STANDARD.decode(r.jpeg.as_bytes()).map_err(|e| e.to_string())?;
                Ok(RasterPage { page: r.page, jpeg, width: r.width, height: r.height, bbox: r.bbox })
            })
            .collect::<Result<Vec<_>, String>>()?;
        with_lock(Path::new(&output_path), lock.as_ref(), |dest| {
            apply_redactions_plain(&input_path, &dest.to_string_lossy(), &marks, annotations, rotation_delta, &form_fields, &raster, &terms)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Where one of PDF Rider's own annotations may be drawn (generously, when it is turned).
fn annotation_box(a: &Annotation) -> Rect {
    match a {
        Annotation::Rect(r) => Rect::new(r.x, r.y, r.x + r.width, r.y + r.height).grow(r.stroke_width),
        Annotation::Circle(c) => Rect::new(c.x, c.y, c.x + c.width, c.y + c.height).grow(c.stroke_width),
        Annotation::Text(t) => {
            let lines = writer::wrap_text(&t.content, t.width, t.font_size * 0.5).len().max(1) as f64;
            let below = (lines - 1.0) * t.font_size * 1.2 + t.font_size * 0.4;
            if t.rotation.rem_euclid(360) == 0 {
                Rect::new(t.x, t.y - below, t.x + t.width.max(t.font_size), t.y + t.font_size)
            } else {
                let r = t.width.hypot(below + t.font_size);
                Rect::new(t.x - r, t.y - r, t.x + r, t.y + r)
            }
        }
        Annotation::Signature(g) => {
            if g.rotation.rem_euclid(360) == 0 {
                Rect::new(g.x, g.y, g.x + g.width, g.y + g.height)
            } else {
                let r = 2.0 * (g.width + g.height);
                Rect::new(g.x - r, g.y - r, g.x + r, g.y + r)
            }
        }
        Annotation::Markup(m) => Rect::new(m.x, m.y, m.x + m.width, m.y + m.height),
        // At full pressure a stroke is 1.6 times its width: it reaches
        // 0.8 width past its points (a calligraphy nib, half its width).
        Annotation::Ink(k) => Rect::new(k.x, k.y, k.x + k.width, k.y + k.height).grow(k.stroke_width),
        Annotation::Note(n) => Rect::new(n.x, n.y, n.x + n.width, n.y + n.height),
    }
}

/// Writes a redacted copy of `input_path` (which is not changed) to
/// `output_path`: the document as shown (`annotations`, `form_fields`, the
/// view's rotation), with what lies under `marks` removed (pdf/redact), the
/// pages of `raster` saved as pictures and `terms` taken out of its text
/// strings. PDF Rider's annotations under a mark are dropped; the others are
/// drawn and stay editable. The copy is a complete new file (no incremental
/// history, where the removed content would still be), checked once written:
/// read back, no glyph left under a mark. Otherwise nothing is written.
#[allow(clippy::too_many_arguments)]
pub fn apply_redactions_plain(
    input_path: &str,
    output_path: &str,
    marks: &[Mark],
    annotations: Vec<Annotation>,
    rotation_delta: i64,
    form_fields: &[FormFieldValue],
    raster: &[RasterPage],
    terms: &[String],
) -> Result<Report, String> {
    let mut doc = load_document(input_path).map_err(|e| e.to_string())?;
    let pages = doc.get_pages();
    if rotation_delta != 0 {
        for &id in pages.values() {
            let cur = writer::page_rotation(&doc, id);
            if let Ok(Object::Dictionary(d)) = doc.get_object_mut(id) {
                d.set("Rotate", Object::Integer((cur + rotation_delta).rem_euclid(360)));
            }
        }
    }
    // PDF Rider's previous drawings of its annotations: drawn again below, from the current list.
    let mut meta = writer::load_meta(&doc);
    for arr in meta.stream_ids.values() {
        if let Ok(Object::Stream(s)) = doc.get_object_mut((arr[0], arr[1] as u16)) {
            s.set_plain_content(vec![]);
        }
    }
    if !form_fields.is_empty() {
        writer::write_form_fields(&mut doc, form_fields)?;
    }

    // PDF Rider's annotations under a mark go; elsewhere, its text boxes and
    // notes lose the marked words too, drawn and stored.
    let kept: Vec<Annotation> = annotations
        .into_iter()
        .filter(|a| !marks.iter().any(|m| m.page == a.page() && m.rect().intersects(&annotation_box(a))))
        .map(|a| match a {
            Annotation::Text(mut t) => {
                t.content = redact::scrub_text(&t.content, terms);
                Annotation::Text(t)
            }
            Annotation::Note(mut n) => {
                n.contents = redact::scrub_text(&n.contents, terms);
                n.author = n.author.map(|t| redact::scrub_text(&t, terms));
                Annotation::Note(n)
            }
            other => other,
        })
        .collect();

    // Notes, before redacting: other readers' as they are now (put back on
    // their page from the display copy, so that the marks and terms reach
    // them too); PDF Rider's previous ones taken off, written again below.
    let own_ids = meta.markup_ids();
    let foreign = flatten::sync_foreign_notes(&mut doc, &kept, &own_ids)?;
    let mut old_notes = std::collections::HashSet::new();
    for &page_id in pages.values() {
        let ids: std::collections::HashSet<_> = note::notes_and_popups(&doc, page_id).intersection(&own_ids).copied().collect();
        if !ids.is_empty() {
            flatten::inline_annots(&mut doc, page_id)?;
            markup::remove_annotations(&mut doc, page_id, &ids)?;
            old_notes.extend(ids);
        }
    }

    let report = redact::redact_document(&mut doc, marks, raster, terms)?;

    // PDF Rider's notes, as standard notes other readers show.
    let mut new_notes = Vec::new();
    for a in &kept {
        if let Annotation::Note(n) = a {
            if note::is_pdf_annotation(a, &foreign) {
                let page_id = *pages.get(&n.page).ok_or_else(|| format!("page {} not found in document", n.page))?;
                flatten::inline_annots(&mut doc, page_id)?;
                let id = note::add_note_annotation(&mut doc, page_id, n)?;
                new_notes.push([id.0, id.1 as u32]);
            }
        }
    }
    meta.annot_ids.retain(|id| !old_notes.contains(&(id[0], id[1] as u16)));
    meta.annot_ids.extend(new_notes);
    // Other readers' notes kept in place are read from the file again.
    let kept: Vec<Annotation> = kept
        .into_iter()
        .filter_map(|a| match a {
            Annotation::Note(n) if n.source.is_some_and(|[num, gen]| foreign.contains(&(num, gen as u16))) => None,
            Annotation::Note(mut n) => {
                n.source = None;
                Some(Annotation::Note(n))
            }
            a => Some(a),
        })
        .collect();
    let mut by_page: BTreeMap<u32, Vec<Annotation>> = BTreeMap::new();
    for a in &kept {
        by_page.entry(a.page()).or_default().push(a.clone());
    }
    let mut stream_ids = HashMap::new();
    for (page, anns) in &by_page {
        let id = *pages.get(page).ok_or_else(|| format!("page {page} not found in document"))?;
        flatten::inline_resources(&mut doc, id)?;
        if let Some(sid) = writer::write_annotations_for_page(&mut doc, id, anns, None)? {
            stream_ids.insert(*page, [sid.0, sid.1 as u32]);
        }
    }
    meta.annotations = kept;
    meta.stream_ids = stream_ids;
    if meta.annotations.is_empty() {
        let cat = writer::catalog_id(&doc)?;
        if let Ok(Object::Dictionary(c)) = doc.get_object_mut(cat) {
            c.remove(b"CCAnnot");
        }
    } else {
        writer::save_meta(&mut doc, &meta)?;
    }

    let out = PathBuf::from(output_path);
    let tmp = out.with_extension("pdf-rider-redact.tmp");
    let written = flatten::save_flattened(&mut doc, &tmp).and_then(|_| {
        let saved = Document::load(&tmp).map_err(|e| format!("REDACT_UNSAFE: the redacted copy cannot be read back ({e})"))?;
        if saved.get_pages().len() != pages.len() {
            return Err(format!("REDACT_UNSAFE: the redacted copy has {} pages instead of {}", saved.get_pages().len(), pages.len()));
        }
        let left = redact::glyphs_left_under(&saved, marks);
        if left > 0 {
            return Err(format!("REDACT_UNSAFE: {left} characters are still under the marks"));
        }
        std::fs::rename(&tmp, &out).map_err(|e| e.to_string())
    });
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::models::{InkAnnotation, MarkupAnnotation, MarkupStyle, RectAnnotation, RgbColor, TextAlignment, TextAnnotation};
    use crate::pdf::protect;
    use lopdf::{dictionary, Stream};

    fn tmp(name: &str) -> String {
        std::env::temp_dir().join(format!("pdf-rider-redact-{name}-{}.pdf", std::process::id())).to_string_lossy().into_owned()
    }

    /// A one-page letter: "Name: Jean Dupont" at the top, "Kept line" below.
    fn letter(path: &str) {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding" });
        let content = doc.add_object(Stream::new(dictionary! {}, b"BT /F1 12 Tf 72 700 Td (Name: Jean Dupont) Tj 0 -40 Td (Kept line) Tj ET".to_vec()));
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Contents" => content, "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
        });
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
        let info = doc.add_object(dictionary! { "Title" => Object::string_literal("Letter to Jean Dupont") });
        let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", cat);
        doc.trailer.set("Info", info);
        doc.save(path).unwrap();
    }

    /// The mark over "Jean Dupont" ("Name: " is 38.7 pt wide at 12 pt; the space before it stays).
    fn over_the_name() -> Mark {
        Mark { page: 1, x: 110.0, y: 695.0, width: 80.0, height: 16.0 }
    }

    /// The file's bytes, its streams decoded, as text.
    fn all_of(path: &str) -> String {
        let mut s = String::from_utf8_lossy(&std::fs::read(path).unwrap()).into_owned();
        if let Ok(doc) = Document::load(path) {
            for o in doc.objects.values() {
                if let Object::Stream(st) = o {
                    s.push_str(&String::from_utf8_lossy(&st.decompressed_content().unwrap_or_default()));
                }
            }
        }
        s
    }

    fn text_ann(content: &str, x: f64, y: f64) -> Annotation {
        Annotation::Text(TextAnnotation {
            page: 1, x, y, width: 150.0, content: content.into(), color: RgbColor { r: 0, g: 0, b: 0 }, font_size: 12.0,
            bold: false, italic: false, underline: false, alignment: TextAlignment::Left, rotation: 0,
        })
    }

    /// Rust stage of the Redact end-to-end check (`npm run e2e:redact`):
    /// applies the requests the app made in e2e/redact.e2e.mjs
    /// (`apply.json`, `apply-raster.json` in `REDACT_DIR`) to the letter
    /// it had open, as the command does; the browser then opens the results.
    /// Ignored: it only runs when asked for.
    #[test]
    #[ignore]
    fn redact_e2e_fixtures() {
        use base64::Engine;
        let Ok(dir) = std::env::var("REDACT_DIR") else { return };
        let dir = std::path::PathBuf::from(dir);
        for spec in ["apply.json", "apply-raster.json"] {
            let a: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.join(spec)).unwrap()).unwrap();
            let p = |k: &str| dir.join(a[k].as_str().unwrap()).to_string_lossy().into_owned();
            let marks: Vec<Mark> = serde_json::from_value(a["marks"].clone()).unwrap();
            let raster: Vec<RasterPageArg> = serde_json::from_value(a["rasterPages"].clone()).unwrap();
            let raster: Vec<RasterPage> = raster
                .into_iter()
                .map(|r| RasterPage {
                    page: r.page,
                    jpeg: base64::engine::general_purpose::STANDARD.decode(r.jpeg.as_bytes()).unwrap(),
                    width: r.width,
                    height: r.height,
                    bbox: r.bbox,
                })
                .collect();
            let terms: Vec<String> = serde_json::from_value(a["terms"].clone()).unwrap();
            let report = apply_redactions_plain(&p("inputPath"), &p("outputPath"), &marks, vec![], a["rotationDelta"].as_i64().unwrap(), &[], &raster, &terms).unwrap();
            println!("{spec}: {report:?}");
        }
    }

    #[test]
    fn notes_are_redacted_like_the_rest_and_stay_notes() {
        use crate::pdf::models::NoteAnnotation;
        let (input, display, out) = (tmp("notes-in"), tmp("notes-display"), tmp("notes-out"));
        letter(&input);
        // Another reader's note, away from the mark, that names him.
        let mut doc = Document::load(&input).unwrap();
        let page_id = *doc.get_pages().get(&1).unwrap();
        let popup = doc.new_object_id();
        let theirs = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Text",
            "Rect" => vec![400.into(), 400.into(), 424.into(), 424.into()],
            "Contents" => Object::string_literal("Call Jean Dupont"),
            "T" => Object::string_literal("Ana"),
            "Popup" => popup,
        });
        doc.objects.insert(popup, Object::Dictionary(dictionary! { "Type" => "Annot", "Subtype" => "Popup", "Parent" => theirs, "Rect" => vec![424.into(), 300.into(), 600.into(), 424.into()] }));
        doc.get_object_mut(page_id).unwrap().as_dict_mut().unwrap().set("Annots", vec![Object::Reference(theirs), Object::Reference(popup)]);
        doc.save(&input).unwrap();
        // As the app redacts: from the display copy, which hides every note.
        assert!(crate::commands::pdf::strip_annotation_streams(input.clone(), display.clone()).unwrap());
        let mut anns = crate::commands::pdf::read_annotations(input.clone()).unwrap();
        let note = |x: f64, y: f64, contents: &str| Annotation::Note(NoteAnnotation {
            page: 1, x, y, width: 20.0, height: 20.0, color: RgbColor { r: 242, g: 194, b: 0 }, contents: contents.into(),
            open: false, source: None, author: None, modified: Some("2026-12-17T14:03:00.000Z".into()),
        });
        anns.push(note(300.0, 300.0, "Ask Jean Dupont"));
        anns.push(note(120.0, 697.0, "Under the mark"));

        apply_redactions_plain(&display, &out, &[over_the_name()], anns, 0, &[], &[], &["Jean Dupont".into()]).unwrap();

        assert!(!all_of(&out).contains("Dupont"), "not in any note either");
        let doc = Document::load(&out).unwrap();
        let page = doc.get_dictionary(*doc.get_pages().get(&1).unwrap()).unwrap();
        let texts: Vec<lopdf::Dictionary> = page.get(b"Annots").map(|a| a.as_array().unwrap().clone()).unwrap_or_default().iter()
            .filter_map(|o| doc.get_dictionary(o.as_reference().unwrap()).ok().cloned())
            .filter(|d| d.get(b"Subtype").unwrap().as_name().unwrap() == b"Text")
            .collect();
        let contents: Vec<String> = texts.iter().map(|d| writer::pdf_text_to_string(d.get(b"Contents").unwrap().as_str().unwrap()).unwrap()).collect();
        assert_eq!(texts.len(), 2, "theirs and ours away from the mark, as standard notes: {contents:?}");
        assert!(contents.iter().any(|c| c.starts_with("Call")) && contents.iter().any(|c| c.starts_with("Ask")), "{contents:?}");
        assert!(texts.iter().any(|d| d.get(b"T").is_ok_and(|t| t.as_str().unwrap() == b"Ana")), "theirs keeps its author");
        let back = crate::commands::pdf::read_annotations(out.clone()).unwrap();
        let notes: Vec<&NoteAnnotation> = back.iter().filter_map(|a| if let Annotation::Note(n) = a { Some(n) } else { None }).collect();
        assert_eq!(notes.len(), 2, "each shown once on reopening: {notes:?}");
        for p in [input, display, out] {
            let _ = std::fs::remove_file(p);
        }
    }

    #[test]
    fn the_copy_has_no_earlier_revision_and_the_original_is_untouched() {
        let (input, saved, out) = (tmp("hist-in"), tmp("hist-saved"), tmp("hist-out"));
        letter(&input);
        // A PDF Rider save appends an incremental update: the name stays in the first revision.
        crate::commands::pdf::save_annotated_pdf_plain(input.clone(), saved.clone(), vec![text_ann("note", 300.0, 300.0)], 0, vec![]).unwrap();
        assert!(all_of(&saved).contains("Jean Dupont"));
        let before = std::fs::read(&saved).unwrap();

        let report = apply_redactions_plain(&saved, &out, &[over_the_name()], vec![], 0, &[], &[], &["Jean Dupont".into()]).unwrap();
        assert_eq!(report.glyphs, "Jean Dupont".len());
        let all = all_of(&out);
        assert!(!all.contains("Jean Dupont") && !all.contains("Dupont"), "nowhere in the copy, no earlier revision either");
        assert!(all.contains("Kept line"));
        assert_eq!(std::fs::read(&saved).unwrap(), before, "the source is not changed");
        let doc = Document::load(&out).unwrap();
        assert!(!doc.extract_text(&[1]).unwrap().contains("Dupont"));
        for p in [input, saved, out] {
            let _ = std::fs::remove_file(p);
        }
    }

    #[test]
    fn pdf_rider_annotations_under_a_mark_go_and_the_others_stay_editable() {
        let (input, out) = (tmp("ann-in"), tmp("ann-out"));
        letter(&input);
        let under = text_ann("TOPSECRET", 110.0, 700.0);
        let rect = Annotation::Rect(RectAnnotation { page: 1, x: 300.0, y: 300.0, width: 50.0, height: 20.0, color: RgbColor { r: 255, g: 0, b: 0 }, stroke_width: 2.0 });
        apply_redactions_plain(&input, &out, &[over_the_name()], vec![under, rect], 0, &[], &[], &[]).unwrap();
        assert!(!all_of(&out).contains("TOPSECRET"), "neither drawn nor in PDF Rider's annotation data");
        let left = writer::load_meta(&Document::load(&out).unwrap()).annotations;
        assert_eq!(left.len(), 1);
        assert!(matches!(left[0], Annotation::Rect(_)), "the rectangle away from the mark stays editable");
        for p in [input, out] {
            let _ = std::fs::remove_file(p);
        }
    }

    #[test]
    fn the_marked_words_leave_pdf_rider_notes_kept_elsewhere_too() {
        let (input, out) = (tmp("note-in"), tmp("note-out"));
        letter(&input);
        let note = text_ann("Call Dupont back", 300.0, 300.0);
        apply_redactions_plain(&input, &out, &[over_the_name()], vec![note], 0, &[], &[], &["Jean Dupont".into(), "Dupont".into()]).unwrap();
        assert!(!all_of(&out).contains("Dupont"), "neither drawn nor in PDF Rider's annotation data");
        let left = writer::load_meta(&Document::load(&out).unwrap()).annotations;
        assert!(matches!(&left[..], [Annotation::Text(t)] if t.content == "Call  back"), "{left:?}");
        for p in [input, out] {
            let _ = std::fs::remove_file(p);
        }
    }

    #[test]
    fn a_highlight_under_a_mark_goes_and_one_elsewhere_stays() {
        let (input, out) = (tmp("markup-in"), tmp("markup-out"));
        letter(&input);
        let highlight = |x: f64, y: f64| Annotation::Markup(MarkupAnnotation {
            page: 1, x, y, width: 60.0, height: 14.0, color: RgbColor { r: 255, g: 230, b: 0 }, style: MarkupStyle::Highlight,
            quads: vec![[x, y + 14.0, x + 60.0, y + 14.0, x, y, x + 60.0, y]],
        });
        apply_redactions_plain(&input, &out, &[over_the_name()], vec![highlight(120.0, 697.0), highlight(72.0, 400.0)], 0, &[], &[], &[]).unwrap();
        let left = writer::load_meta(&Document::load(&out).unwrap()).annotations;
        assert!(matches!(&left[..], [Annotation::Markup(m)] if m.y == 400.0), "{left:?}");
        for p in [input, out] {
            let _ = std::fs::remove_file(p);
        }
    }

    #[test]
    fn a_drawing_reaching_a_mark_goes_and_one_elsewhere_stays() {
        let (input, out) = (tmp("ink-in"), tmp("ink-out"));
        letter(&input);
        // The first stroke ends 2 pt below the mark (which starts at y = 695): its 4 pt pen reaches it.
        let ink = |x: f64, y: f64| Annotation::Ink(InkAnnotation {
            page: 1, x, y, width: 50.0, height: 0.0, color: RgbColor { r: 0, g: 0, b: 255 }, stroke_width: 4.0,
            strokes: vec![vec![x, y, x + 50.0, y]], pressures: Some(vec![vec![1.0, 1.0]]), nib: None,
        });
        apply_redactions_plain(&input, &out, &[over_the_name()], vec![ink(120.0, 693.0), ink(72.0, 400.0)], 0, &[], &[], &[]).unwrap();
        let left = writer::load_meta(&Document::load(&out).unwrap()).annotations;
        assert!(matches!(&left[..], [Annotation::Ink(k)] if k.y == 400.0), "{left:?}");
        for p in [input, out] {
            let _ = std::fs::remove_file(p);
        }
    }

    #[test]
    fn a_protected_document_stays_protected() {
        let (plain, protected, unlocked, out) = (tmp("lock-plain"), tmp("lock-protected"), tmp("lock-unlocked"), tmp("lock-out"));
        letter(&plain);
        protect::protect(Path::new(&plain), Path::new(&protected), "pw", "").unwrap();
        protect::unlock(Path::new(&protected), "pw", Path::new(&unlocked)).unwrap();
        let lock = Lock { source: protected.clone(), password: "pw".into() };
        with_lock(Path::new(&out), Some(&lock), |dest| {
            apply_redactions_plain(&unlocked, &dest.to_string_lossy(), &[over_the_name()], vec![], 0, &[], &[], &[])
        })
        .unwrap();
        assert!(protect::lock_info(Path::new(&out)).unwrap().needs_password, "the copy needs the password");
        let check = tmp("lock-check");
        protect::unlock(Path::new(&out), "pw", Path::new(&check)).unwrap();
        let doc = Document::load(&check).unwrap();
        let t = doc.extract_text(&[1]).unwrap();
        assert!(t.contains("Kept line") && !t.contains("Dupont"), "{t:?}");
        for p in [plain, protected, unlocked, out, check] {
            let _ = std::fs::remove_file(p);
        }
    }

    #[test]
    fn the_plan_names_the_pages_to_save_as_pictures() {
        let input = tmp("plan-in");
        letter(&input);
        assert!(redaction_plan_plain(&input, &[over_the_name()]).unwrap().is_empty());
        let _ = std::fs::remove_file(input);
    }

    #[test]
    fn nothing_is_written_when_a_page_needs_a_picture_it_was_not_given() {
        let (input, out) = (tmp("need-in"), tmp("need-out"));
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "TrueType", "BaseFont" => "Calibri" });
        let content = doc.add_object(Stream::new(dictionary! {}, b"BT /F1 12 Tf 72 700 Td (Unmeasured) Tj ET".to_vec()));
        let page = doc.add_object(dictionary! { "Type" => "Page", "Parent" => pages_id, "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()], "Contents" => content, "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } } });
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
        let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", cat);
        doc.save(&input).unwrap();
        let m = Mark { page: 1, x: 60.0, y: 690.0, width: 100.0, height: 30.0 };
        assert_eq!(redaction_plan_plain(&input, std::slice::from_ref(&m)).unwrap(), vec![NeedsImage { page: 1, reason: "font".into() }]);
        let err = apply_redactions_plain(&input, &out, &[m], vec![], 0, &[], &[], &[]).unwrap_err();
        assert!(err.contains("REDACT_NEEDS_IMAGE:1"), "{err}");
        assert!(!Path::new(&out).exists(), "no file written");
        let _ = std::fs::remove_file(input);
    }
}
