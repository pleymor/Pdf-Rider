use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use lopdf::{Document, IncrementalDocument, Object, ObjectId};
use serde::{Deserialize, Serialize};

use crate::pdf::protect::{with_lock, with_lock_dir, Lock};
use crate::pdf::{
    ink, note,
    load::{load_document, load_incremental},
    markup,
    models::{Annotation, NoteAnnotation},
    text_edit::{self, PageText, TextEdit},
    writer,
    writer::FormFieldValue,
};

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PageOperation {
    pub page: u32,
    pub rotation: i64,
    pub delete: bool,
}

/// Returns the total number of pages in the given PDF file.
#[tauri::command]
pub fn get_page_count(file_path: String) -> Result<u32, String> {
    let doc = load_document(&file_path).map_err(|e| e.to_string())?;
    Ok(doc.get_pages().len() as u32)
}

/// Whether two paths name the same existing file.
fn same_file(a: &str, b: &str) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// `save_edited_pdf_plain` without text edits (what the tests save with).
#[cfg(test)]
pub fn save_annotated_pdf_plain(
    input_path: String,
    output_path: String,
    annotations: Vec<Annotation>,
    rotation_delta: i64,
    form_fields: Vec<FormFieldValue>,
) -> Result<(), String> {
    save_edited_pdf_plain(input_path, output_path, annotations, rotation_delta, form_fields, vec![])
}

/// The content streams that hold PDF Rider's burned annotations: not page text.
fn annotation_stream_ids(meta: &writer::AnnotationMeta) -> HashSet<ObjectId> {
    meta.stream_ids.values().map(|arr| (arr[0], arr[1] as u16)).collect()
}

/// Burns `annotations` into the PDF content streams (visible in all viewers)
/// and also stores them as editable JSON metadata so they can be re-loaded.
///
/// On re-save, existing annotation streams are updated in-place rather than
/// appended, so repeated saves never accumulate stale burn layers.
///
/// `text_edits` are applied to the page content first (#66): the edited runs'
/// old text is removed from the content streams and the new text shown in its
/// place (see `pdf::text_edit`).
pub fn save_edited_pdf_plain(
    input_path: String,
    output_path: String,
    annotations: Vec<Annotation>,
    rotation_delta: i64,
    form_fields: Vec<FormFieldValue>,
    text_edits: Vec<TextEdit>,
) -> Result<(), String> {
    // Fast-path: nothing to apply → byte-perfect copy. Avoids any PDF rewrite.
    if annotations.is_empty() && rotation_delta == 0 && form_fields.is_empty() && text_edits.is_empty() {
        let prev_meta_empty = load_document(&input_path)
            .map(|d| {
                let m = writer::load_meta(&d);
                // Other readers' notes, all deleted here: taken off below.
                m.annotations.is_empty() && m.stream_ids.is_empty() && m.annot_ids.is_empty() && !has_notes(&d)
            })
            .unwrap_or(true);
        if prev_meta_empty {
            // Saved over itself: already as it should be (and Windows refuses
            // to copy a file onto itself).
            if !same_file(&input_path, &output_path) {
                std::fs::copy(&input_path, &output_path).map_err(|e| e.to_string())?;
            }
            return Ok(());
        }
    }

    // We MUST go through `IncrementalDocument` rather than `Document::load +
    // Document::save`. The full-rewrite save in lopdf 0.39 drops streams and
    // loses indirect /Length objects on PDFs that use object streams (iLovePDF
    // / Acrobat output), producing files whose content streams render as
    // garbage. The incremental path preserves the input bytes verbatim and
    // only appends our modifications.
    let mut inc = load_incremental(&input_path).map_err(|e| e.to_string())?;

    // Apply rotation to every page's Rotate entry before burning annotations.
    if rotation_delta != 0 {
        let page_ids: Vec<ObjectId> = inc
            .get_prev_documents()
            .get_pages()
            .values()
            .copied()
            .collect();
        for page_id in page_ids {
            // Inherited or indirect /Rotate included (a scan's 270 must not become the delta alone).
            let current = writer::page_rotation(inc.get_prev_documents(), page_id);
            inc.opt_clone_object_to_new_document(page_id)
                .map_err(|e| e.to_string())?;
            if let Ok(Object::Dictionary(dict)) = inc.new_document.get_object_mut(page_id) {
                let new_rotate = (current + rotation_delta).rem_euclid(360);
                dict.set(b"Rotate", Object::Integer(new_rotate));
            }
        }
    }

    let mut meta = writer::load_meta(inc.get_prev_documents());

    // Text edits change the page content before the annotations are burned
    // in after it (their own streams stay separate entries).
    if !text_edits.is_empty() {
        text_edit::apply_text_edits(&mut inc, &text_edits, &annotation_stream_ids(&meta))?;
    }

    // Group annotations by page
    let mut by_page: HashMap<u32, Vec<Annotation>> = HashMap::new();
    for ann in &annotations {
        by_page.entry(ann.page()).or_default().push(ann.clone());
    }

    let pages = inc.get_prev_documents().get_pages();
    let mut new_stream_ids: HashMap<u32, [u32; 2]> = HashMap::new();

    // Write (or update) annotation streams for each page that has annotations.
    // Page + existing stream must be cloned into new_document before the helper
    // mutates them, otherwise get_object_mut would miss them.
    for (&page_num, anns) in &by_page {
        let page_id = pages
            .get(&page_num)
            .copied()
            .ok_or_else(|| format!("page {page_num} not found in document"))?;

        let existing = meta.stream_ids.get(&page_num).map(|arr| (arr[0], arr[1] as u16));

        inc.opt_clone_object_to_new_document(page_id)
            .map_err(|e| e.to_string())?;
        inline_page_resources(&mut inc, page_id)?;
        if let Some(sid) = existing {
            inc.opt_clone_object_to_new_document(sid)
                .map_err(|e| e.to_string())?;
        }

        if let Some(sid) =
            writer::write_annotations_for_page(&mut inc.new_document, page_id, anns, existing)?
        {
            new_stream_ids.insert(page_num, [sid.0, sid.1 as u32]);
        }
    }

    // For pages that previously had annotations but now have none, empty their streams.
    for (&page_num, arr) in &meta.stream_ids {
        if !by_page.contains_key(&page_num) {
            let sid = (arr[0], arr[1] as u16);
            inc.opt_clone_object_to_new_document(sid)
                .map_err(|e| e.to_string())?;
            if let Ok(Object::Stream(s)) = inc.new_document.get_object_mut(sid) {
                s.set_plain_content(vec![]);
            }
        }
    }

    // Text markup and drawings: standard PDF annotations, replaced on every
    // save (the ones of other readers stay).
    let old_markup = meta.markup_ids();
    if !old_markup.is_empty() {
        for &page_id in pages.values() {
            if markup::page_holds_any(inc.get_prev_documents(), page_id, &old_markup) {
                inc.opt_clone_object_to_new_document(page_id).map_err(|e| e.to_string())?;
                inline_page_annots(&mut inc, page_id)?;
                markup::remove_annotations(&mut inc.new_document, page_id, &old_markup)?;
            }
        }
    }
    // Other readers' notes: kept as they are, changed in place (their
    // author, dates and replies stay), or taken off with their popup when
    // deleted in PDF Rider.
    let kept = note::kept_foreign_notes(inc.get_prev_documents(), &annotations, &old_markup);
    let (gone, changed, put_back) = {
        let prev = inc.get_prev_documents();
        let gone: Vec<(ObjectId, HashSet<ObjectId>)> = pages
            .values()
            .map(|&page_id| (page_id, note::foreign_notes_gone(prev, page_id, &old_markup, &kept)))
            .filter(|(_, ids)| !ids.is_empty())
            .collect();
        let changed: Vec<(ObjectId, Option<ObjectId>, NoteAnnotation)> = kept
            .iter()
            .filter(|(id, n)| note::read_note(prev, **id, n.page).as_ref() != Some(*n))
            .map(|(id, n)| (*id, note::popup_of(prev, *id), (*n).clone()))
            .collect();
        (gone, changed, note::notes_off_their_page(prev, &pages, &kept))
    };
    for (page_id, ids) in gone {
        inc.opt_clone_object_to_new_document(page_id).map_err(|e| e.to_string())?;
        inline_page_annots(&mut inc, page_id)?;
        markup::remove_annotations(&mut inc.new_document, page_id, &ids)?;
    }
    for (id, popup, n) in changed {
        inc.opt_clone_object_to_new_document(id).map_err(|e| e.to_string())?;
        if let Some(p) = popup {
            inc.opt_clone_object_to_new_document(p).map_err(|e| e.to_string())?;
        }
        note::update_note(&mut inc.new_document, id, &n)?;
    }
    for (page_id, ids) in put_back {
        inc.opt_clone_object_to_new_document(page_id).map_err(|e| e.to_string())?;
        inline_page_annots(&mut inc, page_id)?;
        for id in ids {
            markup::append_annot(&mut inc.new_document, page_id, id)?;
        }
    }
    let kept: HashSet<ObjectId> = kept.into_keys().collect();

    let mut annot_ids = Vec::new();
    for ann in &annotations {
        if !note::is_pdf_annotation(ann, &kept) {
            continue;
        }
        let page_id = pages
            .get(&ann.page())
            .copied()
            .ok_or_else(|| format!("page {} not found in document", ann.page()))?;
        inc.opt_clone_object_to_new_document(page_id).map_err(|e| e.to_string())?;
        inline_page_annots(&mut inc, page_id)?;
        let id = match ann {
            Annotation::Markup(m) => markup::add_markup_annotation(&mut inc.new_document, page_id, m)?,
            Annotation::Ink(d) => ink::add_ink_annotation(&mut inc.new_document, page_id, d)?,
            Annotation::Note(n) => note::add_note_annotation(&mut inc.new_document, page_id, n)?,
            _ => unreachable!(),
        };
        annot_ids.push([id.0, id.1 as u32]);
    }

    // PDF Rider's own: other readers' notes are read from the file again.
    meta.annotations = own_annotations(annotations, &kept);
    meta.stream_ids = new_stream_ids;
    meta.annot_ids = annot_ids;

    // Catalog must live in new_document for save_meta (CCAnnot) and
    // write_form_fields (AcroForm) to mutate it.
    let cat_id = inc
        .get_prev_documents()
        .trailer
        .get(b"Root")
        .and_then(Object::as_reference)
        .map_err(|e| format!("No catalog: {e}"))?;
    inc.opt_clone_object_to_new_document(cat_id)
        .map_err(|e| e.to_string())?;
    writer::save_meta(&mut inc.new_document, &meta)?;

    if !form_fields.is_empty() {
        clone_acroform_tree(&mut inc, cat_id).map_err(|e| e.to_string())?;
        writer::write_form_fields(&mut inc.new_document, &form_fields)?;
    }

    if text_edits.is_empty() {
        inc.save(&output_path).map_err(|e| e.to_string())?;
        return Ok(());
    }
    // An incremental save keeps the original bytes as the file's first
    // revision, and the replaced content stream as an object nothing refers
    // to: the old text could still be read from the copy. With text edits the
    // copy is a complete new file instead, without that history or those
    // objects (a protected copy is then encrypted from it, see `with_lock`).
    let out = PathBuf::from(&output_path);
    let stage = out.with_extension("pdf-rider-edit.tmp");
    let result = inc.save(&stage).map_err(|e| e.to_string()).and_then(|_| rewrite_complete(&stage, &out));
    let _ = std::fs::remove_file(&stage);
    result
}

