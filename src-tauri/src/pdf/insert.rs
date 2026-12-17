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
    let root = doc.get_dictionary_mut(pages_id).map_err(|e| e.to_string())?;
    root.set("Count", count as i64);
    root.set("Kids", kids);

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
    merge::write_document(&mut doc, output_path)?;
    Ok(count)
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
