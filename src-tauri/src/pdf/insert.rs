//! Manage pages › Insert: puts pages of other PDF files, and blank pages, into
//! the open document, together with the pending moves, rotations and
//! deletions.
//!
//! The pages come in through the merge engine (pdf/merge.rs), so an inserted
//! page keeps its content as Merge keeps it: content streams, fonts and
//! images are moved over untouched, form fields join the document's form
//! (a clashing name gets a `_2` suffix), links and named destinations keep
//! working, and PDF Rider's editable annotations follow their pages. Then the
//! single, flat page tree Merge builds is put in the order asked for, pages
//! left out are dropped, and objects nothing refers to any more (the pages of
//! a source that were not inserted) are left out of the file.
//!
//! Encrypted files are refused, as by Merge: the app asks for the password
//! first and inserts from the unlocked copy (see pdf/protect.rs). The
//! document's own protection is put back when it is saved.

use std::collections::{HashMap, HashSet};

use lopdf::{dictionary, Document, Object, ObjectId};
use serde::{Deserialize, Serialize};

use super::merge;
use super::writer;

/// A page size in points.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct PageSize {
    pub width: f64,
    pub height: f64,
}

/// One page of the result, in order.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PagePlacement {
    /// The page's number in its file (1-based); not used for a blank page.
    #[serde(default)]
    pub page: u32,
    /// `None`: a page of the document; `Some(i)`: a page of `sources[i]`.
    #[serde(default)]
    pub source: Option<usize>,
    /// A new blank page of this size, instead of an existing page.
    #[serde(default)]
    pub blank: Option<PageSize>,
    /// Degrees added to the page's rotation (a multiple of 90).
    #[serde(default)]
    pub rotation: i64,
}

/// Writes to `output_path` the pages `pages`, in that order, taken from
/// `input_path` (the document), from `sources`, or new and blank. Pages of
/// the document that are not listed are dropped. `output_path` may be
/// `input_path`. Returns the page count; nothing is written on error.
pub fn assemble(input_path: &str, sources: &[String], pages: &[PagePlacement], output_path: &str) -> Result<u32, String> {
    if pages.is_empty() {
        return Err("The document must keep at least one page.".to_string());
    }
    for p in pages {
        if p.rotation.rem_euclid(90) != 0 {
            return Err(format!("A page turns by quarter turns, not by {}°.", p.rotation));
        }
        if let Some(size) = p.blank {
            let fits = |v: f64| v.is_finite() && (1.0..=MAX_PAGE_SIDE).contains(&v);
            if !fits(size.width) || !fits(size.height) {
                return Err(format!("A blank page measures from 1 to {MAX_PAGE_SIDE} points on each side."));
            }
        } else if let Some(s) = p.source.filter(|&s| s >= sources.len()) {
            return Err(format!("No file number {} to insert pages from.", s + 1));
        }
    }

    // The document, then each file pages are taken from (in the order given).
    let mut used: Vec<usize> = pages.iter().filter(|p| p.blank.is_none()).filter_map(|p| p.source).collect();
    used.sort_unstable();
    used.dedup();
    let mut inputs = vec![merge::load_input(input_path)?];
    for &s in &used {
        inputs.push(merge::load_input(&sources[s])?);
    }
    let input_of = |p: &PagePlacement| p.source.map_or(0, |s| 1 + used.binary_search(&s).expect("a used source"));
    let counts: Vec<u32> = inputs.iter().map(|i| i.doc.get_pages().len() as u32).collect();

    let mut taken: Vec<HashSet<u32>> = vec![HashSet::new(); inputs.len()];
    for p in pages.iter().filter(|p| p.blank.is_none()) {
        let k = input_of(p);
        let name = if k == 0 { "the document".to_string() } else { merge::display_name(&sources[used[k - 1]]) };
        if p.page < 1 || p.page > counts[k] {
            return Err(format!("There is no page {} in {name}.", p.page));
        }
        if !taken[k].insert(p.page) {
            return Err(format!("Page {} of {name} is listed twice.", p.page));
        }
    }
    // A file inserted in part loses its bookmarks: some would lead to pages left out.
    for (k, input) in inputs.iter_mut().enumerate().skip(1) {
        if (taken[k].len() as u32) < counts[k] {
            if let Ok(cat) = input.doc.trailer.get(b"Root").and_then(Object::as_reference) {
                if let Ok(cat) = input.doc.get_dictionary_mut(cat) {
                    cat.remove(b"Outlines");
                }
            }
        }
    }

    // Merge lays every page out, file after file, under one /Pages node.
    let mut doc = merge::merge_into_first(inputs)?;
    let offsets: Vec<u32> = counts.iter().scan(0, |sum, &n| { let at = *sum; *sum += n; Some(at) }).collect();
    let merged = doc.get_pages();
    let pages_id = doc
        .catalog()
        .and_then(|c| c.get(b"Pages"))
        .and_then(Object::as_reference)
        .map_err(|e| format!("No page tree: {e}"))?;

    let mut kids = Vec::with_capacity(pages.len());
    // Merged page number → its number in the result, for PDF Rider's annotations.
    let mut new_number: HashMap<u32, u32> = HashMap::new();
    for (i, p) in pages.iter().enumerate() {
        let id = match p.blank {
            Some(size) => doc.add_object(dictionary! {
                "Type" => "Page",
                "Parent" => pages_id,
                "MediaBox" => vec![0.into(), 0.into(), Object::Real(size.width as f32), Object::Real(size.height as f32)],
                "Resources" => dictionary! {},
            }),
            None => {
                let m = offsets[input_of(p)] + p.page;
                new_number.insert(m, i as u32 + 1);
                merged[&m]
            }
        };
        if p.rotation.rem_euclid(360) != 0 {
            let page = doc.get_dictionary_mut(id).map_err(|e| e.to_string())?;
            let current = page.get(b"Rotate").and_then(Object::as_i64).unwrap_or(0);
            page.set("Rotate", (current + p.rotation).rem_euclid(360));
        }
        kids.push(Object::Reference(id));
    }
    let count = kids.len() as u32;
    let kept: HashSet<ObjectId> = kids.iter().filter_map(|k| k.as_reference().ok()).collect();
    let left_out: HashSet<ObjectId> = merged.values().copied().filter(|id| !kept.contains(id)).collect();
    let root = doc.get_dictionary_mut(pages_id).map_err(|e| e.to_string())?;
    root.set("Count", count as i64);
    root.set("Kids", kids);
    forget_pages(&mut doc, &left_out);

    let mut meta = writer::load_meta(&doc);
    if !meta.annotations.is_empty() || !meta.stream_ids.is_empty() {
        meta.annotations.retain(|a| new_number.contains_key(&a.page()));
        for a in &mut meta.annotations {
            a.set_page(new_number[&a.page()]);
        }
        meta.stream_ids = std::mem::take(&mut meta.stream_ids)
            .into_iter()
            .filter_map(|(page, ids)| new_number.get(&page).map(|&n| (n, ids)))
            .collect();
        writer::save_meta(&mut doc, &meta)?;
    }

    // PDF Rider's annotation streams are named in its metadata by number, not by reference.
    let keep: Vec<ObjectId> = meta.stream_ids.values().map(|&[id, gen]| (id, gen as u16)).collect();
    drop_unreachable(&mut doc, &keep);
    // Its highlights and drawings are listed by id too: those of the pages left out are gone.
    let listed = meta.annot_ids.len();
    meta.annot_ids.retain(|&[id, gen]| doc.objects.contains_key(&(id, gen as u16)));
    if meta.annot_ids.len() < listed {
        // save_meta adds a new object: the one it replaces goes.
        let old = doc.catalog().ok().and_then(|c| c.get(b"CCAnnot").ok()).and_then(|m| m.as_reference().ok());
        writer::save_meta(&mut doc, &meta)?;
        if let Some(old) = old {
            doc.objects.remove(&old);
        }
    }
    merge::write_document(&mut doc, output_path)?;
    Ok(count)
}

