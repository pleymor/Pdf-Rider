//! Text recognition of scanned pages: the engine (see `crate::ocr`), the
//! invisible text layer written into a working copy of the PDF (see
//! `crate::pdf::ocr_text`), and the export of a document's text.

use std::path::Path;

use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FilePath};

use crate::ocr::{self, OcrLanguage, OcrResult};
use crate::pdf::load::load_incremental;
use crate::pdf::ocr_text::{self, OcrPageText};

/// The recognition languages installed in Windows (empty when none, or not on Windows).
#[tauri::command]
pub async fn ocr_languages() -> Result<Vec<OcrLanguage>, String> {
    tauri::async_runtime::spawn_blocking(ocr::languages)
        .await
        .map_err(|e| e.to_string())?
}

fn header_u32(request: &tauri::ipc::Request<'_>, name: &str) -> Result<u32, String> {
    request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .ok_or_else(|| format!("Missing or invalid {name} header"))
}

/// Reads the text of one page image. The body is the image, 8-bit grayscale,
/// row after row; the headers give `x-width`, `x-height` and, optionally,
/// `x-language` (a BCP-47 tag; the Windows languages when absent).
#[tauri::command]
pub async fn ocr_page(request: tauri::ipc::Request<'_>) -> Result<OcrResult, String> {
    let tauri::ipc::InvokeBody::Raw(gray) = request.body() else {
        return Err("The page image must be sent as raw bytes".into());
    };
    let width = header_u32(&request, "x-width")?;
    let height = header_u32(&request, "x-height")?;
    let language = request
        .headers()
        .get("x-language")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let gray = gray.clone();
    tauri::async_runtime::spawn_blocking(move || ocr::recognize(&gray, width, height, language.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

/// Writes `input_path` with the invisible words of `pages` to `output_path`
/// (an incremental update: the input's bytes are kept). Returns the number of
/// pages that got a text layer. `input_path` is never modified, unless it is
/// also the output.
pub fn write_ocr_text(input_path: &str, output_path: &str, pages: &[OcrPageText]) -> Result<usize, String> {
    let mut inc = load_incremental(input_path).map_err(|e| e.to_string())?;
    let n = ocr_text::add_text_layers(&mut inc, pages)?;
    // Written next to the output, then renamed over it: a failed write never
    // leaves it truncated (and input and output may be the same file).
    let out = Path::new(output_path);
    let tmp = out.with_extension("pdf-rider-ocr.tmp");
    inc.save(&tmp).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, out).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })?;
    Ok(n)
}

#[tauri::command]
pub async fn add_ocr_text(input_path: String, output_path: String, pages: Vec<OcrPageText>) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || write_ocr_text(&input_path, &output_path, &pages))
        .await
        .map_err(|e| e.to_string())?
}

fn filepath_to_string(p: FilePath) -> String {
    match p {
        FilePath::Path(pb) => pb.to_string_lossy().into_owned(),
        FilePath::Url(u) => u.to_string(),
    }
}

/// "report.pdf" → "report.txt", in the PDF's folder when it still exists.
fn text_file_start(pdf_path: &str) -> (Option<std::path::PathBuf>, String) {
    let path = Path::new(pdf_path);
    let stem = path.file_stem().and_then(|s| s.to_str()).filter(|s| !s.is_empty()).unwrap_or("document");
    let dir = path.parent().filter(|d| !d.as_os_str().is_empty() && d.is_dir()).map(Path::to_path_buf);
    (dir, format!("{stem}.txt"))
}

/// A Save As dialog for the document's text, suggesting "name.txt" next to the PDF.
#[tauri::command]
pub async fn save_text_dialog(app: AppHandle, window: WebviewWindow, pdf_path: String) -> Result<Option<String>, String> {
    let (dir, name) = text_file_start(&pdf_path);
    let mut dialog = app
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("Text", &["txt"])
        .set_file_name(&name);
    if let Some(dir) = dir {
        dialog = dialog.set_directory(dir);
    }
    Ok(dialog.blocking_save_file().map(filepath_to_string))
}

/// Writes `text` as UTF-8 with a byte order mark (so Notepad and Excel read
/// accents right) and Windows line endings.
pub fn text_file_bytes(text: &str) -> Vec<u8> {
    let mut out = vec![0xEF, 0xBB, 0xBF];
    out.extend_from_slice(text.replace("\r\n", "\n").replace('\n', "\r\n").as_bytes());
    out
}

#[tauri::command]
pub fn write_text_file(path: String, text: String) -> Result<(), String> {
    std::fs::write(&path, text_file_bytes(&text)).map_err(|e| e.to_string())
}

/// Opens Windows' language settings, where an OCR language is added.
#[tauri::command]
pub fn open_language_settings() -> Result<(), String> {
    std::process::Command::new("explorer.exe")
        .arg("ms-settings:regionlanguage")
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::ocr_text::OcrWord;
    use lopdf::{dictionary, Document, Object, Stream};

    fn tmp(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("pdf-rider-ocr-cmd-{}-{name}", std::process::id()))
    }

    #[test]
    fn the_text_file_has_a_bom_and_windows_line_endings() {
        assert_eq!(text_file_bytes("Été\nb\r\nc"), b"\xEF\xBB\xBF\xC3\x89t\xC3\xA9\r\nb\r\nc".to_vec());
    }

    #[test]
    fn the_text_file_is_suggested_next_to_the_pdf() {
        let dir = std::env::temp_dir();
        let (start, name) = text_file_start(dir.join("facture.pdf").to_str().unwrap());
        assert_eq!(name, "facture.txt");
        assert_eq!(start.as_deref(), Some(dir.as_path()));
        assert_eq!(text_file_start("").1, "document.txt");
    }

    #[test]
    fn the_working_copy_gets_the_words_and_the_source_is_untouched() {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let content = doc.add_object(Stream::new(dictionary! {}, b"".to_vec()));
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "Contents" => content,
            "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
        });
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![page_id.into()] }));
        let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", cat);
        let src = tmp("src.pdf");
        let out = tmp("out.pdf");
        doc.save(&src).unwrap();
        let before = std::fs::read(&src).unwrap();

        let words = vec![OcrWord { text: "Bonjour".into(), x0: 72.0, y0: 700.0, x1: 150.0, y1: 700.0, x2: 72.0, y2: 714.0 }];
        let n = write_ocr_text(src.to_str().unwrap(), out.to_str().unwrap(), &[OcrPageText { page: 1, words }]).unwrap();

        assert_eq!(n, 1);
        assert_eq!(std::fs::read(&src).unwrap(), before);
        let text = Document::load(&out).unwrap().extract_text(&[1]).unwrap();
        let _ = std::fs::remove_file(&src);
        let _ = std::fs::remove_file(&out);
        assert!(text.contains("Bonjour"), "{text:?}");
    }
}
