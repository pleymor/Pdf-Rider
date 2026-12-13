//! What `loadPdf()` (src/main.ts) makes the Rust side do before pdf.js sees
//! the file, with the app's own `load.rs` and the same lopdf calls as
//! `read_annotations` and `strip_annotation_streams` (src-tauri/src/commands/pdf.rs).
//! Median of RUNS (default 5) runs, in milliseconds.
use std::collections::HashMap;
use std::time::Instant;

use lopdf::{Document, Object};

#[path = "../../../../src-tauri/src/pdf/load.rs"]
#[allow(dead_code)]
mod load;

/// Same shape as writer::AnnotationMeta; annotations kept as raw JSON.
#[derive(serde::Deserialize, Default)]
struct AnnotationMeta {
    #[serde(default)]
    annotations: Vec<serde_json::Value>,
    #[serde(default)]
    stream_ids: HashMap<u32, [u32; 2]>,
}

/// writer::load_meta, verbatim apart from the type.
fn load_meta(doc: &Document) -> AnnotationMeta {
    let Ok(cat_id) = doc.trailer.get(b"Root").and_then(|o| o.as_reference()) else { return AnnotationMeta::default() };
    let Ok(cat) = doc.get_object(cat_id) else { return AnnotationMeta::default() };
    let Ok(dict) = cat.as_dict() else { return AnnotationMeta::default() };
    let Ok(Object::Reference(meta_ref)) = dict.get(b"CCAnnot") else { return AnnotationMeta::default() };
    let Ok(obj) = doc.get_object(*meta_ref) else { return AnnotationMeta::default() };
    let Object::Stream(stream) = obj else { return AnnotationMeta::default() };
    let Ok(json) = String::from_utf8(stream.content.clone()) else { return AnnotationMeta::default() };
    serde_json::from_str(&json).unwrap_or_default()
}

/// strip_annotation_streams, verbatim.
fn strip(input: &str, output: &str) -> bool {
    let meta_empty = load::load_document(input).map(|d| load_meta(&d).stream_ids.is_empty()).unwrap_or(true);
    if meta_empty {
        std::fs::copy(input, output).unwrap();
        return false;
    }
    let mut inc = load::load_incremental(input).unwrap();
    let meta = load_meta(inc.get_prev_documents());
    for arr in meta.stream_ids.values() {
        let sid = (arr[0], arr[1] as u16);
        inc.opt_clone_object_to_new_document(sid).unwrap();
        if let Ok(Object::Stream(s)) = inc.new_document.get_object_mut(sid) {
            s.set_plain_content(vec![]);
        }
    }
    inc.save(output).unwrap();
    true
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    v[v.len() / 2]
}

fn time<T>(f: impl FnOnce() -> T) -> (f64, T) {
    let t = Instant::now();
    let r = f();
    (t.elapsed().as_secs_f64() * 1000.0, r)
}

fn main() {
    let runs: usize = std::env::var("RUNS").ok().and_then(|s| s.parse().ok()).unwrap_or(5);
    let tmp = std::env::temp_dir().join("lopdf-bench-display.pdf");
    let tmp = tmp.to_string_lossy().into_owned();
    println!("file\tsize_kib\tfs_read\tparse(load_mem)\tread_annotations\tannots\tstrip\tstripped\tget_page_count");
    for path in std::env::args().skip(1) {
        let (mut rd, mut parse, mut ra, mut st, mut pc) = (vec![], vec![], vec![], vec![], vec![]);
        let (mut n_ann, mut stripped) = (0, false);
        for _ in 0..runs {
            let (t, bytes) = time(|| load::read_pdf_bytes(&path).unwrap());
            rd.push(t);
            let (t, _doc) = time(|| Document::load_mem(&bytes).unwrap());
            parse.push(t);
            // read_annotations = load_document (read + parse) + load_meta
            let (t, meta) = time(|| load_meta(&load::load_document(&path).unwrap()));
            ra.push(t);
            n_ann = meta.annotations.len();
            if n_ann > 0 {
                let (t, s) = time(|| strip(&path, &tmp));
                st.push(t);
                stripped = s;
            }
            let (t, _) = time(|| load::load_document(&path).unwrap().get_pages().len());
            pc.push(t);
        }
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0) / 1024;
        let name = std::path::Path::new(&path).file_name().unwrap().to_string_lossy().into_owned();
        let st = if st.is_empty() { "-".to_string() } else { format!("{:.1}", median(st)) };
        println!("{name}\t{size}\t{:.1}\t{:.1}\t{:.1}\t{n_ann}\t{st}\t{stripped}\t{:.1}", median(rd), median(parse), median(ra), median(pc));
    }
    let _ = std::fs::remove_file(&tmp);
}