/// Takes out what still leads to the pages `left_out`, which would keep them
/// in the file: the form fields whose widgets are all on those pages (and
/// those widgets, from a field that also has some on pages kept), the named
/// destinations to them, and an opening view on one of them.
fn forget_pages(doc: &mut Document, left_out: &HashSet<ObjectId>) {
    if left_out.is_empty() {
        return;
    }
    let mut widgets: HashSet<ObjectId> = HashSet::new();
    for &page in left_out {
        let annots = doc.get_dictionary(page).ok().and_then(|p| p.get(b"Annots").ok()).cloned();
        let annots = match annots {
            Some(Object::Reference(id)) => doc.get_object(id).ok().and_then(|o| o.as_array().ok()).cloned().unwrap_or_default(),
            Some(Object::Array(a)) => a,
            _ => Vec::new(),
        };
        widgets.extend(annots.iter().filter_map(|a| a.as_reference().ok()));
    }
    let on_left_out = |doc: &Document, id: ObjectId| {
        widgets.contains(&id) || doc.get_dictionary(id).ok().and_then(|d| d.get(b"P").ok()).and_then(|p| p.as_reference().ok()).is_some_and(|p| left_out.contains(&p))
    };
    /// Whether `field` keeps a widget on a page kept, dropping its kids that do not.
    fn keep_field(doc: &mut Document, field: ObjectId, on_left_out: &dyn Fn(&Document, ObjectId) -> bool, removed: &mut HashSet<ObjectId>) -> bool {
        let kids = doc.get_dictionary(field).ok().and_then(|d| d.get(b"Kids").ok()).and_then(|k| k.as_array().ok()).cloned();
        let keep = match kids {
            Some(kids) if !kids.is_empty() => {
                let kept: Vec<Object> = kids.into_iter().filter(|k| k.as_reference().map_or(true, |id| keep_field(doc, id, on_left_out, removed))).collect();
                let any = !kept.is_empty();
                if let Ok(d) = doc.get_dictionary_mut(field) {
                    d.set("Kids", kept);
                }
                any
            }
            _ => !on_left_out(doc, field),
        };
        if !keep {
            removed.insert(field);
        }
        keep
    }

    // The form: its fields, and the calculation order that lists them.
    let form_id = doc.catalog().ok().and_then(|c| c.get(b"AcroForm").ok()).and_then(|f| f.as_reference().ok());
    let form = match form_id {
        Some(id) => doc.get_dictionary(id).ok().cloned(),
        None => doc.catalog().ok().and_then(|c| c.get(b"AcroForm").ok()).and_then(|f| f.as_dict().ok()).cloned(),
    };
    if let Some(mut form) = form {
        let mut removed = HashSet::new();
        let fields = form.get(b"Fields").ok().and_then(|f| f.as_array().ok()).cloned().unwrap_or_default();
        let fields: Vec<Object> = fields.into_iter().filter(|f| f.as_reference().map_or(true, |id| keep_field(doc, id, &on_left_out, &mut removed))).collect();
        form.set("Fields", fields);
        if let Ok(co) = form.get(b"CO").and_then(Object::as_array) {
            let co: Vec<Object> = co.iter().filter(|f| f.as_reference().map_or(true, |id| !removed.contains(&id))).cloned().collect();
            form.set("CO", co);
        }
        match form_id {
            Some(id) => { doc.objects.insert(id, Object::Dictionary(form)); }
            None => { if let Ok(cat) = doc.catalog_mut() { cat.set("AcroForm", form); } }
        }
    }

    // A destination: [page …], or a dictionary with one under /D.
    let leads_to_left_out = |doc: &Document, dest: &Object| {
        let dest = match dest { Object::Reference(id) => doc.get_object(*id).ok(), o => Some(o) };
        let dest = match dest { Some(Object::Dictionary(d)) => d.get(b"D").ok(), o => o };
        let dest = match dest { Some(Object::Reference(id)) => doc.get_object(*id).ok(), o => o };
        dest.and_then(|d| d.as_array().ok()).and_then(|a| a.first()).and_then(|p| p.as_reference().ok()).is_some_and(|p| left_out.contains(&p))
    };
    // The named destinations Merge writes: a flat /Names /Dests tree, and /Dests.
    let names = doc.catalog().ok().and_then(|c| c.get(b"Names").ok()).and_then(|n| n.as_dict().ok()).and_then(|n| n.get(b"Dests").ok()).and_then(|t| t.as_reference().ok());
    if let Some(tree) = names {
        if let Some(entries) = doc.get_dictionary(tree).ok().and_then(|t| t.get(b"Names").ok()).and_then(|n| n.as_array().ok()).cloned() {
            let kept: Vec<Object> = entries.chunks(2).filter(|kv| kv.len() == 2 && !leads_to_left_out(doc, &kv[1])).flatten().cloned().collect();
            if let Ok(t) = doc.get_dictionary_mut(tree) {
                t.set("Names", kept);
            }
        }
    }
    let dests = doc.catalog().ok().and_then(|c| c.get(b"Dests").ok()).and_then(|d| d.as_reference().ok());
    if let Some(dests) = dests {
        if let Some(entries) = doc.get_dictionary(dests).ok().cloned() {
            let gone: Vec<Vec<u8>> = entries.iter().filter(|(_, v)| leads_to_left_out(doc, v)).map(|(k, _)| k.clone()).collect();
            if let Ok(d) = doc.get_dictionary_mut(dests) {
                gone.iter().for_each(|k| { d.remove(k); });
            }
        }
    }
    // An opening view on a page left out: the file opens on its first page.
    let open = doc.catalog().ok().and_then(|c| c.get(b"OpenAction").ok()).cloned();
    if open.is_some_and(|o| leads_to_left_out(doc, &o)) {
        if let Ok(cat) = doc.catalog_mut() {
            cat.remove(b"OpenAction");
        }
    }
}

