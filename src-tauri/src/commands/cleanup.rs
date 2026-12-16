//! "Clean up the scan": each scanned page is cleaned (`crate::cleanup`) and
//! read again by the OCR, page by page, into a session kept here; then the
//! cleaned copy is written as a new file (`crate::pdf::scan_pages`).

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};

use crate::cleanup::{self, CleanMode, Layers};
use crate::ocr::{self, OcrResult};
use crate::pdf::load::load_document;
use crate::pdf::protect::{with_lock, Lock};
use crate::pdf::ocr_text::OcrWord;
use crate::pdf::scan_pages::{replace_pages, CleanedPage};

/// A cleaned page waiting to be written.
type Staged = Layers;

/// Cleaned pages per session (one session per "Clean up" run).
fn sessions() -> &'static Mutex<HashMap<String, HashMap<u32, Staged>>> {
    static S: OnceLock<Mutex<HashMap<String, HashMap<u32, Staged>>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

fn header<'a>(request: &'a tauri::ipc::Request<'_>, name: &str) -> Option<&'a str> {
    request.headers().get(name).and_then(|v| v.to_str().ok())
}

/// The page image and how to clean it, from a raw request: the body is the
/// page in RGB, row after row; headers `x-width`, `x-height`, `x-dpi`, `x-mode`.
fn cleaned_from(request: &tauri::ipc::Request<'_>) -> Result<(Vec<u8>, u32, u32, f64, CleanMode), String> {
    let tauri::ipc::InvokeBody::Raw(rgb) = request.body() else {
        return Err("The page image must be sent as raw bytes".into());
    };
    let num = |name: &str| header(request, name).and_then(|v| v.parse::<f64>().ok()).ok_or_else(|| format!("Missing or invalid {name} header"));
    let (width, height, dpi) = (num("x-width")? as u32, num("x-height")? as u32, num("x-dpi")?);
    let mode = CleanMode::parse(header(request, "x-mode").unwrap_or("color")).ok_or("Unknown x-mode")?;
    if !(30.0..=600.0).contains(&dpi) {
        return Err(format!("Unsupported resolution: {dpi} dpi"));
    }
    Ok((rgb.clone(), width, height, dpi, mode))
}

/// The cleaned page as a JPEG, for the before / after preview.
#[tauri::command]
pub async fn clean_preview(request: tauri::ipc::Request<'_>) -> Result<tauri::ipc::Response, String> {
    let (rgb, width, height, dpi, mode) = cleaned_from(&request)?;
    let jpeg = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let c = cleanup::clean(&rgb, width, height, dpi, mode)?;
        cleanup::preview_jpeg(&c)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(jpeg))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanPageResult {
    /// The angle the page was straightened by, in degrees.
    pub angle: f64,
    /// The words read on the cleaned page (pixels of the image sent), or none
    /// when the OCR could not run (see `ocr_error`).
    pub ocr: Option<OcrResult>,
    /// Why the OCR did not run (OCR_NO_LANGUAGE, OCR_UNAVAILABLE, …): the page is cleaned anyway.
    pub ocr_error: Option<String>,
}

/// Cleans one page, keeps it in session `x-session` as page `x-page`, and reads
/// its text again (`x-language`, as for `ocr_page`).
#[tauri::command]
pub async fn clean_page(request: tauri::ipc::Request<'_>) -> Result<CleanPageResult, String> {
    let (rgb, width, height, dpi, mode) = cleaned_from(&request)?;
    let session = header(&request, "x-session").ok_or("Missing x-session header")?.to_string();
    let page: u32 = header(&request, "x-page").and_then(|v| v.parse().ok()).ok_or("Missing or invalid x-page header")?;
    let language = header(&request, "x-language").map(str::to_string);
    let store_dpi = header(&request, "x-store-dpi").and_then(|v| v.parse::<f64>().ok()).filter(|v| *v > 0.0);
    tauri::async_runtime::spawn_blocking(move || -> Result<CleanPageResult, String> {
        let c = cleanup::clean(&rgb, width, height, dpi, mode)?;
        let (ocr, ocr_error) = match ocr::recognize(&c.gray, width, height, language.as_deref()) {
            Ok(r) => (Some(r), None),
            Err(e) => (None, Some(e)),
        };
        // The background stored no finer than the page's scan (`x-store-dpi`), cleaned and read finer.
        let layers = cleanup::encode(&c, store_dpi.map_or(1.0, |s| s / dpi))?;
        sessions()
            .lock()
            .map_err(|e| e.to_string())?
            .entry(session)
            .or_default()
            .insert(page, layers);
        Ok(CleanPageResult { angle: c.angle, ocr, ocr_error })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Where a cleaned page goes on its page, and its words in user space.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanedPagePlacement {
    pub page: u32,
    pub matrix: [f64; 6],
    pub words: Vec<OcrWord>,
}

/// Writes `input_path` with the cleaned pages of `session` to `output_path`
/// (never the input), then forgets the session. Returns the pages written.
pub fn write_cleaned(session: &str, input_path: &str, output_path: &str, pages: Vec<CleanedPagePlacement>) -> Result<usize, String> {
    let same = |a: &str, b: &str| {
        let (a, b) = (Path::new(a), Path::new(b));
        a == b || matches!((a.canonicalize(), b.canonicalize()), (Ok(x), Ok(y)) if x == y)
    };
    if same(input_path, output_path) {
        return Err("The cleaned copy must be a new file".into());
    }
    let mut staged = sessions().lock().map_err(|e| e.to_string())?.remove(session).unwrap_or_default();
    let mut cleaned = Vec::with_capacity(pages.len());
    for p in pages {
        let s = staged.remove(&p.page).ok_or_else(|| format!("page {} was not cleaned", p.page))?;
        cleaned.push(CleanedPage { page: p.page, layers: s, matrix: p.matrix, words: p.words });
    }
    // A full rewrite (not an incremental update): the scans replaced are left out.
    let mut doc = load_document(input_path).map_err(|e| e.to_string())?;
    let n = replace_pages(&mut doc, &cleaned)?;
    let out = Path::new(output_path);
    let tmp = out.with_extension("pdf-rider-clean.tmp");
    doc.save(&tmp).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, out).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })?;
    Ok(n)
}

