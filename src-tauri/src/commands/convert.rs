//! Conversions: a new PDF from images (`crate::pdf::images`), and the pages of
//! a document saved as images (drawn by the frontend, written here).

use std::path::{Path, PathBuf};

use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FilePath};

use crate::pdf::images::{self, ImageInfo, Orientation, PageSize};

/// The image files a new PDF can be made from.
pub const IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "tif", "tiff", "bmp", "gif", "webp"];

fn filepath_to_string(p: FilePath) -> String {
    match p {
        FilePath::Path(pb) => pb.to_string_lossy().into_owned(),
        FilePath::Url(u) => u.to_string(),
    }
}

/// Opens a file picker for images (several at once). Returns the chosen paths (empty if cancelled).
#[tauri::command]
pub async fn open_images_dialog(app: AppHandle, window: WebviewWindow, label: Option<String>) -> Result<Vec<String>, String> {
    let result = app
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter(label.as_deref().unwrap_or("Images"), IMAGE_EXTENSIONS)
        .blocking_pick_files();
    Ok(result.unwrap_or_default().into_iter().map(filepath_to_string).collect())
}

/// How many pages the image gives (`IMAGE_UNREADABLE:<name>: …` if it cannot be read).
#[tauri::command]
pub async fn image_info(path: String) -> Result<ImageInfo, String> {
    tauri::async_runtime::spawn_blocking(move || images::image_info(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

/// Writes a new PDF at `output_path` from the images, in order. Returns its page count.
#[tauri::command]
pub async fn images_to_pdf(paths: Vec<String>, output_path: String, page_size: PageSize, orientation: Orientation) -> Result<u32, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        let refs: Vec<&Path> = paths.iter().map(PathBuf::as_path).collect();
        images::images_to_pdf(&refs, Path::new(&output_path), page_size, orientation)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Writes an exported page image: only a .png or .jpg file.
pub fn write_image(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let ext = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase);
    if !matches!(ext.as_deref(), Some("png" | "jpg" | "jpeg")) {
        return Err("Only PNG and JPEG images are written".into());
    }
    std::fs::write(path, bytes).map_err(|e| e.to_string())
}

/// Decodes `%XX` escapes (the path travels in a header, which must stay ASCII).
fn percent_decode(s: &str) -> Result<String, String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = s.get(i + 1..i + 3).ok_or("Bad x-path header")?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| "Bad x-path header")?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "Bad x-path header".into())
}

/// Writes the image in the request body to the path in header `x-path` (percent-encoded).
#[tauri::command]
pub async fn write_image_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("The image must be sent as raw bytes".into());
    };
    let header = request.headers().get("x-path").and_then(|v| v.to_str().ok()).ok_or("Missing x-path header")?;
    let path = PathBuf::from(percent_decode(header)?);
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || write_image(&path, &bytes))
        .await
        .map_err(|e| e.to_string())?
}

/// The paths among `paths` that already exist (to ask before writing over them).
#[tauri::command]
pub fn existing_files(paths: Vec<String>) -> Vec<String> {
    paths.into_iter().filter(|p| Path::new(p).exists()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("pdf-rider-convert-cmd-{}-{name}", std::process::id()))
    }

    #[test]
    fn only_png_and_jpeg_files_are_written() {
        let ok = tmp("page-1.PNG");
        write_image(&ok, b"\x89PNG").unwrap();
        assert_eq!(std::fs::read(&ok).unwrap(), b"\x89PNG");
        write_image(&tmp("page-2.jpg"), b"jpeg").unwrap();
        for bad in ["evil.exe", "notes.txt", "noext", "doc.pdf"] {
            let p = tmp(bad);
            assert!(write_image(&p, b"x").is_err(), "{bad}");
            assert!(!p.exists(), "{bad}");
        }
        let _ = std::fs::remove_file(&ok);
        let _ = std::fs::remove_file(tmp("page-2.jpg"));
    }

    #[test]
    fn the_path_header_carries_any_file_name() {
        assert_eq!(percent_decode("C:%5CUsers%5CZo%C3%A9%5Cr%C3%A9sum%C3%A9-01.png").unwrap(), "C:\\Users\\Zoé\\résumé-01.png");
        assert!(percent_decode("bad%zz").is_err());
        assert!(percent_decode("cut%4").is_err());
    }

    #[test]
    fn existing_files_are_listed_to_ask_before_replacing_them() {
        let there = tmp("there.png");
        std::fs::write(&there, b"x").unwrap();
        let missing = tmp("missing.png");
        let found = existing_files(vec![there.to_string_lossy().into(), missing.to_string_lossy().into()]);
        assert_eq!(found, vec![there.to_string_lossy().into_owned()]);
        let _ = std::fs::remove_file(&there);
    }
}