/// The largest page side PDF allows (200 inches, ISO 32000-1 annex C).
const MAX_PAGE_SIDE: f64 = 14_400.0;

/// Removes the objects nothing leads to from the trailer (or from `keep`):
/// the pages left out, with the content, fonts and images only they used.
fn drop_unreachable(doc: &mut Document, keep: &[ObjectId]) {
    fn refs(obj: &Object, out: &mut Vec<ObjectId>) {
        match obj {
            Object::Reference(id) => out.push(*id),
            Object::Array(items) => items.iter().for_each(|o| refs(o, out)),
            Object::Dictionary(d) => d.iter().for_each(|(_, o)| refs(o, out)),
            Object::Stream(s) => s.dict.iter().for_each(|(_, o)| refs(o, out)),
            _ => {}
        }
    }
    let mut stack = keep.to_vec();
    doc.trailer.iter().for_each(|(_, o)| refs(o, &mut stack));
    let mut seen = HashSet::new();
    while let Some(id) = stack.pop() {
        if seen.insert(id) {
            if let Some(obj) = doc.objects.get(&id) {
                refs(obj, &mut stack);
            }
        }
    }
    doc.objects.retain(|id, _| seen.contains(id));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::merge::tests::{
        add_editable_annotation, add_outline, build_doc, catalog_mut, content_for, encrypt, ints, page_attr, save, simple, Group, TempDir, A4, A5,
        LETTER_LANDSCAPE,
    };

    fn doc_page(page: u32) -> PagePlacement {
        PagePlacement { page, ..Default::default() }
    }

    fn src_page(source: usize, page: u32) -> PagePlacement {
        PagePlacement { page, source: Some(source), ..Default::default() }
    }

    fn blank(width: f64, height: f64) -> PagePlacement {
        PagePlacement { blank: Some(PageSize { width, height }), ..Default::default() }
    }

    /// The marker text of each page, in order ("" for a page without content).
    fn markers(doc: &Document) -> Vec<String> {
        doc.get_pages()
            .values()
            .map(|&id| {
                let s = String::from_utf8_lossy(&doc.get_page_content(id).unwrap_or_default()).into_owned();
                match (s.find('('), s.find(')')) {
                    (Some(a), Some(b)) => s[a + 1..b].to_string(),
                    _ => String::new(),
                }
            })
            .collect()
    }

    /// The document (A1..A3, A4 size) and an annex (B1, B2, A5 size), saved in `dir`.
    fn files(dir: &TempDir) -> (String, String) {
        let (mut a, _) = simple(A4, 0, &["A1", "A2", "A3"]);
        let (mut b, _) = simple(A5, 0, &["B1", "B2"]);
        let (pa, pb) = (dir.path("report.pdf"), dir.path("annex.pdf"));
        save(&mut a, &pa);
        save(&mut b, &pb);
        (pa, pb)
    }

    #[test]
    fn inserts_every_page_of_a_file_after_a_page() {
        let dir = TempDir::new("insert-all");
        let (pa, pb) = files(&dir);
        let out = dir.path("out.pdf");
        let pages = [doc_page(1), doc_page(2), src_page(0, 1), src_page(0, 2), doc_page(3)];

        let count = assemble(&pa, &[pb], &pages, &out).unwrap();
        assert_eq!(count, 5);
        let doc = Document::load(&out).unwrap();
        assert_eq!(markers(&doc), ["A1", "A2", "B1", "B2", "A3"]);
        // Each page keeps its size, and its font.
        let ids: Vec<ObjectId> = doc.get_pages().values().copied().collect();
        let sizes: Vec<Vec<i64>> = ids.iter().map(|&p| ints(&page_attr(&doc, p, b"MediaBox"))).collect();
        assert_eq!(sizes, [A4.to_vec(), A4.to_vec(), A5.to_vec(), A5.to_vec(), A4.to_vec()]);
        for &p in &ids {
            assert!(page_attr(&doc, p, b"Resources").as_dict().unwrap().get(b"Font").is_ok());
        }
    }

    #[test]
    fn inserts_a_choice_of_pages_and_leaves_the_others_out_of_the_file() {
        let dir = TempDir::new("insert-range");
        let (pa, pb) = files(&dir);
        let out = dir.path("out.pdf");

        assemble(&pa, &[pb], &[src_page(0, 2), doc_page(1), doc_page(2), doc_page(3)], &out).unwrap();
        let doc = Document::load(&out).unwrap();
        assert_eq!(markers(&doc), ["B2", "A1", "A2", "A3"]);
        // Page B1 was not inserted: its content is not in the file at all.
        let b1 = content_for("B1");
        let leftover = doc.objects.values().any(|o| o.as_stream().map(|s| s.content == b1).unwrap_or(false));
        assert!(!leftover, "the pages not inserted are dropped from the file");
    }

    /// PDF Rider's highlights and drawings (standard annotations, listed by id in
    /// its metadata) stay with the pages kept; the ids of those on a page left
    /// out leave the list along with the objects.
    #[test]
    fn keeps_the_highlights_of_the_pages_kept_only() {
        let dir = TempDir::new("insert-markup");
        let (mut a, la) = simple(A4, 0, &["A1", "A2"]);
        let mut ids = Vec::new();
        for &page in &la {
            let annot = a.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Highlight", "P" => page });
            a.get_object_mut(page).unwrap().as_dict_mut().unwrap().set("Annots", vec![Object::Reference(annot)]);
            ids.push([annot.0, annot.1 as u32]);
        }
        writer::save_meta(&mut a, &writer::AnnotationMeta { annot_ids: ids, ..Default::default() }).unwrap();
        let pa = dir.path("a.pdf");
        save(&mut a, &pa);
        let out = dir.path("out.pdf");

        assemble(&pa, &[], &[doc_page(1), blank(595.0, 842.0)], &out).unwrap();
        let doc = Document::load(&out).unwrap();
        let ids = writer::load_meta(&doc).annot_ids;
        assert_eq!(ids.len(), 1, "only the highlight of page A1 is listed");
        let d = doc.get_dictionary((ids[0][0], ids[0][1] as u16)).unwrap();
        assert_eq!(d.get(b"Subtype").unwrap().as_name().unwrap(), b"Highlight");
        let first = doc.get_pages()[&1];
        assert_eq!(d.get(b"P").unwrap().as_reference().unwrap(), first, "it is the highlight of the page kept");
        let metas = doc.objects.values().filter(|o| o.as_stream().map(|s| s.content.starts_with(b"{")).unwrap_or(false)).count();
        assert_eq!(metas, 1, "one copy of PDF Rider's metadata in the file");
    }

    /// A document that opens on a page deleted along with an insertion opens on
    /// its first page; one that opens on a page kept still does.
    #[test]
    fn opens_on_a_page_kept() {
        let dir = TempDir::new("insert-open-action");
        for (opens_on, deleted, kept) in [(1usize, true, false), (0, true, true)] {
            let (mut a, la) = simple(A4, 0, &["A1", "A2"]);
            catalog_mut(&mut a).set("OpenAction", dictionary! { "S" => "GoTo", "D" => vec![Object::Reference(la[opens_on]), "Fit".into()] });
            let pa = dir.path("a.pdf");
            save(&mut a, &pa);
            let out = dir.path("out.pdf");
            let pages = if deleted { vec![doc_page(1), blank(595.0, 842.0)] } else { vec![doc_page(1), doc_page(2), blank(595.0, 842.0)] };
            assemble(&pa, &[], &pages, &out).unwrap();
            let doc = Document::load(&out).unwrap();
            assert_eq!(doc.catalog().unwrap().get(b"OpenAction").is_ok(), kept, "opening on page {}", opens_on + 1);
            assert!(!doc.objects.values().any(|o| o.as_stream().map(|s| s.content == content_for("A2")).unwrap_or(false)), "page A2 is not in the file");
        }
    }

    /// The form fields and named destinations of the pages left out go with
    /// them: no field without a page in the form, and no page kept in the
    /// file because a field or a destination still points to it.
    #[test]
    fn leaves_out_the_fields_and_destinations_of_the_pages_left_out() {
        let dir = TempDir::new("insert-range-form");
        let (pa, _) = files(&dir);
        let (mut b, lb) = simple(A5, 0, &["B1", "B2"]);
        let mut fields = Vec::new();
        for (name, &page) in ["kept", "left"].iter().zip(&lb) {
            let field = b.add_object(dictionary! {
                "FT" => "Tx", "T" => Object::string_literal(*name),
                "Type" => "Annot", "Subtype" => "Widget",
                "Rect" => vec![10.into(), 10.into(), 100.into(), 30.into()], "P" => page,
            });
            b.get_object_mut(page).unwrap().as_dict_mut().unwrap().set("Annots", vec![Object::Reference(field)]);
            fields.push(Object::Reference(field));
        }
        // A radio group with a button on each page keeps the button on the page inserted.
        let group = b.add_object(dictionary! { "FT" => "Btn", "T" => Object::string_literal("choice") });
        let mut buttons = Vec::new();
        for &page in &lb {
            let button = b.add_object(dictionary! {
                "Type" => "Annot", "Subtype" => "Widget", "Parent" => group,
                "Rect" => vec![10.into(), 40.into(), 20.into(), 50.into()], "P" => page,
            });
            b.get_object_mut(page).unwrap().as_dict_mut().unwrap().get_mut(b"Annots").unwrap().as_array_mut().unwrap().push(Object::Reference(button));
            buttons.push(Object::Reference(button));
        }
        b.get_object_mut(group).unwrap().as_dict_mut().unwrap().set("Kids", buttons.clone());
        fields.push(Object::Reference(group));
        catalog_mut(&mut b).set("AcroForm", dictionary! { "Fields" => fields.clone(), "CO" => fields });
        let dests = b.add_object(dictionary! { "Names" => vec![
            Object::string_literal("first"), vec![Object::Reference(lb[0]), "Fit".into()].into(),
            Object::string_literal("second"), vec![Object::Reference(lb[1]), "Fit".into()].into(),
        ] });
        catalog_mut(&mut b).set("Names", dictionary! { "Dests" => dests });
        let pb = dir.path("form.pdf");
        save(&mut b, &pb);
        let out = dir.path("out.pdf");

        assemble(&pa, &[pb], &[doc_page(1), src_page(0, 1)], &out).unwrap();
        let doc = Document::load(&out).unwrap();
        assert_eq!(markers(&doc), ["A1", "B1"]);
        let b2 = content_for("B2");
        assert!(!doc.objects.values().any(|o| o.as_stream().map(|s| s.content == b2).unwrap_or(false)), "page B2 is not in the file");
        let form = match doc.catalog().unwrap().get(b"AcroForm").unwrap() { Object::Reference(id) => doc.get_dictionary(*id).unwrap(), o => o.as_dict().unwrap() };
        let name = |o: &Object| String::from_utf8_lossy(doc.get_dictionary(o.as_reference().unwrap()).unwrap().get(b"T").unwrap().as_str().unwrap()).into_owned();
        let names: Vec<String> = form.get(b"Fields").unwrap().as_array().unwrap().iter().map(name).collect();
        assert_eq!(names, ["kept", "choice"]);
        let co: Vec<String> = form.get(b"CO").unwrap().as_array().unwrap().iter().map(name).collect();
        assert_eq!(co, ["kept", "choice"]);
        let group = form.get(b"Fields").unwrap().as_array().unwrap()[1].as_reference().unwrap();
        assert_eq!(doc.get_dictionary(group).unwrap().get(b"Kids").unwrap().as_array().unwrap().len(), 1, "only the button of page B1");
        let cat = doc.catalog().unwrap();
        let names = match cat.get(b"Names").unwrap() { Object::Reference(id) => doc.get_dictionary(*id).unwrap(), o => o.as_dict().unwrap() };
        let tree = doc.get_dictionary(names.get(b"Dests").unwrap().as_reference().unwrap()).unwrap();
        let dests: Vec<String> = tree.get(b"Names").unwrap().as_array().unwrap().chunks(2).map(|kv| String::from_utf8_lossy(kv[0].as_str().unwrap()).into_owned()).collect();
        assert_eq!(dests, ["first"], "the destination to page B2 goes with it");
    }

    #[test]
    fn inserts_a_blank_page_of_the_size_given() {
        let dir = TempDir::new("insert-blank");
        let (pa, _) = files(&dir);
        let out = dir.path("out.pdf");

        assemble(&pa, &[], &[doc_page(1), blank(792.0, 612.0), doc_page(2), doc_page(3)], &out).unwrap();
        let doc = Document::load(&out).unwrap();
        assert_eq!(markers(&doc), ["A1", "", "A2", "A3"]);
        let id = doc.get_pages()[&2];
        assert_eq!(ints(&page_attr(&doc, id, b"MediaBox")), LETTER_LANDSCAPE.to_vec());
        assert!(doc.get_page_content(id).unwrap_or_default().is_empty(), "nothing drawn on it");
    }

    #[test]
    fn applies_moves_rotations_and_deletions_with_the_insertion() {
        let dir = TempDir::new("insert-ops");
        let (pa, pb) = files(&dir);
        let out = dir.path("out.pdf");
        let pages = [
            doc_page(3),
            PagePlacement { rotation: 90, ..src_page(0, 1) },
            PagePlacement { rotation: 180, ..doc_page(1) },
            PagePlacement { rotation: 270, ..blank(595.0, 842.0) },
        ]; // page 2 deleted

        assert_eq!(assemble(&pa, &[pb], &pages, &out).unwrap(), 4);
        let doc = Document::load(&out).unwrap();
        assert_eq!(markers(&doc), ["A3", "B1", "A1", ""]);
        let rot: Vec<i64> = doc.get_pages().values().map(|&p| page_attr(&doc, p, b"Rotate").as_i64().unwrap_or(0)).collect();
        assert_eq!(rot, [0, 90, 180, 270]);
    }

    #[test]
    fn adds_to_the_rotation_a_page_already_has() {
        let dir = TempDir::new("insert-rotate");
        let (mut a, _) = build_doc(&[Group { media: A4, rotate: 90, markers: vec!["A1"] }]);
        let pa = dir.path("a.pdf");
        save(&mut a, &pa);
        let out = dir.path("out.pdf");

        assemble(&pa, &[], &[PagePlacement { rotation: 90, ..doc_page(1) }, blank(100.0, 100.0)], &out).unwrap();
        let doc = Document::load(&out).unwrap();
        assert_eq!(page_attr(&doc, doc.get_pages()[&1], b"Rotate").as_i64().unwrap(), 180);
    }

    #[test]
    fn inserts_the_same_file_twice() {
        let dir = TempDir::new("insert-twice");
        let (pa, pb) = files(&dir);
        let out = dir.path("out.pdf");

        assemble(&pa, &[pb.clone(), pb], &[src_page(1, 1), doc_page(1), doc_page(2), doc_page(3), src_page(0, 1)], &out).unwrap();
        let doc = Document::load(&out).unwrap();
        assert_eq!(markers(&doc), ["B1", "A1", "A2", "A3", "B1"]);
        let ids: HashSet<ObjectId> = doc.get_pages().values().copied().collect();
        assert_eq!(ids.len(), 5, "each page is its own object");
    }

    #[test]
    fn may_write_over_its_input() {
        let dir = TempDir::new("insert-overwrite");
        let (pa, pb) = files(&dir);
        assemble(&pa, &[pb], &[doc_page(1), src_page(0, 1), doc_page(2), doc_page(3)], &pa).unwrap();
        assert_eq!(markers(&Document::load(&pa).unwrap()), ["A1", "B1", "A2", "A3"]);
    }

    #[test]
    fn keeps_pdf_rider_annotations_on_their_pages() {
        let dir = TempDir::new("insert-annots");
        let (mut a, _) = simple(A4, 0, &["A1", "A2"]);
        add_editable_annotation(&mut a, 2);
        let (mut b, _) = simple(A5, 0, &["B1", "B2"]);
        add_editable_annotation(&mut b, 2);
        let (pa, pb) = (dir.path("a.pdf"), dir.path("b.pdf"));
        save(&mut a, &pa);
        save(&mut b, &pb);
        let out = dir.path("out.pdf");

        // B2 first, then A2, a blank page, A1.
        assemble(&pa, &[pb], &[src_page(0, 2), doc_page(2), blank(595.0, 842.0), doc_page(1)], &out).unwrap();
        let doc = Document::load(&out).unwrap();
        let meta = writer::load_meta(&doc);
        let mut pages: Vec<u32> = meta.annotations.iter().map(|a| a.page()).collect();
        pages.sort();
        assert_eq!(pages, [1, 2]);
        let mut stream_pages: Vec<u32> = meta.stream_ids.keys().copied().collect();
        stream_pages.sort();
        assert_eq!(stream_pages, [1, 2]);
        for [id, gen] in meta.stream_ids.values() {
            let s = doc.get_object((*id, *gen as u16)).unwrap().as_stream().unwrap();
            assert_eq!(s.content, b"% burned");
        }
    }

    #[test]
    fn drops_the_annotations_of_pages_left_out() {
        let dir = TempDir::new("insert-annots-drop");
        let (mut a, _) = simple(A4, 0, &["A1", "A2"]);
        add_editable_annotation(&mut a, 1);
        let pa = dir.path("a.pdf");
        save(&mut a, &pa);
        let out = dir.path("out.pdf");

        assemble(&pa, &[], &[doc_page(2), blank(10.0, 10.0)], &out).unwrap();
        let meta = writer::load_meta(&Document::load(&out).unwrap());
        assert!(meta.annotations.is_empty() && meta.stream_ids.is_empty());
    }

    /// Adds a text field named `name` with its widget on `page`.
    fn add_field(doc: &mut Document, page: ObjectId, name: &str) {
        let field = doc.add_object(dictionary! {
            "FT" => "Tx", "T" => Object::string_literal(name), "V" => Object::string_literal("x"),
            "Type" => "Annot", "Subtype" => "Widget", "Rect" => vec![0.into(), 0.into(), 100.into(), 20.into()], "P" => page,
        });
        doc.get_dictionary_mut(page).unwrap().set("Annots", vec![Object::Reference(field)]);
        catalog_mut(doc).set("AcroForm", dictionary! { "Fields" => vec![Object::Reference(field)] });
    }

    #[test]
    fn keeps_the_form_fields_of_inserted_pages() {
        let dir = TempDir::new("insert-form");
        let (mut a, la) = simple(A4, 0, &["A1"]);
        add_field(&mut a, la[0], "name");
        let (mut b, lb) = simple(A5, 0, &["B1"]);
        add_field(&mut b, lb[0], "name");
        let (pa, pb) = (dir.path("a.pdf"), dir.path("b.pdf"));
        save(&mut a, &pa);
        save(&mut b, &pb);
        let out = dir.path("out.pdf");

        assemble(&pa, &[pb], &[doc_page(1), src_page(0, 1)], &out).unwrap();
        let doc = Document::load(&out).unwrap();
        let form = doc.catalog().unwrap().get(b"AcroForm").unwrap().as_dict().unwrap();
        let names: Vec<String> = form.get(b"Fields").unwrap().as_array().unwrap().iter()
            .map(|f| {
                let d = doc.get_dictionary(f.as_reference().unwrap()).unwrap();
                String::from_utf8_lossy(d.get(b"T").unwrap().as_str().unwrap()).into_owned()
            })
            .collect();
        assert_eq!(names, ["name", "name_2"]);
        // The inserted page still shows its field.
        let page = doc.get_dictionary(doc.get_pages()[&2]).unwrap();
        assert_eq!(page.get(b"Annots").unwrap().as_array().unwrap().len(), 1);
    }

    #[test]
    fn keeps_bookmarks_of_a_file_inserted_whole_only() {
        let dir = TempDir::new("insert-outlines");
        let (mut a, la) = simple(A4, 0, &["A1"]);
        add_outline(&mut a, "Report", la[0]);
        let (mut b, lb) = simple(A5, 0, &["B1", "B2"]);
        add_outline(&mut b, "Annex", lb[0]);
        let (pa, pb) = (dir.path("a.pdf"), dir.path("b.pdf"));
        save(&mut a, &pa);
        save(&mut b, &pb);
        let titles = |path: &str| -> Vec<String> {
            let doc = Document::load(path).unwrap();
            let Ok(root) = doc.catalog().unwrap().get(b"Outlines").and_then(Object::as_reference) else { return vec![] };
            let mut cur = doc.get_dictionary(root).unwrap().get(b"First").and_then(Object::as_reference).ok();
            let mut out = vec![];
            while let Some(id) = cur {
                let item = doc.get_dictionary(id).unwrap();
                out.push(String::from_utf8_lossy(item.get(b"Title").unwrap().as_str().unwrap()).into_owned());
                cur = item.get(b"Next").and_then(Object::as_reference).ok();
            }
            out
        };

        let whole = dir.path("whole.pdf");
        assemble(&pa, std::slice::from_ref(&pb), &[doc_page(1), src_page(0, 1), src_page(0, 2)], &whole).unwrap();
        assert_eq!(titles(&whole), ["Report", "Annex"]);

        // Only page 2: the annex's bookmark (to its page 1) would lead nowhere.
        let part = dir.path("part.pdf");
        assemble(&pa, &[pb], &[doc_page(1), src_page(0, 2)], &part).unwrap();
        assert_eq!(titles(&part), ["Report"]);
    }

    /// A document saved with object streams (Acrobat / iLovePDF style) keeps its content byte for byte.
    #[test]
    fn keeps_the_content_of_an_object_stream_document() {
        let dir = TempDir::new("insert-objstm");
        let (mut a, _) = simple(A4, 0, &["A1", "A2"]);
        let pa = dir.path("a.pdf");
        let mut file = std::fs::File::create(&pa).unwrap();
        a.save_modern(&mut file).unwrap();
        drop(file);
        assert!(std::fs::read(&pa).unwrap().windows(6).any(|w| w == b"ObjStm"));
        let out = dir.path("out.pdf");

        assemble(&pa, &[], &[doc_page(2), blank(595.0, 842.0), doc_page(1)], &out).unwrap();
        let doc = Document::load(&out).unwrap();
        assert_eq!(markers(&doc), ["A2", "", "A1"]);
        assert_eq!(doc.get_page_content(doc.get_pages()[&3]).unwrap(), content_for("A1"));
    }

    /// Inserting a page edits the document: what its catalog holds besides the
    /// page tree (attachments, tags, language, page layout) stays.
    #[test]
    fn keeps_what_the_document_holds_besides_its_pages() {
        let dir = TempDir::new("insert-catalog");
        let (mut a, la) = simple(A4, 0, &["A1"]);
        let attachment = a.add_object(lopdf::Stream::new(dictionary! { "Type" => "EmbeddedFile" }, b"invoice data".to_vec()));
        let spec = a.add_object(dictionary! { "Type" => "Filespec", "F" => Object::string_literal("invoice.xml"), "EF" => dictionary! { "F" => attachment } });
        let struct_root = a.add_object(dictionary! { "Type" => "StructTreeRoot", "K" => dictionary! { "S" => "Document", "Pg" => la[0] } });
        add_outline(&mut a, "Report", la[0]);
        let cat = catalog_mut(&mut a);
        cat.set("Names", dictionary! { "EmbeddedFiles" => dictionary! { "Names" => vec![Object::string_literal("invoice.xml"), Object::Reference(spec)] } });
        cat.set("StructTreeRoot", struct_root);
        cat.set("MarkInfo", dictionary! { "Marked" => true });
        cat.set("Lang", Object::string_literal("fr-FR"));
        cat.set("PageLayout", "TwoColumnLeft");
        let pa = dir.path("a.pdf");
        save(&mut a, &pa);
        let (_, pb) = files(&dir);
        let out = dir.path("out.pdf");

        assemble(&pa, &[pb], &[doc_page(1), src_page(0, 1), blank(595.0, 842.0)], &out).unwrap();
        let doc = Document::load(&out).unwrap();
        let cat = doc.catalog().unwrap();
        let names = cat.get(b"Names").and_then(|n| match n { Object::Reference(id) => doc.get_dictionary(*id), o => o.as_dict() }).unwrap();
        let files = names.get(b"EmbeddedFiles").unwrap().as_dict().unwrap().get(b"Names").unwrap().as_array().unwrap();
        let spec = doc.get_dictionary(files[1].as_reference().unwrap()).unwrap();
        let ef = spec.get(b"EF").unwrap().as_dict().unwrap().get(b"F").unwrap().as_reference().unwrap();
        assert_eq!(doc.get_object(ef).unwrap().as_stream().unwrap().content, b"invoice data", "the attachment stays");
        assert!(cat.get(b"StructTreeRoot").is_ok() && cat.get(b"MarkInfo").is_ok(), "the tags stay");
        assert_eq!(cat.get(b"Lang").unwrap().as_str().unwrap(), b"fr-FR");
        assert_eq!(cat.get(b"PageLayout").unwrap().as_name().unwrap(), b"TwoColumnLeft");
        assert!(cat.get(b"Outlines").is_ok(), "the bookmarks stay");
        // Page labels would number the pages as they were: dropped, as Merge drops them.
    }

    #[test]
    fn refuses_a_damaged_file_with_the_reason() {
        let dir = TempDir::new("insert-damaged");
        let (pa, _) = files(&dir);
        let bad = dir.path("scan.pdf");
        std::fs::write(&bad, b"%PDF-1.7 this is not a PDF").unwrap();
        let out = dir.path("out.pdf");

        let err = assemble(&pa, &[bad], &[doc_page(1), src_page(0, 1)], &out).unwrap_err();
        assert!(err.contains("scan.pdf") && err.contains("not a valid PDF or is damaged"), "got: {err}");
        assert!(!std::path::Path::new(&out).exists(), "nothing written");
    }

    #[test]
    fn refuses_an_encrypted_file() {
        let dir = TempDir::new("insert-encrypted");
        let (pa, _) = files(&dir);
        let (mut locked, _) = simple(A4, 0, &["L1"]);
        encrypt(&mut locked, "secret");
        let pl = dir.path("locked.pdf");
        save(&mut locked, &pl);

        let err = assemble(&pa, &[pl], &[doc_page(1), src_page(0, 1)], &dir.path("out.pdf")).unwrap_err();
        assert!(err.contains("locked.pdf") && err.contains("encrypted"), "got: {err}");
    }

    #[test]
    fn refuses_pages_that_do_not_exist() {
        let dir = TempDir::new("insert-bad");
        let (pa, pb) = files(&dir);
        let out = dir.path("out.pdf");
        let sources = [pb];
        for (pages, why) in [
            (vec![], "no page"),
            (vec![doc_page(4)], "page 4 of a 3-page document"),
            (vec![doc_page(1), src_page(0, 3)], "page 3 of a 2-page file"),
            (vec![doc_page(1), src_page(1, 1)], "a file not given"),
            (vec![doc_page(1), doc_page(1)], "a page twice"),
            (vec![doc_page(1), blank(0.0, 842.0)], "a blank page without width"),
            (vec![doc_page(1), blank(f64::NAN, 842.0)], "a blank page of no size"),
            (vec![doc_page(1), blank(20000.0, 842.0)], "a blank page larger than PDF allows"),
            (vec![PagePlacement { rotation: 45, ..doc_page(1) }], "a rotation that is not a quarter turn"),
        ] {
            assert!(assemble(&pa, &sources, &pages, &out).is_err(), "{why} is refused");
            assert!(!std::path::Path::new(&out).exists(), "{why}: nothing written");
        }
    }
}