/// Rewrites the PDF at `from` into `to` as a complete new file: one revision,
/// unreferenced objects dropped. Checked like a flattened copy (a full rewrite
/// with lopdf 0.39 has damaged some Acrobat / iLovePDF files): if a page would
/// lose its content, nothing is written and the error says TEXT_EDIT_UNSAFE.
fn rewrite_complete(from: &Path, to: &Path) -> Result<(), String> {
    let mut doc = load_document(from).map_err(|e| e.to_string())?;
    let originals = page_contents_to_keep(&doc);
    let tmp = to.with_extension("pdf-rider-rewrite.tmp");
    crate::pdf::flatten::save_flattened(&mut doc, &tmp)?;
    if let Err(e) = verify_pages_kept(&tmp, &originals, "TEXT_EDIT_UNSAFE") {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    std::fs::rename(&tmp, to).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// Writes a flattened copy of `input_path` to `output_path`: annotations and
/// filled form fields become part of the page content and can no longer be
/// edited (see `pdf::flatten`). The copy is a complete new file, without the
/// incremental history in which the annotations were still editable.
///
/// A full rewrite with lopdf 0.39 has corrupted some Acrobat / iLovePDF files
/// before (see `save_annotated_pdf`), so the copy is checked before it is
/// kept: every page must still hold its original content. Otherwise nothing
/// is written and an error says why. The source file is never modified.
pub fn flatten_pdf_plain(
    input_path: String,
    output_path: String,
    annotations: Vec<Annotation>,
    rotation_delta: i64,
    form_fields: Vec<FormFieldValue>,
) -> Result<(), String> {
    let mut doc = load_document(&input_path).map_err(|e| e.to_string())?;
    let originals = page_contents_to_keep(&doc);

    crate::pdf::flatten::flatten_document(&mut doc, &annotations, rotation_delta, &form_fields)?;

    let out = std::path::PathBuf::from(&output_path);
    let tmp = out.with_extension("pdf-rider-flatten.tmp");
    crate::pdf::flatten::save_flattened(&mut doc, &tmp)?;
    if let Err(e) = verify_pages_kept(&tmp, &originals, "FLATTEN_UNSAFE") {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    std::fs::rename(&tmp, &out).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// Each page's own content streams, decoded: everything but PDF Rider's
/// annotation burn streams, which flattening redraws from the current list.
fn page_contents_to_keep(doc: &Document) -> Vec<(u32, Vec<Vec<u8>>)> {
    let burn: HashSet<ObjectId> = writer::load_meta(doc)
        .stream_ids
        .values()
        .map(|a| (a[0], a[1] as u16))
        .collect();
    doc.get_pages()
        .into_iter()
        .map(|(n, page_id)| {
            let streams = doc
                .get_page_contents(page_id)
                .into_iter()
                .filter(|id| !burn.contains(id))
                .filter_map(|id| doc.get_object(id).ok().and_then(|o| o.as_stream().ok()))
                .map(|s| s.decompressed_content().unwrap_or_else(|_| s.content.clone()))
                .collect();
            (n, streams)
        })
        .collect()
}

/// Every page of the file at `path` must still contain each of its original
/// content streams; otherwise an error starting with `code`.
fn verify_pages_kept(path: &std::path::Path, originals: &[(u32, Vec<Vec<u8>>)], code: &str) -> Result<(), String> {
    let saved = Document::load(path).map_err(|e| format!("{code}: the new copy cannot be read back ({e})"))?;
    let pages = saved.get_pages();
    if pages.len() != originals.len() {
        return Err(format!("{code}: the new copy has {} pages instead of {}", pages.len(), originals.len()));
    }
    for (n, streams) in originals {
        let content = pages.get(n).and_then(|id| saved.get_page_content(*id).ok()).unwrap_or_default();
        for original in streams {
            let s = original.iter().position(|b| !b.is_ascii_whitespace()).unwrap_or(original.len());
            let e = original.iter().rposition(|b| !b.is_ascii_whitespace()).map_or(s, |e| e + 1);
            let trimmed = &original[s..e];
            if !trimmed.is_empty() && !content.windows(trimmed.len()).any(|w| w == trimmed) {
                return Err(format!("{code}: page {n} would lose its content in the new copy"));
            }
        }
    }
    Ok(())
}

/// `write_annotations_for_page`'s `add_font_to_page` / `add_xobject_to_page`
/// helpers assume `/Resources` (and its `/Font`, `/XObject` sub-dicts) live
/// inline on the page. Real-world PDFs frequently use indirect references
/// instead (e.g. `/Resources 100 0 R`), causing them to bail with
/// "Resources is not an inline dict".
///
/// We materialise the referenced dictionaries onto the page in `new_document`
/// (page already cloned by the caller) by cloning their contents from
/// `prev_documents`. The originals stay untouched, so any other page that
/// shared them keeps working.
fn inline_page_resources(
    inc: &mut IncrementalDocument,
    page_id: ObjectId,
) -> Result<(), String> {
    // Step 1: inline /Resources itself if it's a reference.
    let resources_ref: Option<ObjectId> = {
        let dict = inc
            .new_document
            .get_object(page_id)
            .and_then(Object::as_dict)
            .map_err(|e| e.to_string())?;
        match dict.get(b"Resources") {
            Ok(Object::Reference(id)) => Some(*id),
            _ => None,
        }
    };
    if let Some(res_id) = resources_ref {
        let clone = inc
            .get_prev_documents()
            .get_object(res_id)
            .map_err(|e| e.to_string())?
            .clone();
        let page = inc
            .new_document
            .get_object_mut(page_id)
            .and_then(Object::as_dict_mut)
            .map_err(|e| e.to_string())?;
        page.set(b"Resources", clone);
    }

    // Step 2: inline /Resources/Font and /Resources/XObject if either is a reference.
    let (font_ref, xobj_ref): (Option<ObjectId>, Option<ObjectId>) = {
        let dict = inc
            .new_document
            .get_object(page_id)
            .and_then(Object::as_dict)
            .map_err(|e| e.to_string())?;
        let res = match dict.get(b"Resources") {
            Ok(Object::Dictionary(d)) => d,
            _ => return Ok(()),
        };
        let f = match res.get(b"Font") {
            Ok(Object::Reference(id)) => Some(*id),
            _ => None,
        };
        let x = match res.get(b"XObject") {
            Ok(Object::Reference(id)) => Some(*id),
            _ => None,
        };
        (f, x)
    };
    for (key, maybe_ref) in [(&b"Font"[..], font_ref), (&b"XObject"[..], xobj_ref)] {
        let Some(sub_id) = maybe_ref else { continue };
        let clone = inc
            .get_prev_documents()
            .get_object(sub_id)
            .map_err(|e| e.to_string())?
            .clone();
        let page = inc
            .new_document
            .get_object_mut(page_id)
            .and_then(Object::as_dict_mut)
            .map_err(|e| e.to_string())?;
        if let Ok(Object::Dictionary(res)) = page.get_mut(b"Resources") {
            res.set(key.to_vec(), clone);
        }
    }
    Ok(())
}

/// Makes the page's /Annots (page already cloned into `new_document`) an
/// inline array there, when it is a reference: the markup helpers edit it in
/// place, and the original array stays as it was for the earlier revision.
fn inline_page_annots(inc: &mut IncrementalDocument, page_id: ObjectId) -> Result<(), String> {
    let annots_ref = match inc.new_document.get_object(page_id).and_then(Object::as_dict) {
        Ok(d) => match d.get(b"Annots") {
            Ok(Object::Reference(id)) => *id,
            _ => return Ok(()),
        },
        Err(e) => return Err(e.to_string()),
    };
    let arr = inc
        .new_document
        .get_object(annots_ref)
        .or_else(|_| inc.get_prev_documents().get_object(annots_ref))
        .and_then(Object::as_array)
        .cloned()
        .unwrap_or_default();
    inc.new_document
        .get_object_mut(page_id)
        .and_then(Object::as_dict_mut)
        .map_err(|e| e.to_string())?
        .set("Annots", Object::Array(arr));
    Ok(())
}

/// Pre-clone every `/AcroForm` field dict so `write_form_fields` can `get_object_mut`
/// freely on `inc.new_document` without crossing back into `prev_documents`.
fn clone_acroform_tree(inc: &mut IncrementalDocument, cat_id: ObjectId) -> lopdf::Result<()> {
    let acroform_id = {
        let dict = inc.get_prev_documents().get_object(cat_id).and_then(Object::as_dict)?;
        match dict.get(b"AcroForm") {
            Ok(Object::Reference(id)) => *id,
            // Inline AcroForm dict: write_form_fields will promote it itself once the
            // catalog is in new_document.
            _ => return Ok(()),
        }
    };
    inc.opt_clone_object_to_new_document(acroform_id)?;

    let field_refs: Vec<ObjectId> = {
        let dict = inc
            .get_prev_documents()
            .get_object(acroform_id)
            .and_then(Object::as_dict)?;
        match dict.get(b"Fields") {
            Ok(Object::Array(arr)) => arr.iter().filter_map(|o| o.as_reference().ok()).collect(),
            _ => return Ok(()),
        }
    };

    let mut stack: Vec<ObjectId> = field_refs;
    let mut seen: HashSet<ObjectId> = HashSet::new();
    while let Some(field_id) = stack.pop() {
        if !seen.insert(field_id) {
            continue;
        }
        inc.opt_clone_object_to_new_document(field_id)?;
        let kids_refs: Vec<ObjectId> = inc
            .get_prev_documents()
            .get_object(field_id)
            .and_then(Object::as_dict)
            .ok()
            .and_then(|d| d.get(b"Kids").ok())
            .and_then(|o| match o {
                Object::Array(arr) => Some(arr.iter().filter_map(|o| o.as_reference().ok()).collect()),
                _ => None,
            })
            .unwrap_or_default();
        for kid in kids_refs {
            stack.push(kid);
        }
    }
    Ok(())
}

/// Whether any page holds a note (/Text annotation).
fn has_notes(doc: &Document) -> bool {
    doc.get_pages().values().any(|&p| !note::foreign_note_ids(doc, p, &HashSet::new()).is_empty())
}

/// The annotations PDF Rider keeps in `CCAnnot`: all but other readers'
/// notes kept in place (a note whose object is gone becomes PDF Rider's).
fn own_annotations(annotations: Vec<Annotation>, kept: &HashSet<ObjectId>) -> Vec<Annotation> {
    annotations
        .into_iter()
        .filter_map(|a| match a {
            Annotation::Note(mut n) if n.source.is_some() => {
                let [num, gen] = n.source.unwrap_or_default();
                if kept.contains(&(num, gen as u16)) {
                    return None;
                }
                n.source = None;
                Some(Annotation::Note(n))
            }
            a => Some(a),
        })
        .collect()
}

/// Creates a copy of the PDF with annotation content streams emptied and
/// PDF Rider's text markup and ink annotations taken off the pages (the CCAnnot
/// metadata is preserved). Returns true if any streams were cleared.
/// Used to produce a "display" PDF that pdf.js can render without showing
/// burned annotation content — the overlay draws all annotations from memory.
#[tauri::command]
pub fn strip_annotation_streams(
    input_path: String,
    output_path: String,
) -> Result<bool, String> {
    let meta_empty = load_document(&input_path)
        .map(|d| {
            let m = writer::load_meta(&d);
            m.stream_ids.is_empty() && m.annot_ids.is_empty() && !has_notes(&d)
        })
        .unwrap_or(true);
    if meta_empty {
        // No burn streams to clear; just copy bytes verbatim and avoid lopdf's
        // corruption-prone full rewrite.
        std::fs::copy(&input_path, &output_path).map_err(|e| e.to_string())?;
        return Ok(false);
    }

    let mut inc = load_incremental(&input_path).map_err(|e| e.to_string())?;
    let meta = writer::load_meta(inc.get_prev_documents());
    for arr in meta.stream_ids.values() {
        let sid = (arr[0], arr[1] as u16);
        inc.opt_clone_object_to_new_document(sid)
            .map_err(|e| e.to_string())?;
        if let Ok(Object::Stream(s)) = inc.new_document.get_object_mut(sid) {
            s.set_plain_content(vec![]);
        }
    }
    // Text markup and drawings: drawn by the overlay too (other readers'
    // stay for pdf.js). Notes, everyone's: the overlay shows them.
    let ids = meta.markup_ids();
    let pages: Vec<ObjectId> = inc.get_prev_documents().get_pages().values().copied().collect();
    for page_id in pages {
        let prev = inc.get_prev_documents();
        let mut drop = note::notes_and_popups(prev, page_id);
        if markup::page_holds_any(prev, page_id, &ids) {
            drop.extend(ids.iter().copied());
        }
        if drop.is_empty() {
            continue;
        }
        inc.opt_clone_object_to_new_document(page_id).map_err(|e| e.to_string())?;
        inline_page_annots(&mut inc, page_id)?;
        markup::remove_annotations(&mut inc.new_document, page_id, &drop)?;
    }
    inc.save(&output_path).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Reads editable annotations from the PDF's `CCAnnot` catalog entry, and
/// the notes other readers made (with their object id: see `pdf::note`).
/// Returns an empty array if the file has none.
#[tauri::command]
pub fn read_annotations(file_path: String) -> Result<Vec<Annotation>, String> {
    let doc = load_document(&file_path).map_err(|e| e.to_string())?;
    let meta = writer::load_meta(&doc);
    let own = meta.markup_ids();
    let mut anns = meta.annotations;
    anns.extend(note::read_foreign_notes(&doc, &own).into_iter().map(Annotation::Note));
    Ok(anns)
}

/// Applies per-page rotation and deletion to a PDF, and a new page order when
/// `operations` list the pages in one (each page once; see `requested_order`).
///
/// Implementation notes
/// --------------------
/// We **MUST NOT** round-trip the document through `Document::load` + `save`.
/// lopdf 0.39's full-save path corrupts content streams on PDFs that use object
/// streams (`/ObjStm`) or indirect-reference `/Length` entries (typical of
/// iLovePDF/Acrobat output): some streams disappear, others lose their length
/// reference, and the resulting file renders as garbage in Chrome, Edge, and
/// pdf.js. Pure structural fixes (flattening the page tree, etc.) don't help —
/// the corruption is at the save layer.
///
/// Instead, we use `IncrementalDocument` which preserves the input bytes
/// verbatim and only appends an incremental update with the modified objects.
/// Page deletion in this model means: clone the deleted page's parent
/// `/Pages` dict into the new revision, drop the kid ref, decrement `/Count`,
/// walk up the parent chain decrementing each ancestor's `/Count`. Rotations
/// clone the leaf page dict and bump its `/Rotate`. The deleted page objects
/// stay in the original bytes but become unreferenced, so PDF viewers ignore
/// them. A new order rebuilds the root `/Pages` node with the kept pages in
/// that order instead (`apply_page_order`).
#[tauri::command]
pub fn modify_pages(
    input_path: String,
    output_path: String,
    operations: Vec<PageOperation>,
) -> Result<(), String> {
    let mut inc = load_incremental(&input_path).map_err(|e| e.to_string())?;

    let rotation_map: HashMap<u32, i64> = operations
        .iter()
        .filter(|op| !op.delete && op.rotation != 0)
        .map(|op| (op.page, op.rotation))
        .collect();

    let delete_set: HashSet<u32> = operations
        .iter()
        .filter(|op| op.delete)
        .map(|op| op.page)
        .collect();

    let pages = inc.get_prev_documents().get_pages();
    let new_order = requested_order(&operations, pages.len() as u32)?;

    // Rotations: clone the leaf, update /Rotate.
    for (&page_num, &rot_delta) in &rotation_map {
        let Some(&page_id) = pages.get(&page_num) else { continue };
        let current = writer::page_rotation(inc.get_prev_documents(), page_id);
        inc.opt_clone_object_to_new_document(page_id)
            .map_err(|e| e.to_string())?;
        if let Ok(Object::Dictionary(dict)) = inc.new_document.get_object_mut(page_id) {
            let new_rotate = (current + rot_delta).rem_euclid(360);
            dict.set(b"Rotate", Object::Integer(new_rotate));
        }
    }

    // A new order: the kept pages go straight under the root, in that order
    // (deleted ones are left out), and PDF Rider's annotations follow them.
    if let Some(order) = new_order {
        let kept: Vec<u32> = order.into_iter().filter(|p| !delete_set.contains(p)).collect();
        apply_page_order(&mut inc, &pages, &kept)?;
        let mut meta = writer::load_meta(inc.get_prev_documents());
        let new_number: HashMap<u32, u32> = kept.iter().enumerate().map(|(i, &p)| (p, i as u32 + 1)).collect();
        meta.annotations.retain(|ann| new_number.contains_key(&ann.page()));
        for ann in &mut meta.annotations {
            ann.set_page(new_number[&ann.page()]);
        }
        meta.stream_ids = std::mem::take(&mut meta.stream_ids)
            .into_iter()
            .filter_map(|(page, ids)| new_number.get(&page).map(|&n| (n, ids)))
            .collect();
        let cat_id = inc
            .get_prev_documents()
            .trailer
            .get(b"Root")
            .and_then(Object::as_reference)
            .map_err(|e| format!("No catalog: {e}"))?;
        inc.opt_clone_object_to_new_document(cat_id)
            .map_err(|e| e.to_string())?;
        writer::save_meta(&mut inc.new_document, &meta)?;
        inc.save(&output_path).map_err(|e| e.to_string())?;
        return Ok(());
    }

    // Deletions: drop the page from its parent's /Kids, then decrement /Count
    // up the chain. We do this per deleted page so multi-page deletes within
    // the same intermediate node accumulate correctly.
    for &page_num in &delete_set {
        let Some(&page_id) = pages.get(&page_num) else { continue };

        let direct_parent = inc
            .get_prev_documents()
            .get_object(page_id)
            .and_then(Object::as_dict)
            .and_then(|d| d.get(b"Parent"))
            .and_then(Object::as_reference)
            .map_err(|e| format!("page {page_num} has no /Parent: {e}"))?;

        inc.opt_clone_object_to_new_document(direct_parent)
            .map_err(|e| e.to_string())?;
        if let Ok(Object::Dictionary(dict)) = inc.new_document.get_object_mut(direct_parent) {
            if let Ok(Object::Array(kids)) = dict.get_mut(b"Kids") {
                kids.retain(|k| k.as_reference().ok() != Some(page_id));
            }
            let count = dict
                .get(b"Count")
                .and_then(Object::as_i64)
                .unwrap_or(0);
            dict.set(b"Count", Object::Integer(count - 1));
        }

        // Walk the rest of the parent chain decrementing /Count.
        let mut cursor = direct_parent;
        let mut depth = 0;
        loop {
            depth += 1;
            if depth > 64 {
                break;
            }
            let next = inc
                .get_prev_documents()
                .get_object(cursor)
                .and_then(Object::as_dict)
                .and_then(|d| d.get(b"Parent"))
                .and_then(Object::as_reference);
            let Ok(next_id) = next else { break };
            if next_id == cursor {
                break;
            }
            inc.opt_clone_object_to_new_document(next_id)
                .map_err(|e| e.to_string())?;
            if let Ok(Object::Dictionary(dict)) = inc.new_document.get_object_mut(next_id) {
                let count = dict
                    .get(b"Count")
                    .and_then(Object::as_i64)
                    .unwrap_or(0);
                dict.set(b"Count", Object::Integer(count - 1));
            }
            cursor = next_id;
        }
    }

    // Update CCAnnot metadata so editable annotations follow the page renumber.
    let mut meta = writer::load_meta(inc.get_prev_documents());
    if !delete_set.is_empty() {
        let sorted_deleted: Vec<u32> = {
            let mut v: Vec<u32> = delete_set.iter().copied().collect();
            v.sort();
            v
        };

        meta.annotations.retain(|ann| !delete_set.contains(&ann.page()));
        for ann in &mut meta.annotations {
            let old_page = ann.page();
            let shift = sorted_deleted.iter().filter(|&&d| d < old_page).count() as u32;
            ann.set_page(old_page - shift);
        }

        let old_ids = std::mem::take(&mut meta.stream_ids);
        for (page_num, ids) in old_ids {
            if delete_set.contains(&page_num) {
                continue;
            }
            let shift = sorted_deleted.iter().filter(|&&d| d < page_num).count() as u32;
            meta.stream_ids.insert(page_num - shift, ids);
        }
    }

    // save_meta needs the catalog in new_document so it can set /CCAnnot on it.
    let cat_id = inc
        .get_prev_documents()
        .trailer
        .get(b"Root")
        .and_then(Object::as_reference)
        .map_err(|e| format!("No catalog: {e}"))?;
    inc.opt_clone_object_to_new_document(cat_id)
        .map_err(|e| e.to_string())?;
    writer::save_meta(&mut inc.new_document, &meta)?;

    inc.save(&output_path).map_err(|e| e.to_string())?;
    Ok(())
}

/// The new page order asked for by `operations`: `None` when they list pages
/// in ascending order (the order stays), otherwise their order, which must
/// then name each of the `page_count` pages once.
fn requested_order(operations: &[PageOperation], page_count: u32) -> Result<Option<Vec<u32>>, String> {
    let listed: Vec<u32> = operations.iter().map(|op| op.page).collect();
    if listed.windows(2).all(|w| w[0] < w[1]) {
        return Ok(None);
    }
    let mut seen = HashSet::new();
    let complete = listed.len() as u32 == page_count
        && listed.iter().all(|&p| (1..=page_count).contains(&p) && seen.insert(p));
    if !complete {
        return Err(format!("The new page order must list each of the {page_count} pages once"));
    }
    Ok(Some(listed))
}

/// Attributes a page inherits from the /Pages nodes above it (PDF 32000-1, 7.7.3.4).
const INHERITABLE: [&[u8]; 4] = [b"Resources", b"MediaBox", b"CropBox", b"Rotate"];

/// Puts the pages `order` (old page numbers; any left out are dropped)
/// directly under the root /Pages node, in that order. Each page first takes
/// what it inherited from the nodes it leaves (resources, size, rotation), so
/// it looks the same. Links, bookmarks and form fields name pages by
/// reference, so they follow their pages; the page objects keep their
/// annotations. The old intermediate nodes stay in the file, unreferenced.
fn apply_page_order(
    inc: &mut IncrementalDocument,
    pages: &std::collections::BTreeMap<u32, ObjectId>,
    order: &[u32],
) -> Result<(), String> {
    let root = inc
        .get_prev_documents()
        .catalog()
        .and_then(|c| c.get(b"Pages"))
        .and_then(Object::as_reference)
        .map_err(|e| format!("No page tree: {e}"))?;
    let mut kids = Vec::with_capacity(order.len());
    for &page_num in order {
        let &page_id = pages.get(&page_num).ok_or_else(|| format!("No page {page_num}"))?;
        // What the page inherits, nearest node first.
        let mut inherited: Vec<(&[u8], Object)> = Vec::new();
        {
            let prev = inc.get_prev_documents();
            let parent_of = |id: ObjectId| prev.get_dictionary(id).ok()
                .and_then(|d| d.get(b"Parent").ok())
                .and_then(|o| o.as_reference().ok());
            let mut node = parent_of(page_id);
            for _ in 0..64 {
                let Some(id) = node else { break };
                let Ok(dict) = prev.get_dictionary(id) else { break };
                for key in INHERITABLE {
                    if let Ok(value) = dict.get(key) {
                        if !inherited.iter().any(|(k, _)| *k == key) {
                            inherited.push((key, value.clone()));
                        }
                    }
                }
                node = parent_of(id).filter(|&next| next != id);
            }
        }
        inc.opt_clone_object_to_new_document(page_id)
            .map_err(|e| e.to_string())?;
        let leaf = inc
            .new_document
            .get_object_mut(page_id)
            .and_then(Object::as_dict_mut)
            .map_err(|e| format!("page {page_num}: {e}"))?;
        for (key, value) in inherited {
            if !leaf.has(key) {
                leaf.set(key, value);
            }
        }
        leaf.set("Parent", Object::Reference(root));
        kids.push(Object::Reference(page_id));
    }
    inc.opt_clone_object_to_new_document(root)
        .map_err(|e| e.to_string())?;
    let node = inc
        .new_document
        .get_object_mut(root)
        .and_then(Object::as_dict_mut)
        .map_err(|e| format!("No page tree: {e}"))?;
    node.set("Count", Object::Integer(kids.len() as i64));
    node.set("Kids", Object::Array(kids));
    Ok(())
}

/// `flatten_pdf_plain`, from the document with `text_edits` applied (#66):
/// the edits are written to a staging copy first, which is then flattened.
pub fn flatten_edited_pdf_plain(
    input_path: String,
    output_path: String,
    annotations: Vec<Annotation>,
    rotation_delta: i64,
    form_fields: Vec<FormFieldValue>,
    text_edits: Vec<TextEdit>,
) -> Result<(), String> {
    if text_edits.is_empty() {
        return flatten_pdf_plain(input_path, output_path, annotations, rotation_delta, form_fields);
    }
    let stage = PathBuf::from(&output_path).with_extension("pdf-rider-edit.tmp");
    let staged = (|| {
        let mut inc = load_incremental(&input_path).map_err(|e| e.to_string())?;
        let skip = annotation_stream_ids(&writer::load_meta(inc.get_prev_documents()));
        text_edit::apply_text_edits(&mut inc, &text_edits, &skip)?;
        inc.save(&stage).map_err(|e| e.to_string())
    })();
    let result = staged.and_then(|_| {
        flatten_pdf_plain(stage.to_string_lossy().into_owned(), output_path, annotations, rotation_delta, form_fields)
    });
    let _ = std::fs::remove_file(&stage);
    result
}

/// The text of page `page` (1-based) that can be edited (#66), from the file
/// the viewer shows (PDF Rider's annotation streams left out).
#[tauri::command]
pub fn list_page_text(file_path: String, page: u32) -> Result<PageText, String> {
    let doc = load_document(&file_path).map_err(|e| e.to_string())?;
    let skip = annotation_stream_ids(&writer::load_meta(&doc));
    text_edit::page_text(&doc, page, &skip)
}

/// `save_edited_pdf_plain`, with the protection of `lock` put back on what it writes
/// (a document opened with its password: see pdf/protect.rs).
#[tauri::command]
pub fn save_annotated_pdf(input_path: String, output_path: String, annotations: Vec<Annotation>, rotation_delta: i64, form_fields: Vec<FormFieldValue>, lock: Option<Lock>, text_edits: Option<Vec<TextEdit>>) -> Result<(), String> {
    let edits = text_edits.unwrap_or_default();
    with_lock(Path::new(&output_path), lock.as_ref(), |dest| save_edited_pdf_plain(input_path, dest.to_string_lossy().into_owned(), annotations, rotation_delta, form_fields, edits))
}

/// `flatten_pdf_plain`, with the protection of `lock` put back on what it writes
/// (a document opened with its password: see pdf/protect.rs).
#[tauri::command]
pub fn flatten_pdf(input_path: String, output_path: String, annotations: Vec<Annotation>, rotation_delta: i64, form_fields: Vec<FormFieldValue>, lock: Option<Lock>, text_edits: Option<Vec<TextEdit>>) -> Result<(), String> {
    let edits = text_edits.unwrap_or_default();
    with_lock(Path::new(&output_path), lock.as_ref(), |dest| flatten_edited_pdf_plain(input_path, dest.to_string_lossy().into_owned(), annotations, rotation_delta, form_fields, edits))
}

/// `extract_pdf_pages_plain`, with the protection of `lock` put back on what it writes
/// (a document opened with its password: see pdf/protect.rs).
#[tauri::command]
pub fn extract_pdf_pages(input_path: String, output_path: String, pages: Vec<u32>, lock: Option<Lock>) -> Result<(), String> {
    with_lock(Path::new(&output_path), lock.as_ref(), |dest| extract_pdf_pages_plain(input_path, dest.to_string_lossy().into_owned(), pages))
}

/// `split_pdf_plain`, with the protection of `lock` put back on what it writes
/// (a document opened with its password: see pdf/protect.rs).
#[tauri::command]
pub fn split_pdf(input_path: String, output_dir: String, base_name: String, ranges: Vec<SplitRange>, lock: Option<Lock>) -> Result<Vec<String>, String> {
    with_lock_dir(Path::new(&output_dir), lock.as_ref(), |dest| split_pdf_plain(input_path, dest.to_string_lossy().into_owned(), base_name, ranges).map(|v| v.into_iter().map(PathBuf::from).collect()))
        .map(|v| v.into_iter().map(|p| p.to_string_lossy().into_owned()).collect())
}

/// Merges `input_paths`, in that order, into a new PDF at `output_path`
/// (which may be one of the inputs). Returns the merged page count.
/// Runs off the main thread: large files take a while to load and write.
/// With `lock`, the merged file gets that protection (see pdf/protect.rs).
#[tauri::command]
pub async fn merge_pdfs(input_paths: Vec<String>, output_path: String, lock: Option<Lock>) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || with_lock(Path::new(&output_path), lock.as_ref(), |dest| crate::pdf::merge::merge_files(&input_paths, &dest.to_string_lossy())))
        .await
        .map_err(|e| e.to_string())?
}

/// Manage pages with pages inserted (from other files, or blank): writes
/// `pages`, in that order, to `output_path` (see pdf/insert.rs). Returns the
/// page count. Runs off the main thread: the files may be large.
#[tauri::command]
pub async fn assemble_pages(input_path: String, output_path: String, pages: Vec<crate::pdf::insert::PagePlacement>, sources: Vec<String>) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || crate::pdf::insert::assemble(&input_path, &sources, &pages, &output_path))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, ObjectId};

    /// A generic web-server error page, longer than the 512 bytes lopdf scans
    /// for `%%EOF`. Some servers append one to a PDF download that failed
    /// after the file was sent (seen on a CERFA form).
    const TRAILING_ERROR_PAGE: &str = r#"<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8" />
    <meta name="robots" content="noindex,nofollow,noarchive" />
    <title>An Error Occurred: Internal Server Error</title>
    <style>body { background-color: #fff; color: #222; font: 16px/1.5 sans-serif; margin: 0; }
.container { margin: 30px; max-width: 600px; }
h1 { color: #dc3545; font-size: 24px; }
h2 { font-size: 18px; }</style>
</head>
<body>
<div class="container">
    <h1>Oops! An Error Occurred</h1>
    <h2>The server returned a "500 Internal Server Error".</h2>
    <p>Something is broken. Please let us know what you were doing when this error occurred.</p>
</div>
</body>
</html>
"#;

    /// A two-page PDF downloaded with a server error page stuck after `%%EOF`.
    fn pdf_followed_by_an_error_page(tag: &str) -> std::path::PathBuf {
        let (mut doc, _) = build_nested_pdf(2, 1);
        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();
        bytes.extend_from_slice(TRAILING_ERROR_PAGE.as_bytes());
        let path = std::env::temp_dir().join(format!("pdf-rider-test-{tag}-trailing-html.pdf"));
        std::fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn a_pdf_followed_by_a_server_error_page_opens() {
        assert!(TRAILING_ERROR_PAGE.len() > 512, "the junk must defeat lopdf's %%EOF scan");
        let path = pdf_followed_by_an_error_page("open");
        let before = std::fs::read(&path).unwrap();
        let p = path.to_string_lossy().into_owned();

        // What the viewer calls first when it opens a file (loadPdf in main.ts).
        assert_eq!(read_annotations(p.clone()).unwrap().len(), 0);
        assert_eq!(get_page_count(p.clone()).unwrap(), 2);
        assert_eq!(std::fs::read(&path).unwrap(), before, "the file is only read");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_pdf_followed_by_a_server_error_page_can_be_annotated_and_saved() {
        use crate::pdf::models::{RectAnnotation, RgbColor};
        let path = pdf_followed_by_an_error_page("save");
        let out = std::env::temp_dir().join("pdf-rider-test-save-trailing-html-out.pdf");
        let ann = Annotation::Rect(RectAnnotation {
            page: 2, x: 10.0, y: 10.0, width: 20.0, height: 20.0,
            color: RgbColor { r: 0, g: 0, b: 0 }, stroke_width: 1.0,
        });
        save_annotated_pdf_plain(path.to_string_lossy().into_owned(), out.to_string_lossy().into_owned(), vec![ann], 0, vec![]).unwrap();

        let saved_bytes = std::fs::read(&out).unwrap();
        assert!(!String::from_utf8_lossy(&saved_bytes).contains("<!DOCTYPE"), "the error page is not carried over");
        let saved = Document::load(&out).expect("the saved copy is a well-formed PDF");
        assert_eq!(saved.get_pages().len(), 2);
        assert_eq!(writer::load_meta(&saved).annotations.len(), 1);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(&out);
    }

    #[test]
    fn saving_an_unchanged_file_over_itself_keeps_it() {
        // Ctrl+S with nothing to apply: the fast path must not copy the file
        // onto itself (Windows refuses: "used by another process", os error 32).
        let (mut doc, _) = build_nested_pdf(1, 1);
        let path = std::env::temp_dir().join("pdf-rider-test-save-over-itself.pdf");
        doc.save(&path).unwrap();
        let before = std::fs::read(&path).unwrap();
        let p = path.to_string_lossy().into_owned();
        save_annotated_pdf_plain(p.clone(), p, vec![], 0, vec![]).expect("saved over itself");
        assert_eq!(std::fs::read(&path).unwrap(), before, "the file is unchanged");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn flatten_pdf_writes_a_flat_copy_and_leaves_the_source_alone() {
        use crate::pdf::models::{RectAnnotation, RgbColor};
        let (mut doc, _) = build_nested_pdf(3, 2);
        let input = std::env::temp_dir().join("pdf-rider-test-flatten-in.pdf");
        let output = std::env::temp_dir().join("pdf-rider-test-flatten-out.pdf");
        doc.save(&input).unwrap();
        let before = std::fs::read(&input).unwrap();

        let ann = Annotation::Rect(RectAnnotation {
            page: 4, x: 10.0, y: 10.0, width: 20.0, height: 20.0,
            color: RgbColor { r: 0, g: 0, b: 0 }, stroke_width: 1.0,
        });
        flatten_pdf_plain(input.to_string_lossy().into_owned(), output.to_string_lossy().into_owned(), vec![ann], 0, vec![]).unwrap();

        assert_eq!(std::fs::read(&input).unwrap(), before, "source untouched");
        let flat = Document::load(&output).unwrap();
        assert_eq!(flat.get_pages().len(), 6);
        let p4 = *flat.get_pages().get(&4).unwrap();
        let ops = String::from_utf8_lossy(&flat.get_page_content(p4).unwrap()).into_owned();
        assert!(ops.contains("20.0000 20.0000 re"), "annotation burned into page 4: {ops}");
        assert!(writer::load_meta(&flat).annotations.is_empty(), "nothing left to edit");
        let _ = std::fs::remove_file(&input);
        let _ = std::fs::remove_file(&output);
    }

    fn highlight_on(page: u32, style: crate::pdf::models::MarkupStyle) -> Annotation {
        use crate::pdf::models::{MarkupAnnotation, RgbColor};
        Annotation::Markup(MarkupAnnotation {
            page, x: 100.0, y: 700.0, width: 200.0, height: 14.0,
            color: RgbColor { r: 255, g: 204, b: 0 }, style,
            quads: vec![[100.0, 714.0, 300.0, 714.0, 100.0, 700.0, 300.0, 700.0]],
        })
    }

    /// The subtypes of the annotations on page `n`, in order.
    fn annot_subtypes(path: &std::path::Path, n: u32) -> Vec<String> {
        let doc = Document::load(path).unwrap();
        let page = doc.get_dictionary(*doc.get_pages().get(&n).unwrap()).unwrap();
        let Ok(annots) = page.get(b"Annots") else { return vec![] };
        annots.as_array().unwrap().iter()
            .map(|o| doc.get_dictionary(o.as_reference().unwrap()).unwrap())
            .map(|d| String::from_utf8_lossy(d.get(b"Subtype").unwrap().as_name().unwrap()).into_owned())
            .collect()
    }

    /// A two-page file whose first page holds a highlight made by another reader.
    fn with_foreign_highlight(tag: &str) -> std::path::PathBuf {
        let (mut doc, pages) = build_nested_pdf(2, 1);
        let ap = doc.add_object(lopdf::Stream::new(
            dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 50.into(), 10.into()] },
            b"0 0 1 rg 0 0 50 10 re f".to_vec(),
        ));
        let foreign = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Highlight",
            "Rect" => vec![10.into(), 10.into(), 60.into(), 20.into()],
            "QuadPoints" => vec![10.into(), 20.into(), 60.into(), 20.into(), 10.into(), 10.into(), 60.into(), 10.into()],
            "AP" => dictionary! { "N" => ap },
        });
        doc.get_object_mut(pages[0]).unwrap().as_dict_mut().unwrap().set("Annots", vec![Object::Reference(foreign)]);
        let path = std::env::temp_dir().join(format!("pdf-rider-test-{tag}-foreign.pdf"));
        doc.save(&path).unwrap();
        path
    }

    fn tmp(tag: &str) -> (std::path::PathBuf, String) {
        let p = std::env::temp_dir().join(format!("pdf-rider-test-{tag}.pdf"));
        let s = p.to_string_lossy().into_owned();
        (p, s)
    }

    #[test]
    fn text_markup_is_saved_as_standard_annotations_and_reopens_editable() {
        use crate::pdf::models::MarkupStyle;
        let input = with_foreign_highlight("markup-save");
        let (out, out_s) = tmp("markup-save-out");
        let anns = vec![highlight_on(1, MarkupStyle::Highlight), highlight_on(2, MarkupStyle::Strikeout)];
        save_annotated_pdf_plain(input.to_string_lossy().into_owned(), out_s.clone(), anns, 0, vec![]).unwrap();

        assert_eq!(annot_subtypes(&out, 1), ["Highlight", "Highlight"], "another reader's highlight, then ours");
        assert_eq!(annot_subtypes(&out, 2), ["StrikeOut"]);
        let saved = Document::load(&out).unwrap();
        assert_eq!(writer::load_meta(&saved).annot_ids.len(), 2);
        let back = read_annotations(out_s).unwrap();
        assert!(matches!(&back[..], [Annotation::Markup(a), Annotation::Markup(b)]
            if a.style == MarkupStyle::Highlight && b.style == MarkupStyle::Strikeout && a.quads.len() == 1),
            "editable again on reopening: {back:?}");
        let _ = std::fs::remove_file(&input);
        let _ = std::fs::remove_file(&out);
    }

    #[test]
    fn saving_again_replaces_text_markup_and_keeps_other_readers_annotations() {
        use crate::pdf::models::MarkupStyle;
        let input = with_foreign_highlight("markup-resave");
        let (first, first_s) = tmp("markup-resave-1");
        let (second, second_s) = tmp("markup-resave-2");
        let (third, third_s) = tmp("markup-resave-3");
        save_annotated_pdf_plain(input.to_string_lossy().into_owned(), first_s.clone(), vec![highlight_on(1, MarkupStyle::Highlight)], 0, vec![]).unwrap();
        // Recoloured into an underline, then everything deleted.
        save_annotated_pdf_plain(first_s, second_s.clone(), vec![highlight_on(1, MarkupStyle::Underline)], 0, vec![]).unwrap();
        assert_eq!(annot_subtypes(&second, 1), ["Highlight", "Underline"], "replaced, not added");
        save_annotated_pdf_plain(second_s, third_s, vec![], 0, vec![]).unwrap();
        assert_eq!(annot_subtypes(&third, 1), ["Highlight"], "only the other reader's highlight stays");
        assert!(writer::load_meta(&Document::load(&third).unwrap()).annot_ids.is_empty());
        for p in [input, first, second, third] { let _ = std::fs::remove_file(p); }
    }

    #[test]
    fn the_display_copy_hides_pdf_riders_text_markup_only() {
        use crate::pdf::models::MarkupStyle;
        let input = with_foreign_highlight("markup-display");
        let (saved, saved_s) = tmp("markup-display-saved");
        let (display, display_s) = tmp("markup-display-copy");
        save_annotated_pdf_plain(input.to_string_lossy().into_owned(), saved_s.clone(), vec![highlight_on(1, MarkupStyle::Highlight)], 0, vec![]).unwrap();
        assert!(strip_annotation_streams(saved_s, display_s).unwrap());
        assert_eq!(annot_subtypes(&display, 1), ["Highlight"], "the overlay draws ours; the other one is pdf.js's");
        let d = Document::load(&display).unwrap();
        let page = d.get_dictionary(*d.get_pages().get(&1).unwrap()).unwrap();
        let foreign = page.get(b"Annots").unwrap().as_array().unwrap()[0].as_reference().unwrap();
        assert!(d.get_dictionary(foreign).unwrap().has(b"AP"), "it is the foreign one");
        for p in [input, saved, display] { let _ = std::fs::remove_file(p); }
    }

    #[test]
    fn flattening_draws_the_current_text_markup_once() {
        use crate::pdf::models::MarkupStyle;
        let input = with_foreign_highlight("markup-flatten");
        let (saved, saved_s) = tmp("markup-flatten-saved");
        let (flat, flat_s) = tmp("markup-flatten-out");
        save_annotated_pdf_plain(input.to_string_lossy().into_owned(), saved_s.clone(), vec![highlight_on(1, MarkupStyle::Highlight)], 0, vec![]).unwrap();
        // Since the save, the highlight became an underline.
        flatten_pdf_plain(saved_s, flat_s, vec![highlight_on(1, MarkupStyle::Underline)], 0, vec![]).unwrap();

        assert!(annot_subtypes(&flat, 1).is_empty(), "nothing left as an annotation");
        let d = Document::load(&flat).unwrap();
        let content = String::from_utf8_lossy(&d.get_page_content(*d.get_pages().get(&1).unwrap()).unwrap()).into_owned();
        assert!(content.contains(" l S"), "the underline is drawn: {content}");
        assert!(!content.contains("PRMultiply gs"), "the old highlight is not: {content}");
        assert!(content.contains("PRFlat"), "the other reader's highlight is drawn from its appearance: {content}");
        for p in [input, saved, flat] { let _ = std::fs::remove_file(p); }
    }

    /// e2e/markup.sh: saves and flattens the document marked on screen
    /// (MARKUP_DIR: markup-source.pdf, markup.json) with the writer the app
    /// uses, for the browser to check. Ignored: it only runs when asked for.
    #[test]
    #[ignore]
    fn write_markup_fixtures() {
        let Ok(dir) = std::env::var("MARKUP_DIR") else { return };
        let dir = std::path::PathBuf::from(dir);
        let anns: Vec<Annotation> = serde_json::from_str(&std::fs::read_to_string(dir.join("markup.json")).unwrap()).unwrap();
        assert!(anns.iter().all(|a| matches!(a, Annotation::Markup(_))) && !anns.is_empty());
        let src = dir.join("markup-source.pdf").to_string_lossy().into_owned();
        let saved = dir.join("markup-saved.pdf").to_string_lossy().into_owned();
        let flat = dir.join("markup-flat.pdf").to_string_lossy().into_owned();
        save_annotated_pdf_plain(src, saved.clone(), anns.clone(), 0, vec![]).unwrap();
        flatten_pdf_plain(saved, flat, anns, 0, vec![]).unwrap();
    }

    fn note_on(page: u32, contents: &str) -> Annotation {
        use crate::pdf::models::{NoteAnnotation, RgbColor};
        Annotation::Note(NoteAnnotation {
            page, x: 100.0, y: 680.0, width: 20.0, height: 20.0,
            color: RgbColor { r: 242, g: 194, b: 0 }, contents: contents.into(), open: false, source: None, author: None, modified: None,
        })
    }

    /// A two-page file whose first page holds a highlight and a note (with
    /// its author and popup) made by another reader. Returns the note's and
    /// the popup's ids too.
    fn with_foreign_note(tag: &str) -> (std::path::PathBuf, ObjectId, ObjectId) {
        let input = with_foreign_highlight(tag);
        let mut doc = Document::load(&input).unwrap();
        let page_id = *doc.get_pages().get(&1).unwrap();
        let popup = doc.new_object_id();
        let note = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Text",
            "Rect" => vec![300.into(), 500.into(), 324.into(), 524.into()],
            "Contents" => Object::String(b"Please check".to_vec(), lopdf::StringFormat::Literal),
            "T" => Object::String(b"Ana".to_vec(), lopdf::StringFormat::Literal),
            "F" => 28,
            "Popup" => popup,
        });
        doc.objects.insert(popup, Object::Dictionary(dictionary! {
            "Type" => "Annot", "Subtype" => "Popup", "Parent" => note,
            "Rect" => vec![324.into(), 400.into(), 500.into(), 524.into()],
        }));
        let page = doc.get_object_mut(page_id).unwrap().as_dict_mut().unwrap();
        let mut annots = page.get(b"Annots").unwrap().as_array().unwrap().clone();
        annots.extend([Object::Reference(note), Object::Reference(popup)]);
        page.set("Annots", annots);
        doc.save(&input).unwrap();
        (input, note, popup)
    }

    fn annot_dict(path: &std::path::Path, id: ObjectId) -> lopdf::Dictionary {
        Document::load(path).unwrap().get_dictionary(id).unwrap().clone()
    }

    fn page_annot_ids(path: &std::path::Path, n: u32) -> Vec<ObjectId> {
        let doc = Document::load(path).unwrap();
        let page = doc.get_dictionary(*doc.get_pages().get(&n).unwrap()).unwrap();
        let Ok(annots) = page.get(b"Annots") else { return vec![] };
        annots.as_array().unwrap().iter().map(|o| o.as_reference().unwrap()).collect()
    }

    #[test]
    fn a_note_is_saved_as_a_standard_text_annotation_and_reopens_editable() {
        let input = with_foreign_highlight("note-save");
        let (out, out_s) = tmp("note-save-out");
        save_annotated_pdf_plain(input.to_string_lossy().into_owned(), out_s.clone(), vec![note_on(1, "Check this figure")], 0, vec![]).unwrap();

        assert_eq!(annot_subtypes(&out, 1), ["Highlight", "Text"], "another reader's highlight, then our note");
        assert_eq!(writer::load_meta(&Document::load(&out).unwrap()).annot_ids.len(), 1);
        let back = read_annotations(out_s).unwrap();
        assert!(matches!(&back[..], [Annotation::Note(n)] if n.contents == "Check this figure" && n.source.is_none()),
            "editable again on reopening, once: {back:?}");
        for p in [input, out] { let _ = std::fs::remove_file(p); }
    }

    #[test]
    fn saving_again_replaces_notes_and_keeps_other_readers_annotations() {
        let input = with_foreign_highlight("note-resave");
        let (first, first_s) = tmp("note-resave-1");
        let (second, second_s) = tmp("note-resave-2");
        let (third, third_s) = tmp("note-resave-3");
        save_annotated_pdf_plain(input.to_string_lossy().into_owned(), first_s.clone(), vec![note_on(1, "one")], 0, vec![]).unwrap();
        save_annotated_pdf_plain(first_s, second_s.clone(), vec![note_on(1, "two")], 0, vec![]).unwrap();
        assert_eq!(annot_subtypes(&second, 1), ["Highlight", "Text"], "replaced, not added");
        save_annotated_pdf_plain(second_s, third_s, vec![], 0, vec![]).unwrap();
        assert_eq!(annot_subtypes(&third, 1), ["Highlight"], "only the other reader's highlight stays");
        for p in [input, first, second, third] { let _ = std::fs::remove_file(p); }
    }

    #[test]
    fn other_readers_notes_are_shown_and_kept_as_they_are() {
        let (input, note, popup) = with_foreign_note("note-foreign-keep");
        let input_s = input.to_string_lossy().into_owned();
        let shown = read_annotations(input_s.clone()).unwrap();
        assert!(matches!(&shown[..], [Annotation::Note(n)] if n.contents == "Please check" && n.source == Some([note.0, note.1 as u32])),
            "shown, editable: {shown:?}");

        // Saved with a drawing added: the note is the same object, untouched.
        let (out, out_s) = tmp("note-foreign-keep-out");
        let mut anns = shown.clone();
        anns.push(drawing_on(1, 10));
        save_annotated_pdf_plain(input_s, out_s.clone(), anns, 0, vec![]).unwrap();
        let ids = page_annot_ids(&out, 1);
        assert!(ids.contains(&note) && ids.contains(&popup), "kept on its page: {ids:?}");
        let d = annot_dict(&out, note);
        assert_eq!(d.get(b"Contents").unwrap().as_str().unwrap(), b"Please check");
        assert_eq!(d.get(b"T").unwrap().as_str().unwrap(), b"Ana");
        let meta = writer::load_meta(&Document::load(&out).unwrap());
        assert!(meta.annotations.iter().all(|a| !matches!(a, Annotation::Note(_))), "not copied into PDF Rider's own: {:?}", meta.annotations);
        let back = read_annotations(out_s).unwrap();
        assert_eq!(back.iter().filter(|a| matches!(a, Annotation::Note(_))).count(), 1, "shown once on reopening: {back:?}");
        for p in [input, out] { let _ = std::fs::remove_file(p); }
    }

    #[test]
    fn editing_another_readers_note_changes_it_in_place() {
        let (input, note, _) = with_foreign_note("note-foreign-edit");
        let input_s = input.to_string_lossy().into_owned();
        let mut anns = read_annotations(input_s.clone()).unwrap();
        let Annotation::Note(n) = &mut anns[0] else { panic!("a note") };
        n.contents = "Checked — OK".into();
        n.x = 50.0;
        let (out, out_s) = tmp("note-foreign-edit-out");
        save_annotated_pdf_plain(input_s, out_s.clone(), anns, 0, vec![]).unwrap();

        assert_eq!(annot_subtypes(&out, 1), ["Highlight", "Text", "Popup"], "the same annotations, none added");
        let d = annot_dict(&out, note);
        assert_eq!(crate::pdf::writer::pdf_text_to_string(d.get(b"Contents").unwrap().as_str().unwrap()).unwrap(), "Checked — OK");
        assert_eq!(d.get(b"T").unwrap().as_str().unwrap(), b"Ana", "its author stays");
        let back = read_annotations(out_s).unwrap();
        assert!(matches!(&back[..], [Annotation::Note(n)] if n.contents == "Checked — OK" && n.x == 50.0 && n.source == Some([note.0, note.1 as u32])),
            "{back:?}");
        for p in [input, out] { let _ = std::fs::remove_file(p); }
    }

    #[test]
    fn deleting_another_readers_note_takes_it_off_with_its_popup() {
        let (input, _, _) = with_foreign_note("note-foreign-delete");
        let (out, out_s) = tmp("note-foreign-delete-out");
        // Nothing left: not a plain copy of the file.
        save_annotated_pdf_plain(input.to_string_lossy().into_owned(), out_s.clone(), vec![], 0, vec![]).unwrap();
        assert_eq!(annot_subtypes(&out, 1), ["Highlight"]);
        assert!(read_annotations(out_s).unwrap().is_empty());
        for p in [input, out] { let _ = std::fs::remove_file(p); }
    }

    #[test]
    fn the_display_copy_hides_every_note() {
        let (input, _, _) = with_foreign_note("note-display");
        let (saved, saved_s) = tmp("note-display-saved");
        let (display, display_s) = tmp("note-display-copy");
        let (display2, display2_s) = tmp("note-display-copy-2");
        // Another reader's note alone: PDF Rider shows it over the page, not pdf.js.
        assert!(strip_annotation_streams(input.to_string_lossy().into_owned(), display2_s).unwrap());
        assert_eq!(annot_subtypes(&display2, 1), ["Highlight"]);
        let mut anns = read_annotations(input.to_string_lossy().into_owned()).unwrap();
        anns.push(note_on(1, "ours"));
        save_annotated_pdf_plain(input.to_string_lossy().into_owned(), saved_s.clone(), anns, 0, vec![]).unwrap();
        assert!(strip_annotation_streams(saved_s, display_s).unwrap());
        assert_eq!(annot_subtypes(&display, 1), ["Highlight"], "the overlay shows the notes; the highlight is pdf.js's");
        for p in [input, saved, display, display2] { let _ = std::fs::remove_file(p); }
    }

    /// The app saves and flattens from the display copy, where the notes are
    /// off the pages (PDF Rider shows them): other readers' go back on.
    #[test]
    fn saving_from_the_display_copy_keeps_other_readers_notes() {
        let (input, note, popup) = with_foreign_note("note-from-display");
        let (display, display_s) = tmp("note-from-display-copy");
        let (out, out_s) = tmp("note-from-display-out");
        let (flat, flat_s) = tmp("note-from-display-flat");
        assert!(strip_annotation_streams(input.to_string_lossy().into_owned(), display_s.clone()).unwrap());
        let anns = read_annotations(input.to_string_lossy().into_owned()).unwrap();

        save_annotated_pdf_plain(display_s.clone(), out_s.clone(), anns.clone(), 0, vec![]).unwrap();
        assert_eq!(annot_subtypes(&out, 1), ["Highlight", "Text", "Popup"]);
        let ids = page_annot_ids(&out, 1);
        assert!(ids.contains(&note) && ids.contains(&popup), "the same note, with its popup: {ids:?}");
        let back = read_annotations(out_s).unwrap();
        assert!(matches!(&back[..], [Annotation::Note(n)] if n.contents == "Please check"), "{back:?}");

        flatten_pdf_plain(display_s, flat_s, anns, 0, vec![]).unwrap();
        assert_eq!(annot_subtypes(&flat, 1), ["Text", "Popup"], "a note stays a note when flattened");
        for p in [input, display, out, flat] { let _ = std::fs::remove_file(p); }
    }

    #[test]
    fn flattening_keeps_notes_as_notes() {
        let (input, note, _) = with_foreign_note("note-flatten");
        let input_s = input.to_string_lossy().into_owned();
        let (saved, saved_s) = tmp("note-flatten-saved");
        let (flat, flat_s) = tmp("note-flatten-out");
        let mut anns = read_annotations(input_s.clone()).unwrap();
        anns.push(note_on(1, "ours"));
        save_annotated_pdf_plain(input_s, saved_s.clone(), anns.clone(), 0, vec![]).unwrap();
        // Since the save, the other reader's note was edited.
        let Annotation::Note(n) = &mut anns[0] else { panic!("a note") };
        n.contents = "Checked".into();
        flatten_pdf_plain(saved_s, flat_s, anns, 0, vec![]).unwrap();

        let d = Document::load(&flat).unwrap();
        assert!(!d.catalog().unwrap().has(b"CCAnnot"), "nothing left to edit in PDF Rider");
        let subtypes = annot_subtypes(&flat, 1);
        assert_eq!(subtypes.iter().filter(|s| *s == "Text").count(), 2, "both notes stay notes: {subtypes:?}");
        assert!(!subtypes.contains(&"Highlight".to_string()), "the rest is flattened: {subtypes:?}");
        let texts: Vec<String> = page_annot_ids(&flat, 1).into_iter()
            .map(|id| d.get_dictionary(id).unwrap().clone())
            .filter(|a| a.get(b"Subtype").unwrap().as_name().unwrap() == b"Text")
            .map(|a| crate::pdf::writer::pdf_text_to_string(a.get(b"Contents").unwrap().as_str().unwrap()).unwrap())
            .collect();
        assert_eq!(texts, ["Checked", "ours"], "as they are now");
        let _ = note;
        for p in [input, saved, flat] { let _ = std::fs::remove_file(p); }
    }

    /// e2e/notes.sh: saves and flattens the document noted on screen
    /// (NOTES_DIR: notes-source.pdf, notes.json) with the writer the app
    /// uses, for the browser to check. Ignored: it only runs when asked for.
    #[test]
    #[ignore]
    fn write_notes_fixtures() {
        let Ok(dir) = std::env::var("NOTES_DIR") else { return };
        let dir = std::path::PathBuf::from(dir);
        let anns: Vec<Annotation> = serde_json::from_str(&std::fs::read_to_string(dir.join("notes.json")).unwrap()).unwrap();
        assert!(anns.iter().all(|a| matches!(a, Annotation::Note(_))) && !anns.is_empty());
        let src = dir.join("notes-source.pdf").to_string_lossy().into_owned();
        let saved = dir.join("notes-saved.pdf").to_string_lossy().into_owned();
        let flat = dir.join("notes-flat.pdf").to_string_lossy().into_owned();
        save_annotated_pdf_plain(src, saved.clone(), anns.clone(), 0, vec![]).unwrap();
        flatten_pdf_plain(saved, flat, anns, 0, vec![]).unwrap();
    }

    fn drawing_on(page: u32, g: u8) -> Annotation {
        use crate::pdf::models::{InkAnnotation, RgbColor};
        Annotation::Ink(InkAnnotation {
            page, x: 100.0, y: 650.0, width: 100.0, height: 50.0,
            color: RgbColor { r: 0, g, b: 200 }, stroke_width: 2.0,
            strokes: vec![vec![100.0, 700.0, 200.0, 650.0]],
            pressures: None,
            nib: None,
        })
    }

    #[test]
    fn a_drawing_is_saved_as_a_standard_ink_annotation_and_reopens_editable() {
        let input = with_foreign_highlight("ink-save");
        let (out, out_s) = tmp("ink-save-out");
        let anns = vec![drawing_on(1, 10), highlight_on(1, crate::pdf::models::MarkupStyle::Highlight)];
        save_annotated_pdf_plain(input.to_string_lossy().into_owned(), out_s.clone(), anns, 0, vec![]).unwrap();

        assert_eq!(annot_subtypes(&out, 1), ["Highlight", "Ink", "Highlight"], "another reader's highlight, then ours");
        let saved = Document::load(&out).unwrap();
        assert_eq!(writer::load_meta(&saved).annot_ids.len(), 2);
        let back = read_annotations(out_s).unwrap();
        assert!(matches!(&back[..], [Annotation::Ink(a), Annotation::Markup(_)] if a.strokes.len() == 1 && a.color.g == 10),
            "editable again on reopening: {back:?}");
        let _ = std::fs::remove_file(&input);
        let _ = std::fs::remove_file(&out);
    }

    #[test]
    fn saving_again_replaces_drawings_and_keeps_other_readers_annotations() {
        let input = with_foreign_highlight("ink-resave");
        let (first, first_s) = tmp("ink-resave-1");
        let (second, second_s) = tmp("ink-resave-2");
        let (third, third_s) = tmp("ink-resave-3");
        save_annotated_pdf_plain(input.to_string_lossy().into_owned(), first_s.clone(), vec![drawing_on(1, 10)], 0, vec![]).unwrap();
        save_annotated_pdf_plain(first_s, second_s.clone(), vec![drawing_on(1, 20)], 0, vec![]).unwrap();
        assert_eq!(annot_subtypes(&second, 1), ["Highlight", "Ink"], "replaced, not added");
        save_annotated_pdf_plain(second_s, third_s, vec![], 0, vec![]).unwrap();
        assert_eq!(annot_subtypes(&third, 1), ["Highlight"], "only the other reader's highlight stays");
        for p in [input, first, second, third] { let _ = std::fs::remove_file(p); }
    }

    #[test]
    fn the_display_copy_hides_pdf_riders_drawings() {
        let input = with_foreign_highlight("ink-display");
        let (saved, saved_s) = tmp("ink-display-saved");
        let (display, display_s) = tmp("ink-display-copy");
        save_annotated_pdf_plain(input.to_string_lossy().into_owned(), saved_s.clone(), vec![drawing_on(1, 10)], 0, vec![]).unwrap();
        assert!(strip_annotation_streams(saved_s, display_s).unwrap());
        assert_eq!(annot_subtypes(&display, 1), ["Highlight"], "the overlay draws ours; the other one is pdf.js's");
        for p in [input, saved, display] { let _ = std::fs::remove_file(p); }
    }

    #[test]
    fn flattening_draws_the_current_drawings_once() {
        let input = with_foreign_highlight("ink-flatten");
        let (saved, saved_s) = tmp("ink-flatten-saved");
        let (flat, flat_s) = tmp("ink-flatten-out");
        save_annotated_pdf_plain(input.to_string_lossy().into_owned(), saved_s.clone(), vec![drawing_on(1, 10)], 0, vec![]).unwrap();
        // Since the save, the drawing was recoloured.
        flatten_pdf_plain(saved_s, flat_s, vec![drawing_on(1, 20)], 0, vec![]).unwrap();

        assert!(annot_subtypes(&flat, 1).is_empty(), "nothing left as an annotation");
        let d = Document::load(&flat).unwrap();
        let content = String::from_utf8_lossy(&d.get_page_content(*d.get_pages().get(&1).unwrap()).unwrap()).into_owned();
        assert!(content.contains("100.0000 700.0000 m 200.0000 650.0000 l S"), "the drawing is drawn: {content}");
        assert!(content.contains("0.0784 0.7843 RG"), "in its current colour: {content}");
        assert!(!content.contains("0.0392 0.7843 RG"), "not in the saved one: {content}");
        for p in [input, saved, flat] { let _ = std::fs::remove_file(p); }
    }

    /// e2e/ink.sh: saves and flattens the document drawn on screen
    /// (INK_DIR: ink-source.pdf, ink.json) with the writer the app uses, for
    /// the browser to check. Ignored: it only runs when asked for.
    #[test]
    #[ignore]
    fn write_ink_fixtures() {
        let Ok(dir) = std::env::var("INK_DIR") else { return };
        let dir = std::path::PathBuf::from(dir);
        let anns: Vec<Annotation> = serde_json::from_str(&std::fs::read_to_string(dir.join("ink.json")).unwrap()).unwrap();
        assert!(anns.iter().all(|a| matches!(a, Annotation::Ink(_))) && !anns.is_empty());
        let src = dir.join("ink-source.pdf").to_string_lossy().into_owned();
        let saved = dir.join("ink-saved.pdf").to_string_lossy().into_owned();
        let flat = dir.join("ink-flat.pdf").to_string_lossy().into_owned();
        save_annotated_pdf_plain(src, saved.clone(), anns.clone(), 0, vec![]).unwrap();
        flatten_pdf_plain(saved, flat, anns, 0, vec![]).unwrap();
    }

    /// A one-page file saved by PDF Rider with a vector signature.
    fn saved_with_vector_signature(tag: &str) -> std::path::PathBuf {
        use crate::pdf::models::{SignatureAnnotation, SignatureVector};
        let (mut doc, _) = build_nested_pdf(1, 1);
        let blank = std::env::temp_dir().join(format!("pdf-rider-test-{tag}-blank.pdf"));
        let saved = std::env::temp_dir().join(format!("pdf-rider-test-{tag}-saved.pdf"));
        doc.save(&blank).unwrap();
        let sig = Annotation::Signature(SignatureAnnotation {
            page: 1, x: 50.0, y: 50.0, width: 150.0, height: 60.0, rotation: 0, image_data: String::new(),
            vector: Some(SignatureVector { paths: vec![vec![[0.1, 0.1], [0.5, 0.3], [0.9, 0.1]]], nib: [0.005, -0.003], hairline: 0.002 }),
        });
        save_annotated_pdf_plain(blank.to_string_lossy().into_owned(), saved.to_string_lossy().into_owned(), vec![sig], 0, vec![]).unwrap();
        let _ = std::fs::remove_file(&blank);
        saved
    }

    /// Saving step of the rotated pages end-to-end check (`npm run e2e:rotation`):
    /// reads `place.json` in `ROT_DIR` (written by e2e/rotation.e2e.mjs) and,
    /// for each case, saves the placed annotations into the case's PDF as the
    /// app does (`<case>-saved.pdf`), flattens them (`<case>-flat.pdf`) and
    /// reads them back from the saved file (`<case>-reloaded.json`).
    /// Ignored: it only runs when asked for.
    #[test]
    #[ignore]
    fn save_rotated_fixtures() {
        let Ok(dir) = std::env::var("ROT_DIR") else { return };
        let dir = std::path::PathBuf::from(dir);
        let spec: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(dir.join("place.json")).unwrap()).unwrap();
        let p = |f: String| dir.join(f).to_string_lossy().into_owned();
        for c in spec["cases"].as_array().unwrap() {
            let name = c["name"].as_str().unwrap();
            let input = p(c["pdf"].as_str().unwrap().to_owned());
            let delta = c["rotationDelta"].as_i64().unwrap();
            let anns: Vec<Annotation> = serde_json::from_value(c["annotations"].clone()).unwrap();
            let saved = p(format!("{name}-saved.pdf"));
            save_annotated_pdf_plain(input.clone(), saved.clone(), anns.clone(), delta, vec![]).unwrap();
            flatten_pdf_plain(input, p(format!("{name}-flat.pdf")), anns, delta, vec![]).unwrap();
            let reloaded = read_annotations(saved).unwrap();
            std::fs::write(dir.join(format!("{name}-reloaded.json")), serde_json::to_string(&reloaded).unwrap()).unwrap();
        }
    }

    /// A one-page file whose /Rotate 270 is an indirect object (as some
    /// scanners write it), or sits on the page's /Pages parent (`inherited`).
    fn rotated_270_file(tag: &str, inherited: bool) -> (std::path::PathBuf, ObjectId) {
        let (mut doc, leaves) = build_nested_pdf(1, 1);
        let page_id = leaves[0];
        if inherited {
            let parent = doc.get_object(page_id).unwrap().as_dict().unwrap().get(b"Parent").unwrap().as_reference().unwrap();
            doc.get_object_mut(parent).unwrap().as_dict_mut().unwrap().set("Rotate", 270);
        } else {
            let rot = doc.add_object(Object::Integer(270));
            doc.get_object_mut(page_id).unwrap().as_dict_mut().unwrap().set("Rotate", Object::Reference(rot));
        }
        let path = std::env::temp_dir().join(format!("pdf-rider-test-{tag}-rot270.pdf"));
        doc.save(&path).unwrap();
        (path, page_id)
    }

    fn leaf_rotate(path: &std::path::Path, page_id: ObjectId) -> i64 {
        writer::page_rotation(&Document::load(path).unwrap(), page_id)
    }

    #[test]
    fn turning_the_view_of_a_page_with_an_indirect_or_inherited_rotate_adds_to_it() {
        for inherited in [false, true] {
            let (input, page_id) = rotated_270_file(&format!("turn-{inherited}"), inherited);
            assert_eq!(leaf_rotate(&input, page_id), 270);
            let saved = std::env::temp_dir().join(format!("pdf-rider-test-turn-{inherited}-saved.pdf"));
            save_annotated_pdf_plain(input.to_string_lossy().into_owned(), saved.to_string_lossy().into_owned(), vec![], 90, vec![]).unwrap();
            assert_eq!(leaf_rotate(&saved, page_id), 0, "270 + 90 (inherited: {inherited})");
            let paged = std::env::temp_dir().join(format!("pdf-rider-test-turn-{inherited}-paged.pdf"));
            modify_pages(input.to_string_lossy().into_owned(), paged.to_string_lossy().into_owned(),
                vec![PageOperation { page: 1, rotation: 180, delete: false }]).unwrap();
            assert_eq!(leaf_rotate(&paged, page_id), 90, "270 + 180 (inherited: {inherited})");
            let flat = std::env::temp_dir().join(format!("pdf-rider-test-turn-{inherited}-flat.pdf"));
            flatten_pdf_plain(input.to_string_lossy().into_owned(), flat.to_string_lossy().into_owned(), vec![], 90, vec![]).unwrap();
            let flat_doc = Document::load(&flat).unwrap();
            let flat_page = *flat_doc.get_pages().get(&1).unwrap();
            assert_eq!(writer::page_rotation(&flat_doc, flat_page), 0, "flattened, 270 + 90 (inherited: {inherited})");
            for p in [input, saved, paged, flat] { let _ = std::fs::remove_file(p); }
        }
    }

    #[test]
    fn a_signature_placed_upright_on_a_rotated_page_keeps_its_rotation_after_reopening() {
        use crate::pdf::models::SignatureAnnotation;
        let (input, _) = rotated_270_file("sig-rot", false);
        let saved = std::env::temp_dir().join("pdf-rider-test-sig-rot-saved.pdf");
        let sig = Annotation::Signature(SignatureAnnotation {
            page: 1, x: 100.0, y: 200.0, width: 50.0, height: 150.0, rotation: 270, image_data: String::new(),
            vector: Some(crate::pdf::models::SignatureVector { paths: vec![vec![[0.1, 0.1], [0.9, 0.3]]], nib: [0.005, -0.003], hairline: 0.002 }),
        });
        save_annotated_pdf_plain(input.to_string_lossy().into_owned(), saved.to_string_lossy().into_owned(), vec![sig], 0, vec![]).unwrap();
        let back = read_annotations(saved.to_string_lossy().into_owned()).unwrap();
        assert!(matches!(&back[..], [Annotation::Signature(s)] if s.rotation == 270), "{back:?}");
        let _ = std::fs::remove_file(&input);
        let _ = std::fs::remove_file(&saved);
    }

    /// Every stream PDF Rider emptied must be a valid empty stream: no /Filter left.
    fn assert_emptied_streams_are_plain(path: &std::path::Path, meta_from: &std::path::Path) {
        let ids = writer::load_meta(&Document::load(meta_from).unwrap()).stream_ids;
        let doc = Document::load(path).unwrap();
        for arr in ids.values() {
            let s = doc.get_object((arr[0], arr[1] as u16)).unwrap().as_stream().unwrap();
            if s.content.is_empty() {
                assert!(s.dict.get(b"Filter").is_err(), "an empty stream must not claim to be FlateDecode-compressed");
            }
        }
    }

    #[test]
    fn deleting_a_saved_vector_signature_leaves_a_valid_empty_stream() {
        let saved = saved_with_vector_signature("delete");
        let again = std::env::temp_dir().join("pdf-rider-test-delete-again.pdf");
        save_annotated_pdf_plain(saved.to_string_lossy().into_owned(), again.to_string_lossy().into_owned(), vec![], 0, vec![]).unwrap();
        assert_emptied_streams_are_plain(&again, &saved);
        let _ = std::fs::remove_file(&saved);
        let _ = std::fs::remove_file(&again);
    }

    #[test]
    fn the_display_copy_of_a_vector_signature_has_valid_empty_streams() {
        let saved = saved_with_vector_signature("strip");
        let shown = std::env::temp_dir().join("pdf-rider-test-strip-shown.pdf");
        strip_annotation_streams(saved.to_string_lossy().into_owned(), shown.to_string_lossy().into_owned()).unwrap();
        assert_emptied_streams_are_plain(&shown, &saved);
        let _ = std::fs::remove_file(&saved);
        let _ = std::fs::remove_file(&shown);
    }

    #[test]
    fn flattens_a_file_that_already_holds_saved_annotations() {
        let saved = saved_with_vector_signature("reflatten");
        let flat = std::env::temp_dir().join("pdf-rider-test-reflatten-flat.pdf");
        // Kept: drawn exactly once (its old burn stream is redrawn, not doubled).
        let anns = read_annotations(saved.to_string_lossy().into_owned()).unwrap();
        flatten_pdf_plain(saved.to_string_lossy().into_owned(), flat.to_string_lossy().into_owned(), anns, 0, vec![])
            .expect("the old burn stream is not page content the copy must keep");
        let doc = Document::load(&flat).unwrap();
        let ops = String::from_utf8_lossy(&doc.get_page_content(*doc.get_pages().get(&1).unwrap()).unwrap()).into_owned();
        assert_eq!(ops.matches("150.0000 0 0 -150.0000").count(), 1, "the signature is drawn exactly once");
        // Deleted before flattening: gone, and that is not "lost page content".
        flatten_pdf_plain(saved.to_string_lossy().into_owned(), flat.to_string_lossy().into_owned(), vec![], 0, vec![])
            .expect("a deleted annotation is not lost page content");
        let doc = Document::load(&flat).unwrap();
        let ops = String::from_utf8_lossy(&doc.get_page_content(*doc.get_pages().get(&1).unwrap()).unwrap()).into_owned();
        assert!(!ops.contains("150.0000 0 0 -150.0000"), "the deleted signature is not drawn");
        let _ = std::fs::remove_file(&saved);
        let _ = std::fs::remove_file(&flat);
    }

    #[test]
    fn flatten_check_refuses_a_copy_that_lost_page_content() {
        let (mut doc, _) = build_nested_pdf(1, 1);
        let path = std::env::temp_dir().join("pdf-rider-test-flatten-check.pdf");
        doc.save(&path).unwrap();
        let originals = vec![(1u32, vec![b"0 0 1 rg 1 2 3 4 re f MISSING".to_vec()])];
        let err = verify_pages_kept(&path, &originals, "FLATTEN_UNSAFE").unwrap_err();
        assert!(err.starts_with("FLATTEN_UNSAFE"), "{err}");
        let _ = std::fs::remove_file(&path);
    }

    /// Build a PDF whose page tree mirrors iLovePDF/Acrobat output: a root
    /// /Pages node with several intermediate /Pages nodes, each holding several
    /// leaf /Page entries. This is the structure lopdf 0.39's delete_pages
    /// corrupts.
    fn build_nested_pdf(pages_per_group: usize, groups: usize) -> (Document, Vec<ObjectId>) {
        let mut doc = Document::new();
        doc.version = "1.7".to_string();

        // Allocate the root /Pages first so leaves can reference its (eventual) id
        // via /Parent. We'll fill in its /Kids after building intermediates.
        let root_id = doc.add_object(dictionary! {
            b"Type" => Object::Name(b"Pages".to_vec()),
            b"Kids" => Object::Array(vec![]),
            b"Count" => Object::Integer(0),
        });

        let mut intermediate_ids = Vec::new();
        let mut leaf_ids = Vec::new();

        for _ in 0..groups {
            let mid_id = doc.add_object(dictionary! {
                b"Type" => Object::Name(b"Pages".to_vec()),
                b"Parent" => Object::Reference(root_id),
                b"Kids" => Object::Array(vec![]),
                b"Count" => Object::Integer(0),
            });
            let mut kids_for_mid = Vec::new();
            for _ in 0..pages_per_group {
                let leaf_id = doc.add_object(dictionary! {
                    b"Type" => Object::Name(b"Page".to_vec()),
                    b"Parent" => Object::Reference(mid_id),
                    b"MediaBox" => Object::Array(vec![
                        Object::Integer(0), Object::Integer(0),
                        Object::Integer(612), Object::Integer(792),
                    ]),
                    b"Resources" => Object::Dictionary(lopdf::Dictionary::new()),
                });
                kids_for_mid.push(Object::Reference(leaf_id));
                leaf_ids.push(leaf_id);
            }
            if let Ok(Object::Dictionary(d)) = doc.get_object_mut(mid_id) {
                d.set(b"Kids".to_vec(), Object::Array(kids_for_mid));
                d.set(b"Count".to_vec(), Object::Integer(pages_per_group as i64));
            }
            intermediate_ids.push(mid_id);
        }

        let root_kids: Vec<Object> = intermediate_ids
            .iter()
            .copied()
            .map(Object::Reference)
            .collect();
        let total = (pages_per_group * groups) as i64;
        if let Ok(Object::Dictionary(d)) = doc.get_object_mut(root_id) {
            d.set(b"Kids".to_vec(), Object::Array(root_kids));
            d.set(b"Count".to_vec(), Object::Integer(total));
        }

        let cat_id = doc.add_object(dictionary! {
            b"Type" => Object::Name(b"Catalog".to_vec()),
            b"Pages" => Object::Reference(root_id),
        });
        doc.trailer.set(b"Root", Object::Reference(cat_id));

        (doc, leaf_ids)
    }

    /// Regression: deleting page 1 from a multi-level page tree (iLovePDF
    /// layout: root → 4 intermediates of 20 pages) used to corrupt the tree
    /// because lopdf's `delete_pages` doesn't scrub the deleted ref from every
    /// intermediate /Kids. The saved file would end up with the deleted page
    /// still referenced and other intermediates with empty Kids/Count=0.
    #[test]
    fn delete_first_page_of_multi_level_tree() {
        let (mut doc, _leaves) = build_nested_pdf(20, 4);
        assert_eq!(doc.get_pages().len(), 80);

        let input = std::env::temp_dir().join("pdf-rider-test-multilevel-in.pdf");
        let output = std::env::temp_dir().join("pdf-rider-test-multilevel-out.pdf");
        doc.save(&input).unwrap();

        modify_pages(
            input.to_string_lossy().into_owned(),
            output.to_string_lossy().into_owned(),
            vec![PageOperation { page: 1, rotation: 0, delete: true }],
        )
        .unwrap();

        let saved = Document::load(&output).unwrap();
        assert_eq!(
            saved.get_pages().len(),
            79,
            "saved file should have 79 pages after deleting page 1"
        );

        // No /Pages node should still reference 80 entries, and the catalog's
        // root /Pages must report Count=79.
        let cat_id = saved
            .trailer
            .get(b"Root")
            .and_then(|o| o.as_reference())
            .unwrap();
        let root_pages_id = saved
            .get_object(cat_id)
            .and_then(Object::as_dict)
            .and_then(|d| d.get(b"Pages"))
            .and_then(Object::as_reference)
            .unwrap();
        let root = saved
            .get_object(root_pages_id)
            .and_then(Object::as_dict)
            .unwrap();
        let root_count = root.get(b"Count").and_then(Object::as_i64).unwrap();
        assert_eq!(root_count, 79, "root /Pages Count must be 79");

        let _ = std::fs::remove_file(&input);
        let _ = std::fs::remove_file(&output);
    }

    /// split_pdf produces one PDF per range with the expected page count
    /// and reuses existing filenames safely via `-2` suffixes.
    #[test]
    fn split_pdf_produces_one_file_per_range() {
        let (mut doc, _) = build_nested_pdf(5, 2); // 10 pages
        let dir = std::env::temp_dir().join(format!(
            "pdf-rider-split-test-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let input = dir.join("in.pdf");
        doc.save(&input).unwrap();

        let ranges = vec![
            SplitRange { start: 1, end: 3 },
            SplitRange { start: 4, end: 4 },
            SplitRange { start: 5, end: 10 },
        ];
        let created = split_pdf_plain(
            input.to_string_lossy().into_owned(),
            dir.to_string_lossy().into_owned(),
            "doc".to_string(),
            ranges,
        )
        .unwrap();

        assert_eq!(created.len(), 3);
        assert!(created[0].ends_with("doc-pages-1-3.pdf"));
        assert!(created[1].ends_with("doc-page-4.pdf"));
        assert!(created[2].ends_with("doc-pages-5-10.pdf"));

        let counts: Vec<usize> = created
            .iter()
            .map(|p| Document::load(p).unwrap().get_pages().len())
            .collect();
        assert_eq!(counts, vec![3, 1, 6]);

        // Re-running the same split should append `-2` suffixes to avoid collision.
        let created2 = split_pdf_plain(
            input.to_string_lossy().into_owned(),
            dir.to_string_lossy().into_owned(),
            "doc".to_string(),
            vec![SplitRange { start: 1, end: 3 }],
        )
        .unwrap();
        assert!(created2[0].ends_with("doc-pages-1-3-2.pdf"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn split_pdf_rejects_out_of_range() {
        let (mut doc, _) = build_nested_pdf(3, 1); // 3 pages
        let dir = std::env::temp_dir().join(format!(
            "pdf-rider-split-oob-test-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let input = dir.join("in.pdf");
        doc.save(&input).unwrap();

        let err = split_pdf_plain(
            input.to_string_lossy().into_owned(),
            dir.to_string_lossy().into_owned(),
            "doc".to_string(),
            vec![SplitRange { start: 1, end: 99 }],
        )
        .unwrap_err();
        assert!(err.contains("Invalid range"), "got: {err}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Deleting a contiguous slice from the middle: 3 pages out of 20 across
    /// two intermediates must shift annotation pages correctly and leave the
    /// remaining 17 pages readable.
    #[test]
    fn delete_pages_across_intermediates() {
        let (mut doc, _) = build_nested_pdf(5, 4);
        assert_eq!(doc.get_pages().len(), 20);

        let input = std::env::temp_dir().join("pdf-rider-test-cross-in.pdf");
        let output = std::env::temp_dir().join("pdf-rider-test-cross-out.pdf");
        doc.save(&input).unwrap();

        let ops: Vec<PageOperation> = (1..=20)
            .map(|p| PageOperation {
                page: p,
                rotation: 0,
                delete: matches!(p, 5 | 6 | 7),
            })
            .collect();

        modify_pages(
            input.to_string_lossy().into_owned(),
            output.to_string_lossy().into_owned(),
            ops,
        )
        .unwrap();

        let saved = Document::load(&output).unwrap();
        assert_eq!(saved.get_pages().len(), 17);

        let _ = std::fs::remove_file(&input);
        let _ = std::fs::remove_file(&output);
    }

    /// Operations listing `order` (old page numbers, in their new order),
    /// with `deleted` dropped and `rotated` turned a quarter.
    fn ops_in_order(order: &[u32], deleted: &[u32], rotated: &[u32]) -> Vec<PageOperation> {
        order.iter().map(|&p| PageOperation {
            page: p,
            rotation: if rotated.contains(&p) { 90 } else { 0 },
            delete: deleted.contains(&p),
        }).collect()
    }

    /// The page objects of `path`, in page order.
    fn page_ids(path: &std::path::Path) -> Vec<ObjectId> {
        Document::load(path).unwrap().get_pages().into_values().collect()
    }

    fn reorder(tag: &str, doc: &mut Document, ops: Vec<PageOperation>) -> (std::path::PathBuf, std::path::PathBuf) {
        let input = std::env::temp_dir().join(format!("pdf-rider-test-reorder-{tag}-in.pdf"));
        let output = std::env::temp_dir().join(format!("pdf-rider-test-reorder-{tag}-out.pdf"));
        doc.save(&input).unwrap();
        modify_pages(input.to_string_lossy().into_owned(), output.to_string_lossy().into_owned(), ops).unwrap();
        (input, output)
    }

    #[test]
    fn pages_listed_in_a_new_order_are_saved_in_that_order() {
        let (mut doc, leaves) = build_nested_pdf(4, 1);
        let (input, output) = reorder("flat", &mut doc, ops_in_order(&[3, 1, 2, 4], &[], &[]));
        assert_eq!(page_ids(&output), vec![leaves[2], leaves[0], leaves[1], leaves[3]]);
        let saved = Document::load(&output).unwrap();
        let root = saved.catalog().unwrap().get(b"Pages").and_then(Object::as_reference).unwrap();
        assert_eq!(saved.get_dictionary(root).unwrap().get(b"Count").and_then(Object::as_i64).unwrap(), 4);
        assert!(std::fs::read(&output).unwrap().starts_with(&std::fs::read(&input).unwrap()), "an incremental update of the file");
        let _ = std::fs::remove_file(&input);
        let _ = std::fs::remove_file(&output);
    }

    #[test]
    fn pages_move_across_a_nested_page_tree_and_keep_what_they_inherited() {
        let (mut doc, leaves) = build_nested_pdf(3, 3);
        // The second group gives its pages a landscape size and a quarter turn.
        let mid = doc.get_object(leaves[3]).and_then(Object::as_dict).unwrap().get(b"Parent").and_then(Object::as_reference).unwrap();
        for &leaf in &leaves[3..6] {
            doc.get_object_mut(leaf).and_then(Object::as_dict_mut).unwrap().remove(b"MediaBox");
        }
        let d = doc.get_object_mut(mid).and_then(Object::as_dict_mut).unwrap();
        d.set("MediaBox", vec![0.into(), 0.into(), 842.into(), 595.into()]);
        d.set("Rotate", 90);

        // Page 5 (landscape, turned) to the front; page 1 last; page 9 deleted; page 2 rotated.
        let order = [5, 2, 3, 4, 6, 7, 8, 9, 1];
        let (input, output) = reorder("nested", &mut doc, ops_in_order(&order, &[9], &[2]));

        let ids = page_ids(&output);
        assert_eq!(ids, vec![leaves[4], leaves[1], leaves[2], leaves[3], leaves[5], leaves[6], leaves[7], leaves[0]]);
        let saved = Document::load(&output).unwrap();
        let first = saved.get_dictionary(ids[0]).unwrap();
        let mb: Vec<i64> = first.get(b"MediaBox").and_then(Object::as_array).unwrap().iter().map(|o| o.as_i64().unwrap()).collect();
        assert_eq!(mb, vec![0, 0, 842, 595], "the moved page keeps the size it inherited");
        assert_eq!(writer::page_rotation(&saved, ids[0]), 90, "and its turn");
        assert_eq!(writer::page_rotation(&saved, ids[1]), 90, "page 2 turned a quarter");
        assert_eq!(writer::page_rotation(&saved, ids[2]), 0);
        let _ = std::fs::remove_file(&input);
        let _ = std::fs::remove_file(&output);
    }

    #[test]
    fn pdf_rider_annotations_follow_their_pages_when_they_move() {
        use crate::pdf::models::{RectAnnotation, RgbColor};
        let (mut doc, _) = build_nested_pdf(3, 1);
        let blank = std::env::temp_dir().join("pdf-rider-test-reorder-annot-blank.pdf");
        let input = std::env::temp_dir().join("pdf-rider-test-reorder-annot-in.pdf");
        let output = std::env::temp_dir().join("pdf-rider-test-reorder-annot-out.pdf");
        doc.save(&blank).unwrap();
        let rect = |page: u32, x: f64| Annotation::Rect(RectAnnotation {
            page, x, y: 10.0, width: 20.0, height: 20.0, color: RgbColor { r: 0, g: 0, b: 0 }, stroke_width: 1.0,
        });
        save_annotated_pdf_plain(blank.to_string_lossy().into_owned(), input.to_string_lossy().into_owned(),
            vec![rect(1, 11.0), rect(3, 33.0)], 0, vec![]).unwrap();

        // 3, 1, 2: the mark of page 3 is now on page 1, that of page 1 on page 2.
        modify_pages(input.to_string_lossy().into_owned(), output.to_string_lossy().into_owned(), ops_in_order(&[3, 1, 2], &[], &[])).unwrap();
        let mut anns: Vec<(u32, f64)> = read_annotations(output.to_string_lossy().into_owned()).unwrap()
            .into_iter().map(|a| match a { Annotation::Rect(r) => (r.page, r.x), _ => unreachable!() }).collect();
        anns.sort_by_key(|a| a.0);
        assert_eq!(anns, vec![(1, 33.0), (2, 11.0)]);
        let meta = writer::load_meta(&Document::load(&output).unwrap());
        let mut stream_pages: Vec<u32> = meta.stream_ids.keys().copied().collect();
        stream_pages.sort();
        assert_eq!(stream_pages, vec![1, 2], "the drawn marks are kept with their pages");
        for p in [&blank, &input, &output] { let _ = std::fs::remove_file(p); }
    }

    #[test]
    fn links_bookmarks_and_form_fields_still_point_at_the_page_they_named() {
        let (mut doc, leaves) = build_nested_pdf(3, 1);
        // A link on page 1 to page 3, a bookmark on page 3, a field on page 2.
        let link = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Link", "Rect" => vec![0.into(), 0.into(), 10.into(), 10.into()],
            "Dest" => vec![Object::Reference(leaves[2]), "Fit".into()],
        });
        doc.get_object_mut(leaves[0]).and_then(Object::as_dict_mut).unwrap().set("Annots", vec![Object::Reference(link)]);
        let outlines = doc.new_object_id();
        let item = doc.add_object(dictionary! {
            "Title" => Object::string_literal("Annex"), "Parent" => Object::Reference(outlines),
            "Dest" => vec![Object::Reference(leaves[2]), "Fit".into()],
        });
        doc.objects.insert(outlines, Object::Dictionary(dictionary! {
            "Type" => "Outlines", "First" => Object::Reference(item), "Last" => Object::Reference(item), "Count" => 1,
        }));
        let field = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "T" => Object::string_literal("name"),
            "Rect" => vec![0.into(), 0.into(), 10.into(), 10.into()], "P" => Object::Reference(leaves[1]),
        });
        doc.get_object_mut(leaves[1]).and_then(Object::as_dict_mut).unwrap().set("Annots", vec![Object::Reference(field)]);
        let cat = doc.trailer.get(b"Root").and_then(Object::as_reference).unwrap();
        let c = doc.get_object_mut(cat).and_then(Object::as_dict_mut).unwrap();
        c.set("Outlines", Object::Reference(outlines));
        c.set("AcroForm", dictionary! { "Fields" => vec![Object::Reference(field)] });

        let (input, output) = reorder("refs", &mut doc, ops_in_order(&[3, 2, 1], &[], &[]));
        let saved = Document::load(&output).unwrap();
        let ids = page_ids(&output);
        let dest_page = |id: ObjectId| saved.get_dictionary(id).unwrap().get(b"Dest").and_then(Object::as_array).unwrap()[0].as_reference().unwrap();
        let annots = |page: ObjectId| saved.get_dictionary(page).unwrap().get(b"Annots").and_then(Object::as_array).unwrap()
            .iter().map(|o| o.as_reference().unwrap()).collect::<Vec<_>>();
        assert_eq!(annots(ids[2]), vec![link], "the link stays on the old page 1, now last");
        assert_eq!(dest_page(link), ids[0], "and leads to the old page 3, now first");
        assert_eq!(dest_page(item), ids[0], "the bookmark too");
        assert_eq!(annots(ids[1]), vec![field], "the field stays on its page");
        let _ = std::fs::remove_file(&input);
        let _ = std::fs::remove_file(&output);
    }

    #[test]
    fn a_new_order_must_name_every_page_once() {
        let (mut doc, _) = build_nested_pdf(3, 1);
        let input = std::env::temp_dir().join("pdf-rider-test-reorder-bad-in.pdf");
        let output = std::env::temp_dir().join("pdf-rider-test-reorder-bad-out.pdf");
        doc.save(&input).unwrap();
        for bad in [vec![3, 1], vec![3, 1, 1], vec![3, 1, 4]] {
            let r = modify_pages(input.to_string_lossy().into_owned(), output.to_string_lossy().into_owned(), ops_in_order(&bad, &[], &[]));
            assert!(r.is_err(), "{bad:?} is refused");
        }
        let _ = std::fs::remove_file(&input);
        let _ = std::fs::remove_file(&output);
    }
}

/// Extracts selected pages from a PDF into a new file, preserving vector text.
///
/// Implementation note: we MUST NOT round-trip through `Document::save`. lopdf
/// 0.39's full-rewrite path corrupts content streams on PDFs that use object
/// streams (`/ObjStm`) or indirect-reference `/Length` entries (typical of
/// Acrobat / iLovePDF / Word output) — text comes out garbled. We use
/// `IncrementalDocument` instead, which preserves the input bytes verbatim and
/// drops unwanted pages by mutating only the page-tree metadata in an
/// incremental update. The dropped page objects remain in the bytes but become
/// unreferenced, so viewers ignore them.
pub fn extract_pdf_pages_plain(
    input_path: String,
    output_path: String,
    pages: Vec<u32>,
) -> Result<(), String> {
    let keep: HashSet<u32> = pages.into_iter().collect();
    extract_pages_via_incremental(&input_path, &output_path, &keep)
}

/// Keeps only the pages in `keep` (1-based). Uses `IncrementalDocument` so
/// content streams stay byte-perfect. The file size is dominated by the
/// original bytes — unreferenced page objects stay in the file as orphans.
fn extract_pages_via_incremental(
    input_path: &str,
    output_path: &str,
    keep: &HashSet<u32>,
) -> Result<(), String> {
    let mut inc = load_incremental(input_path).map_err(|e| e.to_string())?;
    let total = inc.get_prev_documents().get_pages().len() as u32;

    let keeping_all = total > 0
        && keep.len() as u32 >= total
        && (1..=total).all(|p| keep.contains(&p));
    if keeping_all {
        // Byte-perfect copy — no incremental update needed.
        std::fs::copy(input_path, output_path).map_err(|e| e.to_string())?;
        return Ok(());
    }

    let delete_set: HashSet<u32> = (1..=total).filter(|p| !keep.contains(p)).collect();
    apply_page_deletions(&mut inc, &delete_set)?;
    inc.save(output_path).map_err(|e| e.to_string())?;
    Ok(())
}

/// Drops `delete_set` pages from `inc` by walking each page up to its parent,
/// removing it from /Kids, and decrementing /Count along the chain. Also
/// updates the `CCAnnot` catalog entry so editable annotations follow the page
/// renumber.
///
/// This is the same algorithm `modify_pages` uses for deletions, factored out
/// so split / extract can reuse it.
fn apply_page_deletions(
    inc: &mut IncrementalDocument,
    delete_set: &HashSet<u32>,
) -> Result<(), String> {
    if delete_set.is_empty() {
        return Ok(());
    }

    let pages = inc.get_prev_documents().get_pages();

    for &page_num in delete_set {
        let Some(&page_id) = pages.get(&page_num) else { continue };

        let direct_parent = inc
            .get_prev_documents()
            .get_object(page_id)
            .and_then(Object::as_dict)
            .and_then(|d| d.get(b"Parent"))
            .and_then(Object::as_reference)
            .map_err(|e| format!("page {page_num} has no /Parent: {e}"))?;

        inc.opt_clone_object_to_new_document(direct_parent)
            .map_err(|e| e.to_string())?;
        if let Ok(Object::Dictionary(dict)) = inc.new_document.get_object_mut(direct_parent) {
            if let Ok(Object::Array(kids)) = dict.get_mut(b"Kids") {
                kids.retain(|k| k.as_reference().ok() != Some(page_id));
            }
            let count = dict.get(b"Count").and_then(Object::as_i64).unwrap_or(0);
            dict.set(b"Count", Object::Integer(count - 1));
        }

        // Walk up the parent chain decrementing /Count.
        let mut cursor = direct_parent;
        let mut depth = 0;
        loop {
            depth += 1;
            if depth > 64 {
                break;
            }
            let next = inc
                .get_prev_documents()
                .get_object(cursor)
                .and_then(Object::as_dict)
                .and_then(|d| d.get(b"Parent"))
                .and_then(Object::as_reference);
            let Ok(next_id) = next else { break };
            if next_id == cursor {
                break;
            }
            inc.opt_clone_object_to_new_document(next_id)
                .map_err(|e| e.to_string())?;
            if let Ok(Object::Dictionary(dict)) = inc.new_document.get_object_mut(next_id) {
                let count = dict.get(b"Count").and_then(Object::as_i64).unwrap_or(0);
                dict.set(b"Count", Object::Integer(count - 1));
            }
            cursor = next_id;
        }
    }

    // Update CCAnnot metadata so editable annotations follow the page renumber.
    let mut meta = writer::load_meta(inc.get_prev_documents());
    let sorted_deleted: Vec<u32> = {
        let mut v: Vec<u32> = delete_set.iter().copied().collect();
        v.sort();
        v
    };

    meta.annotations.retain(|ann| !delete_set.contains(&ann.page()));
    for ann in &mut meta.annotations {
        let old_page = ann.page();
        let shift = sorted_deleted.iter().filter(|&&d| d < old_page).count() as u32;
        ann.set_page(old_page - shift);
    }

    let old_ids = std::mem::take(&mut meta.stream_ids);
    for (page_num, ids) in old_ids {
        if delete_set.contains(&page_num) {
            continue;
        }
        let shift = sorted_deleted.iter().filter(|&&d| d < page_num).count() as u32;
        meta.stream_ids.insert(page_num - shift, ids);
    }

    let cat_id = inc
        .get_prev_documents()
        .trailer
        .get(b"Root")
        .and_then(Object::as_reference)
        .map_err(|e| format!("No catalog: {e}"))?;
    inc.opt_clone_object_to_new_document(cat_id)
        .map_err(|e| e.to_string())?;
    writer::save_meta(&mut inc.new_document, &meta)?;

    Ok(())
}

#[derive(Debug, Serialize, Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub struct SplitRange {
    /// 1-based inclusive
    pub start: u32,
    /// 1-based inclusive
    pub end: u32,
}

/// Splits a PDF into multiple files, one per range. Each output file contains
/// the pages [start, end] (inclusive, 1-based) from `input_path`.
///
/// Output filenames: `{base_name}-pages-{start}-{end}.pdf` (or
/// `{base_name}-page-{n}.pdf` when start == end). If a file already exists,
/// `-N` is appended before the extension. Returns the list of created paths.
pub fn split_pdf_plain(
    input_path: String,
    output_dir: String,
    base_name: String,
    ranges: Vec<SplitRange>,
) -> Result<Vec<String>, String> {
    if ranges.is_empty() {
        return Err("No ranges to split".to_string());
    }

    let total = load_document(&input_path)
        .map_err(|e| e.to_string())?
        .get_pages()
        .len() as u32;

    let out_dir = std::path::PathBuf::from(&output_dir);
    if !out_dir.is_dir() {
        return Err(format!("Output directory not found: {output_dir}"));
    }

    let safe_base = sanitize_filename(&base_name);
    let mut created: Vec<String> = Vec::with_capacity(ranges.len());

    for range in &ranges {
        if range.start == 0 || range.end < range.start || range.end > total {
            return Err(format!(
                "Invalid range {}-{} (document has {total} page{})",
                range.start,
                range.end,
                if total == 1 { "" } else { "s" },
            ));
        }

        let stem = if range.start == range.end {
            format!("{safe_base}-page-{}", range.start)
        } else {
            format!("{safe_base}-pages-{}-{}", range.start, range.end)
        };
        let target = unique_path(&out_dir, &stem, "pdf");

        let keep: HashSet<u32> = (range.start..=range.end).collect();
        extract_pages_via_incremental(
            &input_path,
            target.to_string_lossy().as_ref(),
            &keep,
        )?;
        created.push(target.to_string_lossy().into_owned());
    }

    Ok(created)
}

/// Strips characters that are illegal in filenames on Windows/macOS/Linux.
fn sanitize_filename(name: &str) -> String {
    let trimmed = name.trim().trim_end_matches('.');
    let cleaned: String = trimmed
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if (c as u32) < 0x20 => '_',
            c => c,
        })
        .collect();
    if cleaned.is_empty() {
        "document".to_string()
    } else {
        cleaned
    }
}

/// Returns `{dir}/{stem}.{ext}`, appending `-N` to the stem until a free path is found.
fn unique_path(dir: &std::path::Path, stem: &str, ext: &str) -> std::path::PathBuf {
    let candidate = dir.join(format!("{stem}.{ext}"));
    if !candidate.exists() {
        return candidate;
    }
    for n in 2u32..=9999 {
        let p = dir.join(format!("{stem}-{n}.{ext}"));
        if !p.exists() {
            return p;
        }
    }
    dir.join(format!("{stem}-conflict.{ext}"))
}

/// Checks that `file_path` can be merged (a readable, unencrypted PDF with
/// pages) and returns its page count, or an error naming the file.
#[tauri::command]
pub async fn check_merge_input(file_path: String) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || crate::pdf::merge::check_input(&file_path))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod text_edit_tests {
    use super::*;
    use crate::pdf::models::{RgbColor, TextAlignment, TextAnnotation};
    use lopdf::{dictionary, Stream};

    /// A one-page invoice in Helvetica (WinAnsi, with widths), written to a temp file.
    fn invoice(tag: &str) -> String {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let widths: Vec<Object> = (32..=126).map(|_| Object::Integer(556)).collect();
        let font = doc.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica", "Encoding" => "WinAnsiEncoding",
            "FirstChar" => 32, "LastChar" => 126, "Widths" => widths,
        });
        let content = doc.add_object(Stream::new(dictionary! {}, b"BT /F1 12 Tf 72 700 Td (Invoice 2025-03-14) Tj 0 -20 Td (Total: 120.00 EUR) Tj ET".to_vec()));
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } }, "Contents" => content,
        });
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![page.into()] }));
        let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", cat);
        let path = std::env::temp_dir().join(format!("pdf-rider-test-text-edit-{tag}.pdf"));
        doc.save(&path).unwrap();
        path.to_string_lossy().into_owned()
    }

    fn tmp(name: &str) -> String {
        std::env::temp_dir().join(format!("pdf-rider-test-text-edit-{name}.pdf")).to_string_lossy().into_owned()
    }

    fn total_edit(path: &str, content: &str) -> TextEdit {
        let page = list_page_text(path.to_string(), 1).unwrap();
        let run = page.runs.iter().find(|r| r.text.starts_with("Total")).unwrap();
        TextEdit { page: 1, run: run.id, original: run.text.clone(), content: content.into() }
    }

    fn note() -> Annotation {
        Annotation::Text(TextAnnotation {
            page: 1, x: 300.0, y: 300.0, width: 100.0, content: "my note".into(), color: RgbColor { r: 0, g: 0, b: 0 },
            font_size: 10.0, bold: false, italic: false, underline: false, alignment: TextAlignment::Left, rotation: 0,
        })
    }

    fn texts(path: &str) -> Vec<String> {
        list_page_text(path.to_string(), 1).unwrap().runs.into_iter().map(|r| r.text).collect()
    }

    /// Where `needle` can still be read in the file at `path`: in its bytes, or in
    /// any object (referenced or not, streams inflated) of any of its revisions;
    /// as it is, or as a hex string (how OCR text is written).
    fn traces_of(path: &str, needle: &str) -> Vec<String> {
        let bytes = std::fs::read(path).unwrap();
        let hex: String = needle.bytes().map(|b| format!("{b:02X}")).collect();
        let forms = [needle.to_string(), hex.clone(), hex.to_lowercase()];
        let has = |b: &[u8]| forms.iter().any(|f| b.windows(f.len()).any(|w| w == f.as_bytes()));
        let mut found = Vec::new();
        if has(&bytes) {
            found.push("the file's bytes".to_string());
        }
        let ends: Vec<usize> = bytes.windows(5).enumerate().filter(|(_, w)| *w == b"%%EOF").map(|(i, _)| i + 5).collect();
        for (n, end) in ends.iter().enumerate() {
            let doc = Document::load_mem(&bytes[..*end]).unwrap();
            for (id, obj) in &doc.objects {
                let content = match obj {
                    Object::Stream(s) => s.decompressed_content().unwrap_or_else(|_| s.content.clone()),
                    other => format!("{other:?}").into_bytes(),
                };
                if has(&content) {
                    found.push(format!("object {id:?} of revision {} of {}", n + 1, ends.len()));
                }
            }
        }
        found
    }

    #[test]
    fn a_saved_text_edit_leaves_no_trace_of_the_old_text() {
        let input = invoice("trace");
        let out = tmp("trace-out");
        let edit = total_edit(&input, "Total: 135.50 EUR");
        save_edited_pdf_plain(input.clone(), out.clone(), vec![], 0, vec![], vec![edit]).unwrap();
        assert_eq!(texts(&out), ["Invoice 2025-03-14", "Total: 135.50 EUR"]);
        assert_eq!(traces_of(&out, "120.00"), Vec::<String>::new(), "the old text is gone from the saved copy");

        // A later save of the copy (an annotation added) brings nothing back.
        let later = tmp("trace-later");
        save_edited_pdf_plain(out.clone(), later.clone(), vec![note()], 0, vec![], vec![]).unwrap();
        assert_eq!(traces_of(&later, "120.00"), Vec::<String>::new());
        assert_eq!(writer::load_meta(&load_document(&later).unwrap()).annotations.len(), 1);

        // Nor does flattening with the edit.
        let flat = tmp("trace-flat");
        let edit = total_edit(&input, "Total: 135.50 EUR");
        flatten_edited_pdf_plain(input.clone(), flat.clone(), vec![note()], 0, vec![], vec![edit]).unwrap();
        assert_eq!(traces_of(&flat, "120.00"), Vec::<String>::new());
        for p in [input, out, later, flat] {
            let _ = std::fs::remove_file(p);
        }
    }

    #[test]
    fn an_edit_of_a_file_with_object_streams_leaves_no_trace_either() {
        // Acrobat / iLovePDF style: objects in object streams, a cross-reference stream.
        let mut doc = Document::load(invoice("objstm-src")).unwrap();
        let input = tmp("objstm");
        doc.save_modern(&mut std::fs::File::create(&input).unwrap()).unwrap();
        assert!(std::fs::read(&input).unwrap().windows(6).any(|w| w == b"ObjStm"));
        let out = tmp("objstm-out");
        let edit = total_edit(&input, "Total: 135.50 EUR");
        save_edited_pdf_plain(input.clone(), out.clone(), vec![note()], 0, vec![], vec![edit]).unwrap();
        assert_eq!(texts(&out), ["Invoice 2025-03-14", "Total: 135.50 EUR"]);
        assert_eq!(traces_of(&out, "120.00"), Vec::<String>::new());
        assert_eq!(writer::load_meta(&load_document(&out).unwrap()).annotations.len(), 1);
        for p in [input, out, tmp("objstm-src")] {
            let _ = std::fs::remove_file(p);
        }
    }

    #[test]
    fn an_edit_of_ocr_text_leaves_no_trace_of_it() {
        use crate::pdf::ocr_text::{add_text_layers, OcrPageText, OcrWord};
        let plain = invoice("ocr-src");
        let mut inc = load_incremental(&plain).unwrap();
        let word = |text: &str, x: f64| OcrWord { text: text.into(), x0: x, y0: 400.0, x1: x + 60.0, y1: 400.0, x2: x, y2: 412.0 };
        add_text_layers(&mut inc, &[OcrPageText { page: 1, words: vec![word("Account", 72.0), word("SECRET9", 140.0)] }]).unwrap();
        let input = tmp("ocr");
        inc.save(&input).unwrap();
        let page = list_page_text(input.clone(), 1).unwrap();
        let run = page.runs.iter().find(|r| r.text.contains("SECRET9")).expect("the OCR words are a run");
        let edit = TextEdit { page: 1, run: run.id, original: run.text.clone(), content: "Account 0000".into() };
        let out = tmp("ocr-out");
        save_edited_pdf_plain(input.clone(), out.clone(), vec![], 0, vec![], vec![edit]).unwrap();
        assert!(texts(&out).contains(&"Account 0000".to_string()), "{:?}", texts(&out));
        assert_eq!(traces_of(&out, "SECRET9"), Vec::<String>::new());
        for p in [plain, input, out] {
            let _ = std::fs::remove_file(p);
        }
    }

    /// Reproducer for the leak check: `LEAK_DIR=dir cargo test --lib edit_a_real_sample -- --ignored`
    /// edits the line holding "SECRETACCOUNT" of `dir/sample.pdf`, then saves the
    /// copy again: once with an annotation only, once with a second text edit.
    #[test]
    #[ignore]
    fn edit_a_real_sample() {
        let Ok(dir) = std::env::var("LEAK_DIR") else { return };
        let dir = std::path::PathBuf::from(dir);
        let at = |name: &str| dir.join(name).to_string_lossy().into_owned();
        let edit_of = |path: &str, needle: &str, content: &str| {
            let page = list_page_text(path.to_string(), 1).unwrap();
            let run = page.runs.iter().find(|r| r.text.contains(needle)).unwrap_or_else(|| panic!("no run with {needle}: {:?}", page.runs.iter().map(|r| &r.text).collect::<Vec<_>>()));
            TextEdit { page: 1, run: run.id, original: run.text.clone(), content: content.into() }
        };
        let (input, edited) = (at("sample.pdf"), at("sample - edited.pdf"));
        let e = edit_of(&input, "SECRETACCOUNT", "Account number 0123");
        save_edited_pdf_plain(input, edited.clone(), vec![], 0, vec![], vec![e]).unwrap();
        save_edited_pdf_plain(edited.clone(), at("sample - edited - annotated.pdf"), vec![note()], 0, vec![], vec![]).unwrap();
        let e = edit_of(&edited, "Total", "Total due: 0 EUR");
        save_edited_pdf_plain(edited.clone(), at("sample - edited twice.pdf"), vec![], 0, vec![], vec![e]).unwrap();
        println!("{:?}", texts(&edited));

        // A line with characters the document's subset font lacks: in an
        // installed font (embedded), and in a standard font as before.
        let input = at("sample.pdf");
        let e = edit_of(&input, "SECRETACCOUNT", "Account number XYZ-Q 7");
        save_edited_pdf_plain(input.clone(), at("sample - fallback installed.pdf"), vec![], 0, vec![], vec![e.clone()]).unwrap();
        crate::pdf::system_font::OFF.with(|o| o.set(true));
        save_edited_pdf_plain(input, at("sample - fallback standard.pdf"), vec![], 0, vec![], vec![e]).unwrap();
    }

    #[test]
    fn a_text_edit_is_saved_with_the_annotations_and_the_original_is_kept() {
        let input = invoice("save");
        let before = std::fs::read(&input).unwrap();
        let out = tmp("save-out");
        let edit = total_edit(&input, "Total: 135.50 EUR");
        save_edited_pdf_plain(input.clone(), out.clone(), vec![note()], 0, vec![], vec![edit]).unwrap();
        assert_eq!(std::fs::read(&input).unwrap(), before, "the source file is not changed");

        // The annotation text is not page text: only the edited page text is listed.
        assert_eq!(texts(&out), ["Invoice 2025-03-14", "Total: 135.50 EUR"]);
        let saved = load_document(&out).unwrap();
        assert_eq!(writer::load_meta(&saved).annotations.len(), 1, "the annotation stays editable");
        let all = String::from_utf8_lossy(&saved.get_page_content(saved.get_pages()[&1]).unwrap()).into_owned();
        assert!(all.contains("my note"), "the annotation is still burned in");

        // Saving the result again (an annotation moved) keeps the edited text.
        let again = tmp("save-again");
        save_edited_pdf_plain(out.clone(), again.clone(), vec![note()], 0, vec![], vec![]).unwrap();
        assert_eq!(texts(&again), ["Invoice 2025-03-14", "Total: 135.50 EUR"]);
        for p in [input, out, again] {
            let _ = std::fs::remove_file(p);
        }
    }

    #[test]
    fn a_text_edit_alone_is_written() {
        let input = invoice("alone");
        let out = tmp("alone-out");
        let edit = total_edit(&input, "");
        save_edited_pdf_plain(input.clone(), out.clone(), vec![], 0, vec![], vec![edit]).unwrap();
        assert_eq!(texts(&out), ["Invoice 2025-03-14"], "the line was removed, not copied over");
        let _ = std::fs::remove_file(input);
        let _ = std::fs::remove_file(out);
    }

    #[test]
    fn a_flattened_copy_carries_the_text_edits() {
        let input = invoice("flatten");
        let out = tmp("flatten-out");
        let edit = total_edit(&input, "Total: 99.00 EUR");
        flatten_edited_pdf_plain(input.clone(), out.clone(), vec![note()], 0, vec![], vec![edit]).unwrap();
        let text = load_document(&out).unwrap().extract_text(&[1]).unwrap();
        assert!(text.contains("99.00") && !text.contains("120.00"), "{text}");
        let _ = std::fs::remove_file(input);
        let _ = std::fs::remove_file(out);
    }

    #[test]
    fn a_protected_document_stays_protected_after_a_text_edit() {
        let plain = invoice("locked-plain");
        let locked = tmp("locked");
        crate::pdf::protect::protect(Path::new(&plain), Path::new(&locked), "secret", "").unwrap();
        let out = tmp("locked-out");
        let edit = total_edit(&plain, "Total: 1.00 EUR");
        let lock = Lock { source: locked.clone(), password: "secret".into() };
        save_annotated_pdf(plain.clone(), out.clone(), vec![], 0, vec![], Some(lock), Some(vec![edit])).unwrap();
        assert!(crate::pdf::protect::lock_info(Path::new(&out)).unwrap().needs_password);
        let opened = tmp("locked-opened");
        crate::pdf::protect::unlock(Path::new(&out), "secret", Path::new(&opened)).unwrap();
        assert!(texts(&opened).contains(&"Total: 1.00 EUR".to_string()));
        assert_eq!(traces_of(&opened, "120.00"), Vec::<String>::new(), "the old text is not kept, encrypted, in the protected copy");
        for p in [plain, locked, out, opened] {
            let _ = std::fs::remove_file(p);
        }
    }
}
