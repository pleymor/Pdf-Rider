//! Password-protected PDFs: see pdf/protect.rs. The password stays in memory:
//! it is never logged, stored, or put in an error message.

use std::path::{Path, PathBuf};

use crate::pdf::protect::{self, LockInfo, Unlocked, UNLOCKED_PREFIX};

/// How `file_path` is protected.
#[tauri::command]
pub async fn pdf_lock_info(file_path: String) -> Result<LockInfo, String> {
    tauri::async_runtime::spawn_blocking(move || protect::lock_info(Path::new(&file_path)))
        .await
        .map_err(|e| e.to_string())?
}

/// Writes the unlocked copy of `file_path` (opened with `password`) to
/// `out_path`, an unlocked copy's name in the temp folder. A wrong password
/// gives the error WRONG_PASSWORD.
#[tauri::command]
pub async fn unlock_pdf(file_path: String, password: String, out_path: String) -> Result<Unlocked, String> {
    let out = unlocked_path(&out_path)?;
    tauri::async_runtime::spawn_blocking(move || protect::unlock(Path::new(&file_path), &password, &out))
        .await
        .map_err(|e| e.to_string())?
}

/// `password` is the owner password of `file_path`.
#[tauri::command]
pub async fn is_owner_password(file_path: String, password: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || protect::is_owner_password(Path::new(&file_path), &password))
        .await
        .map_err(|e| e.to_string())?
}

/// Writes `input_path` to `output_path` protected with AES-256 by `user_password`
/// (and `owner_password`, or the user password when empty).
#[tauri::command]
pub async fn protect_pdf(input_path: String, output_path: String, user_password: String, owner_password: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        protect::protect(Path::new(&input_path), Path::new(&output_path), &user_password, &owner_password)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Deletes the unlocked copies of tab `tab`, except those in `keep`.
#[tauri::command]
pub fn discard_unlocked(tab: String, keep: Vec<String>) -> usize {
    let keep: Vec<PathBuf> = keep.into_iter().map(PathBuf::from).collect();
    protect::discard_unlocked(&std::env::temp_dir(), Some(&tab), &keep)
}

/// Deletes one unlocked copy (a working copy an operation no longer needs).
#[tauri::command]
pub fn remove_unlocked(path: String) -> Result<(), String> {
    let p = unlocked_path(&path)?;
    match std::fs::remove_file(&p) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// Unlocked (and converted, commands/formats.rs) copies are only written to
/// the temp folder, under their own names.
pub(crate) fn unlocked_path(path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    let named = p.file_name().is_some_and(|n| n.to_string_lossy().starts_with(UNLOCKED_PREFIX));
    let temp = std::env::temp_dir();
    let in_temp = p.parent().is_some_and(|d| same_dir(d, &temp));
    if named && in_temp {
        Ok(p)
    } else {
        Err("An unlocked copy can only be written to the temp folder".into())
    }
}

fn same_dir(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unlocked_copies_go_to_the_temp_folder_only() {
        let temp = std::env::temp_dir();
        let ok = temp.join(format!("{UNLOCKED_PREFIX}open-w-1-a.pdf"));
        assert_eq!(unlocked_path(&ok.to_string_lossy()).unwrap(), ok);
        assert!(unlocked_path(&temp.join("a.pdf").to_string_lossy()).is_err(), "another name");
        let elsewhere = temp.join("sub").join(format!("{UNLOCKED_PREFIX}x.pdf"));
        assert!(unlocked_path(&elsewhere.to_string_lossy()).is_err(), "another folder");
    }
}
