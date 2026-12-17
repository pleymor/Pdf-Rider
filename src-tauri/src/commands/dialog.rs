use std::path::{Path, PathBuf};
use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FilePath};

fn filepath_to_string(p: FilePath) -> String {
    match p {
        FilePath::Path(pb) => pb.to_string_lossy().into_owned(),
        FilePath::Url(u) => u.to_string(),
    }
}

// Each dialog is owned by the window that asked for it (several windows can be open).
// The commands are async so that they run off the main thread: a blocking
// dialog with a parent window waits on the main thread, and a sync command runs
// on it, so the app would hang as soon as the dialog opens.

/// Opens a native file-picker dialog filtered to PDF files.
/// Returns the selected absolute path, or null if cancelled.
#[tauri::command]
pub async fn open_pdf_dialog(app: AppHandle, window: WebviewWindow) -> Result<Option<String>, String> {
    let result = app
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("PDF Files", &["pdf"])
        .blocking_pick_file();

    Ok(result.map(filepath_to_string))
}

/// Opens a native file-picker dialog filtered to certificate files (.pfx,
/// .p12), for a certificate signature. Returns the path, or null if cancelled.
#[tauri::command]
pub async fn open_pfx_dialog(app: AppHandle, window: WebviewWindow) -> Result<Option<String>, String> {
    let result = app
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("Certificates (.pfx, .p12)", &["pfx", "p12"])
        .blocking_pick_file();

    Ok(result.map(filepath_to_string))
}

/// Opens a native file-picker dialog filtered to PDF files, allowing several
/// files to be selected. Returns the selected paths (empty if cancelled).
#[tauri::command]
pub async fn open_pdfs_dialog(app: AppHandle, window: WebviewWindow) -> Result<Vec<String>, String> {
    let result = app
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("PDF Files", &["pdf"])
        .blocking_pick_files();

    Ok(result
        .unwrap_or_default()
        .into_iter()
        .map(filepath_to_string)
        .collect())
}

/// Names of the Open dialog's filters, in the interface language.
#[derive(serde::Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct OpenLabels {
    pub all: Option<String>,
    pub pdf: Option<String>,
    pub images: Option<String>,
    pub comics: Option<String>,
}

/// The Open dialog's filters: every format opened first (the default), then each kind.
fn open_filters(labels: &OpenLabels) -> Vec<(String, Vec<&'static str>)> {
    let images: Vec<&str> = crate::formats::IMAGE_EXTS.to_vec();
    let comics: Vec<&str> = crate::formats::COMIC_EXTS.to_vec();
    let mut all = vec!["pdf"];
    all.extend(&images);
    all.extend(&comics);
    let name = |l: &Option<String>, en: &str| l.clone().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| en.to_string());
    vec![
        (name(&labels.all, "PDF, images and comics"), all),
        (name(&labels.pdf, "PDF Files"), vec!["pdf"]),
        (name(&labels.images, "Images"), images),
        (name(&labels.comics, "Comics (CBZ)"), comics),
    ]
}

/// File › Open: PDFs, images and comic archives, several at once. Returns
/// the selected paths (empty if cancelled).
#[tauri::command]
pub async fn open_documents_dialog(app: AppHandle, window: WebviewWindow, labels: Option<OpenLabels>) -> Result<Vec<String>, String> {
    let mut dialog = app.dialog().file().set_parent(&window);
    for (name, exts) in open_filters(&labels.unwrap_or_default()) {
        dialog = dialog.add_filter(name, &exts);
    }
    Ok(dialog
        .blocking_pick_files()
        .unwrap_or_default()
        .into_iter()
        .map(filepath_to_string)
        .collect())
}

/// Where a Save As dialog starts: the folder to open (only when asked for and
/// it still exists) and the file name to suggest.
fn save_dialog_start(current_path: &str, in_original_folder: bool) -> (Option<PathBuf>, String) {
    let path = Path::new(current_path);
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("output.pdf")
        .to_string();
    let dir = path
        .parent()
        .filter(|d| in_original_folder && !d.as_os_str().is_empty() && d.is_dir())
        .map(Path::to_path_buf);
    (dir, name)
}

/// Opens a native Save As dialog.
/// Pre-fills the filename from `current_path` basename. With
/// `in_original_folder`, opens in `current_path`'s folder instead of the
/// last folder the system remembers.
/// Returns the chosen absolute path, or null if cancelled.
#[tauri::command]
pub async fn save_pdf_dialog(
    app: AppHandle,
    window: WebviewWindow,
    current_path: String,
    in_original_folder: Option<bool>,
) -> Result<Option<String>, String> {
    let (dir, default_name) = save_dialog_start(&current_path, in_original_folder.unwrap_or(false));

    let mut dialog = app
        .dialog()
        .file()
        .set_parent(&window)
        .add_filter("PDF Files", &["pdf"])
        .set_file_name(&default_name);
    if let Some(dir) = dir {
        dialog = dialog.set_directory(dir);
    }
    let result = dialog.blocking_save_file();

    Ok(result.map(filepath_to_string))
}

/// Opens a native folder-picker dialog. Returns the chosen path or null.
#[tauri::command]
pub async fn pick_directory_dialog(app: AppHandle, window: WebviewWindow) -> Result<Option<String>, String> {
    let result = app.dialog().file().set_parent(&window).blocking_pick_folder();
    Ok(result.map(filepath_to_string))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_offers_every_format_first_then_each_kind() {
        let f = open_filters(&OpenLabels::default());
        let names: Vec<&str> = f.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names, ["PDF, images and comics", "PDF Files", "Images", "Comics (CBZ)"]);
        for e in ["pdf", "jpg", "png", "webp", "tiff", "cbz"] {
            assert!(f[0].1.contains(&e), "{e}");
        }
        let fr = OpenLabels { all: Some("Tous".into()), images: Some(" ".into()), ..Default::default() };
        let f = open_filters(&fr);
        assert_eq!((f[0].0.as_str(), f[2].0.as_str()), ("Tous", "Images"));
    }

    #[test]
    fn compress_save_as_opens_in_the_original_files_folder() {
        let dir = std::env::temp_dir().join(format!("pdf-rider-save-dialog-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let original = dir.join("report.pdf");

        let (start, name) = save_dialog_start(original.to_str().unwrap(), true);

        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(start.as_deref(), Some(dir.as_path()));
        assert_eq!(name, "report.pdf");
    }

    #[test]
    fn other_save_as_dialogs_keep_the_systems_folder() {
        let original = std::env::temp_dir().join("report.pdf");
        let (start, name) = save_dialog_start(original.to_str().unwrap(), false);
        assert_eq!(start, None);
        assert_eq!(name, "report.pdf");
    }

    #[test]
    fn a_folder_that_no_longer_exists_is_not_imposed() {
        let gone = std::env::temp_dir().join("pdf-rider-no-such-folder-x9").join("report.pdf");
        let (start, _) = save_dialog_start(gone.to_str().unwrap(), true);
        assert_eq!(start, None);
    }

    #[test]
    fn a_bare_or_empty_path_still_suggests_a_name() {
        assert_eq!(save_dialog_start("", true), (None, "output.pdf".to_string()));
        assert_eq!(save_dialog_start("report.pdf", true).1, "report.pdf");
    }
}
