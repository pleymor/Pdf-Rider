//! Images and comic archives opened as PDFs (formats/), and PDF Rider in
//! Explorer's "Open with" for them, only when the user turns it on.

use std::path::Path;

use crate::commands::protect::unlocked_path;
use crate::formats::{self, Converted, COMIC_EXTS, IMAGE_EXTS};

/// Writes `file_path` (an image or a CBZ) as a PDF to `out_path`, a working
/// copy's name in the temp folder (deleted with its tab, like unlocked copies).
#[tauri::command]
pub async fn open_as_pdf(file_path: String, out_path: String) -> Result<Converted, String> {
    let out = unlocked_path(&out_path)?;
    tauri::async_runtime::spawn_blocking(move || formats::to_pdf(Path::new(&file_path), &out))
        .await
        .map_err(|e| e.to_string())?
}

/// The ProgID that "Open with" lists for images and comics. Never the
/// default of an extension: only listed under its OpenWithProgids.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const PROGID: &str = "com.pdfrider.picture";

/// Every extension offered in "Open with".
pub fn open_with_exts() -> impl Iterator<Item = &'static str> {
    IMAGE_EXTS.iter().chain(COMIC_EXTS).copied()
}

/// Whether PDF Rider is offered in "Open with" for images and comics: None
/// when the package declares it (Store build) or off Windows.
#[tauri::command]
pub fn open_with_state() -> Option<bool> {
    #[cfg(target_os = "windows")]
    {
        if crate::commands::shell::is_packaged() {
            return None;
        }
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        Some(hkcu.open_subkey(format!(r"Software\Classes\{PROGID}\shell\open\command")).is_ok())
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

/// Offers (or stops offering) PDF Rider in "Open with" for images and
/// comics, for this user. The default app of these files is left as it is.
#[tauri::command]
pub fn set_open_with(enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        if crate::commands::shell::is_packaged() {
            return Ok(()); // AppxManifest.xml declares them
        }
        let result = if enabled { write_open_with() } else { remove_open_with() };
        result.map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = enabled;
        Err("Only supported on Windows".to_string())
    }
}

/// At startup: an existing registration points at this executable again (the portable exe may have moved).
pub fn refresh_open_with() {
    #[cfg(target_os = "windows")]
    {
        if !cfg!(debug_assertions) && open_with_state() == Some(true) {
            let _ = write_open_with();
        }
    }
}

#[cfg(target_os = "windows")]
fn write_open_with() -> std::io::Result<()> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let exe = std::env::current_exe()?.to_string_lossy().to_string();
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let (progid, _) = hkcu.create_subkey(format!(r"Software\Classes\{PROGID}"))?;
    progid.set_value("", &"PDF Rider")?;
    progid.set_value("FriendlyTypeName", &"PDF Rider")?;
    progid.create_subkey("DefaultIcon")?.0.set_value("", &format!("\"{exe}\",0"))?;
    progid.create_subkey(r"shell\open\command")?.0.set_value("", &format!("\"{exe}\" \"%1\""))?;
    for ext in open_with_exts() {
        let (list, _) = hkcu.create_subkey(format!(r"Software\Classes\.{ext}\OpenWithProgids"))?;
        list.set_value(PROGID, &"")?;
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn remove_open_with() -> std::io::Result<()> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    for ext in open_with_exts() {
        for path in [
            format!(r"Software\Classes\.{ext}\OpenWithProgids"),
            format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.{ext}\OpenWithProgids"),
        ] {
            if let Ok(list) = hkcu.open_subkey_with_flags(&path, KEY_SET_VALUE) {
                let _ = list.delete_value(PROGID);
            }
        }
    }
    match hkcu.delete_subkey_all(format!(r"Software\Classes\{PROGID}")) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_with_lists_the_formats_opened_and_never_pdf() {
        let exts: Vec<_> = open_with_exts().collect();
        for e in ["jpg", "jpeg", "png", "gif", "bmp", "webp", "tif", "tiff", "cbz"] {
            assert!(exts.contains(&e), "{e}");
        }
        assert!(!exts.contains(&"pdf"), "the PDF association has its own button");
    }

    #[test]
    fn the_package_manifest_offers_the_same_formats() {
        let manifest = include_str!("../../AppxManifest.xml");
        for e in open_with_exts() {
            assert!(manifest.contains(&format!("<uap:FileType>.{e}</uap:FileType>")), "{e}");
        }
    }

    #[test]
    fn the_installer_does_not_take_these_formats() {
        // Tauri's NSIS file associations make the app the default: images and comics stay opt-in.
        let conf = include_str!("../../tauri.conf.json");
        for e in open_with_exts() {
            assert!(!conf.contains(&format!("\"{e}\"")), "{e}");
        }
    }

    #[test]
    fn save_as_pdf_writes_the_converted_document_with_its_view_rotation() {
        use crate::commands::pdf::save_annotated_pdf_plain;
        use image::{DynamicImage, ImageFormat, RgbImage};
        let dir = std::env::temp_dir().join(format!("pdf-rider-save-as-pdf-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("photo.png");
        let mut png = std::io::Cursor::new(Vec::new());
        DynamicImage::ImageRgb8(RgbImage::new(400, 300)).write_to(&mut png, ImageFormat::Png).unwrap();
        std::fs::write(&src, png.into_inner()).unwrap();
        let converted = dir.join("converted.pdf");
        formats::to_pdf(&src, &converted).unwrap();

        let plain = dir.join("photo.pdf");
        save_annotated_pdf_plain(converted.to_string_lossy().into(), plain.to_string_lossy().into(), vec![], 0, vec![]).unwrap();
        let turned = dir.join("turned.pdf");
        save_annotated_pdf_plain(converted.to_string_lossy().into(), turned.to_string_lossy().into(), vec![], 90, vec![]).unwrap();

        let plain = lopdf::Document::load(&plain).unwrap();
        let turned = lopdf::Document::load(&turned).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(plain.get_pages().len(), 1);
        let page = turned.get_dictionary(*turned.get_pages().values().next().unwrap()).unwrap();
        assert_eq!(page.get(b"Rotate").and_then(|r| r.as_i64()).unwrap(), 90);
    }

    #[test]
    fn a_converted_copy_goes_to_the_temp_folder_only() {
        let out = std::env::temp_dir().join("photo.pdf").to_string_lossy().into_owned();
        let err = tauri::async_runtime::block_on(open_as_pdf("photo.png".into(), out)).unwrap_err();
        assert!(err.contains("temp folder"), "{err}");
    }
}