#[tauri::command]
pub async fn write_cleaned_pdf(session: String, input_path: String, output_path: String, pages: Vec<CleanedPagePlacement>, lock: Option<Lock>) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_lock(Path::new(&output_path), lock.as_ref(), |dest| write_cleaned(&session, &input_path, &dest.to_string_lossy(), pages))
    })
        .await
        .map_err(|e| e.to_string())?
}

/// Forgets a session (cancelled, or failed).
#[tauri::command]
pub fn drop_clean_session(session: String) {
    if let Ok(mut s) = sessions().lock() {
        s.remove(&session);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Document, Object, Stream};

    fn tmp(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("pdf-rider-clean-cmd-{}-{name}", std::process::id()))
    }

    fn scanned_pdf(path: &Path) {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let scan = doc.add_object(Stream::new(
            dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => 2, "Height" => 2, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8 },
            vec![0, 255, 255, 0],
        ));
        let content = doc.add_object(Stream::new(dictionary! {}, b"q 595 0 0 842 0 0 cm /Im0 Do Q".to_vec()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "Contents" => content,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Resources" => dictionary! { "XObject" => dictionary! { "Im0" => scan } },
        });
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![page_id.into()] }));
        let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", cat);
        doc.save(path).unwrap();
    }

    fn stage(session: &str, page: u32) {
        let (w, h) = (40u32, 56u32);
        let mut rgb = vec![200u8; (w * h * 3) as usize];
        for y in 20..26 { for x in 8..32 { let i = ((y * w + x) * 3) as usize; rgb[i..i + 3].copy_from_slice(&[20, 20, 20]); } }
        let c = cleanup::clean(&rgb, w, h, 30.0, CleanMode::Gray).unwrap();
        sessions().lock().unwrap().entry(session.into()).or_default().insert(page, cleanup::encode(&c, 1.0).unwrap());
    }

    #[test]
    fn the_cleaned_copy_is_a_new_file_and_the_source_is_untouched() {
        let (src, out) = (tmp("src.pdf"), tmp("out.pdf"));
        scanned_pdf(&src);
        let before = std::fs::read(&src).unwrap();
        stage("s1", 1);
        let words = vec![OcrWord { text: "Nettoyé".into(), x0: 72.0, y0: 700.0, x1: 150.0, y1: 700.0, x2: 72.0, y2: 714.0 }];
        let n = write_cleaned("s1", src.to_str().unwrap(), out.to_str().unwrap(),
            vec![CleanedPagePlacement { page: 1, matrix: [595.0, 0.0, 0.0, 842.0, 0.0, 0.0], words }]).unwrap();
        assert_eq!(n, 1);
        assert_eq!(std::fs::read(&src).unwrap(), before);
        let text = Document::load(&out).unwrap().extract_text(&[1]).unwrap();
        assert!(text.contains("Nettoy"), "{text:?}");
        assert!(!sessions().lock().unwrap().contains_key("s1"), "the session is forgotten");
        let doc = Document::load(&out).unwrap();
        let images = doc.objects.values().filter(|o| o.as_stream().is_ok_and(|s| s.dict.get(b"Subtype").and_then(Object::as_name).is_ok_and(|n| n == b"Image"))).count();
        assert_eq!(images, 1, "the scan replaced is not kept in the copy");
        let _ = std::fs::remove_file(&src);
        let _ = std::fs::remove_file(&out);
    }

    #[test]
    fn writing_over_the_source_is_refused() {
        let src = tmp("same.pdf");
        scanned_pdf(&src);
        stage("s2", 1);
        let p = src.to_str().unwrap();
        assert!(write_cleaned("s2", p, p, vec![]).is_err());
        drop_clean_session("s2".into());
        let _ = std::fs::remove_file(&src);
    }

    #[test]
    fn a_page_not_cleaned_is_an_error() {
        let (src, out) = (tmp("src3.pdf"), tmp("out3.pdf"));
        scanned_pdf(&src);
        let r = write_cleaned("nothing", src.to_str().unwrap(), out.to_str().unwrap(),
            vec![CleanedPagePlacement { page: 1, matrix: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0], words: vec![] }]);
        assert!(r.is_err());
        assert!(!out.exists());
        let _ = std::fs::remove_file(&src);
    }
}
