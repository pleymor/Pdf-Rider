//! Password-protected PDFs (the standard security handler: RC4, AES-128,
//! AES-256), with lopdf's own encryption support.
//!
//! An open protected document is shown and edited from an *unlocked* copy:
//! the same document, decrypted, in the user's temp folder, named
//! `pdf-rider-unlocked-…` and deleted when its tab closes (`discard_unlocked`,
//! and a sweep at start for what a crash left). Every file PDF Rider writes
//! from it is locked again with the protection of the file it came from
//! (`Lock`): the same passwords open it and the same restrictions apply, the
//! owner password included even when the user only gave the user password
//! (the file key is kept, not re-derived). Only "Remove password" writes it
//! unprotected, and "Protect with password" writes it with new passwords
//! (AES-256).
//!
//! The password never leaves memory: it is not logged, stored or put in an
//! error message.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// The error a wrong password gives (the frontend asks again).
pub const WRONG_PASSWORD: &str = "WRONG_PASSWORD";

/// How a file is protected.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LockInfo {
    /// Encrypted (with a user password, or an owner password only).
    pub encrypted: bool,
    /// It opens only with a password.
    pub needs_password: bool,
    /// Its permissions deny something (printing, changing, copying…).
    pub restricted: bool,
}

/// What opening with a password found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unlocked {
    /// The password given is the owner password (all rights).
    pub owner: bool,
}

/// The protection to put back on a file written from an unlocked copy: that of
/// `source`, opened with `password` ("" for a file with an owner password only).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lock {
    pub source: String,
    pub password: String,
}

pub fn lock_info(_path: &Path) -> Result<LockInfo, String> {
    Err("not implemented".into())
}

pub fn unlock(_path: &Path, _password: &str, _out: &Path) -> Result<Unlocked, String> {
    Err("not implemented".into())
}

pub fn is_owner_password(_path: &Path, _password: &str) -> Result<bool, String> {
    Err("not implemented".into())
}

/// Runs `write` to `out`, or, with a lock, to a staging copy that is then
/// locked into `out` (`out` may be the lock's source itself).
pub fn with_lock<T>(_out: &Path, _lock: Option<&Lock>, _write: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
    Err("not implemented".into())
}

/// The same for a command that writes files into a folder: each file written is locked.
pub fn with_lock_dir<T>(_dir: &Path, _lock: Option<&Lock>, _write: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
    Err("not implemented".into())
}

/// Writes `plain` to `out` encrypted with AES-256 (V5 R6): `user` opens it,
/// `owner` ("" = the user password) also; every permission granted.
pub fn protect(_plain: &Path, _out: &Path, _user: &str, _owner: &str) -> Result<(), String> {
    Err("not implemented".into())
}

/// The unlocked copies in `temp`: of the tab `tab` (all tabs: None), except `keep`.
pub fn discard_unlocked(_temp: &Path, _tab: Option<&str>, _keep: &[PathBuf]) -> usize {
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Document, Object, Stream};

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/encrypted").join(format!("{name}.pdf"))
    }
    /// The fixtures, written by e2e/encrypted-pdfs.mjs: name, user password, owner password.
    const USER: [(&str, &str, &str); 3] = [
        ("user-rc4-128", "rider-rc4", "owner-rc4"),
        ("user-aes-128", "rider-aes128", "owner-aes128"),
        ("user-aes-256", "rider-aes256 é", "owner-aes256"),
    ];

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("pdf-rider-protect-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
        fn path(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// The text of page 1, read with the password (or none).
    fn text(path: &Path, password: Option<&str>) -> Result<String, lopdf::Error> {
        let doc = match password {
            Some(p) => Document::load_with_password(path, p)?,
            None => Document::load(path)?,
        };
        doc.extract_text(&[1])
    }
    fn needs_password(path: &Path) -> bool {
        lock_info(path).unwrap().needs_password
    }
    fn plain_pdf(path: &Path, marker: &str) {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
        let content = doc.add_object(Stream::new(dictionary! {}, format!("BT /F1 24 Tf 72 700 Td ({marker}) Tj ET").into_bytes()));
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } }, "Contents" => content,
        });
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }));
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog);
        doc.save(path).unwrap();
    }

    #[test]
    fn tells_how_a_file_is_protected() {
        for (name, _, _) in USER {
            assert_eq!(lock_info(&fixture(name)).unwrap(), LockInfo { encrypted: true, needs_password: true, restricted: false }, "{name}");
        }
        assert_eq!(lock_info(&fixture("owner-only")).unwrap(), LockInfo { encrypted: true, needs_password: false, restricted: true });
        let dir = TempDir::new("info");
        plain_pdf(&dir.path("plain.pdf"), "PLAIN");
        assert_eq!(lock_info(&dir.path("plain.pdf")).unwrap(), LockInfo { encrypted: false, needs_password: false, restricted: false });
    }

    #[test]
    fn a_wrong_password_is_told_apart_and_writes_nothing() {
        let dir = TempDir::new("wrong");
        for (name, _, _) in USER {
            let out = dir.path(&format!("{name}.pdf"));
            assert_eq!(unlock(&fixture(name), "not-the-password", &out).unwrap_err(), WRONG_PASSWORD, "{name}");
            assert_eq!(unlock(&fixture(name), "", &out).unwrap_err(), WRONG_PASSWORD, "{name}");
            assert!(!out.exists(), "{name}");
        }
    }

    #[test]
    fn unlocks_with_the_user_or_the_owner_password() {
        let dir = TempDir::new("unlock");
        for (name, user, owner) in USER {
            let out = dir.path(&format!("{name}-user.pdf"));
            assert_eq!(unlock(&fixture(name), user, &out).unwrap(), Unlocked { owner: false }, "{name}");
            assert!(!lock_info(&out).unwrap().encrypted, "{name}: the unlocked copy is not encrypted");
            assert!(text(&out, None).unwrap().contains(&format!("{} - page 1", name.to_uppercase())), "{name}");
            let info = Document::load(&out).unwrap();
            let title = info.trailer.get(b"Info").and_then(|r| info.get_dictionary(r.as_reference()?)).and_then(|d| d.get(b"Title")).unwrap();
            assert_eq!(title.as_str().unwrap(), name.to_uppercase().as_bytes(), "{name}: strings are decrypted too");

            let out = dir.path(&format!("{name}-owner.pdf"));
            assert_eq!(unlock(&fixture(name), owner, &out).unwrap(), Unlocked { owner: true }, "{name}");
            assert!(text(&out, None).unwrap().contains("page 1"), "{name}");
            assert!(is_owner_password(&fixture(name), owner).unwrap() && !is_owner_password(&fixture(name), user).unwrap(), "{name}");
        }
        // An owner password only: opens with none, the owner password gives all rights
        let out = dir.path("owner-only.pdf");
        assert_eq!(unlock(&fixture("owner-only"), "", &out).unwrap(), Unlocked { owner: false });
        assert!(text(&out, None).unwrap().contains("OWNER-ONLY - page 1"));
        assert!(is_owner_password(&fixture("owner-only"), "owner-only").unwrap());
        assert!(!is_owner_password(&fixture("owner-only"), "").unwrap());
    }

    #[test]
    fn a_file_written_from_an_unlocked_copy_keeps_the_original_protection() {
        let dir = TempDir::new("relock");
        for (name, user, owner) in USER {
            let plain = dir.path(&format!("{name}-plain.pdf"));
            unlock(&fixture(name), user, &plain).unwrap();
            let out = dir.path(&format!("{name}-saved.pdf"));
            let lock = Lock { source: fixture(name).to_string_lossy().into_owned(), password: user.into() };
            with_lock(&out, Some(&lock), |dest| std::fs::copy(&plain, dest).map(|_| ()).map_err(|e| e.to_string())).unwrap();
            assert!(needs_password(&out), "{name}: still needs a password");
            assert!(text(&out, Some(user)).unwrap().contains("page 1"), "{name}: the user password opens it");
            assert!(text(&out, Some(owner)).unwrap().contains("page 1"), "{name}: the owner password, never given, still opens it");
            assert!(is_owner_password(&out, owner).unwrap(), "{name}");
            let (src, saved) = (Document::load_with_password(fixture(name), user).unwrap(), Document::load_with_password(&out, user).unwrap());
            let (a, b) = (src.encryption_state.unwrap(), saved.encryption_state.unwrap());
            assert_eq!((a.version(), a.revision(), a.permissions()), (b.version(), b.revision(), b.permissions()), "{name}: same method and permissions");
        }
        // Restrictions are kept: an owner password only
        let plain = dir.path("owner-only-plain.pdf");
        unlock(&fixture("owner-only"), "", &plain).unwrap();
        let out = dir.path("owner-only-saved.pdf");
        let lock = Lock { source: fixture("owner-only").to_string_lossy().into_owned(), password: String::new() };
        with_lock(&out, Some(&lock), |dest| std::fs::copy(&plain, dest).map(|_| ()).map_err(|e| e.to_string())).unwrap();
        assert_eq!(lock_info(&out).unwrap(), LockInfo { encrypted: true, needs_password: false, restricted: true });
        assert!(is_owner_password(&out, "owner-only").unwrap());
    }

    #[test]
    fn saving_over_the_protected_file_itself_works() {
        let dir = TempDir::new("over");
        let file = dir.path("doc.pdf");
        std::fs::copy(fixture("user-aes-256"), &file).unwrap();
        let plain = dir.path("plain.pdf");
        unlock(&file, "rider-aes256 é", &plain).unwrap();
        let lock = Lock { source: file.to_string_lossy().into_owned(), password: "rider-aes256 é".into() };
        with_lock(&file, Some(&lock), |dest| std::fs::copy(&plain, dest).map(|_| ()).map_err(|e| e.to_string())).unwrap();
        assert!(needs_password(&file));
        assert!(text(&file, Some("rider-aes256 é")).unwrap().contains("USER-AES-256 - page 1"));
        let left: Vec<_> = std::fs::read_dir(&dir.0).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left.len(), 2, "no staging file left: {left:?}");
    }

    #[test]
    fn without_a_lock_the_file_is_written_as_is() {
        let dir = TempDir::new("nolock");
        let out = dir.path("out.pdf");
        let n = with_lock(&out, None, |dest| { plain_pdf(dest, "AS IS"); Ok(7) }).unwrap();
        assert_eq!(n, 7);
        assert!(!lock_info(&out).unwrap().encrypted);
    }

    #[test]
    fn a_failed_write_leaves_nothing_behind() {
        let dir = TempDir::new("fail");
        let out = dir.path("out.pdf");
        let lock = Lock { source: fixture("user-aes-128").to_string_lossy().into_owned(), password: "rider-aes128".into() };
        let err = with_lock(&out, Some(&lock), |dest| { plain_pdf(dest, "X"); Err::<(), _>("disk full".to_string()) }).unwrap_err();
        assert_eq!(err, "disk full");
        assert!(!out.exists());
        let wrong = Lock { source: fixture("user-aes-128").to_string_lossy().into_owned(), password: "nope".into() };
        assert_eq!(with_lock(&out, Some(&wrong), |dest| { plain_pdf(dest, "X"); Ok(()) }).unwrap_err(), WRONG_PASSWORD);
        assert!(!out.exists());
    }

    #[test]
    fn files_written_into_a_folder_are_each_locked() {
        let dir = TempDir::new("dir");
        let lock = Lock { source: fixture("user-rc4-128").to_string_lossy().into_owned(), password: "rider-rc4".into() };
        let names = with_lock_dir(&dir.0, Some(&lock), |stage| {
            plain_pdf(&stage.join("a.pdf"), "PART A");
            plain_pdf(&stage.join("b.pdf"), "PART B");
            Ok(vec![stage.join("a.pdf"), stage.join("b.pdf")])
        })
        .unwrap();
        assert_eq!(names, vec![dir.path("a.pdf"), dir.path("b.pdf")], "the paths returned are those in the folder");
        for (f, marker) in [("a.pdf", "PART A"), ("b.pdf", "PART B")] {
            assert!(needs_password(&dir.path(f)), "{f}");
            assert!(text(&dir.path(f), Some("rider-rc4")).unwrap().contains(marker), "{f}");
        }
        assert_eq!(std::fs::read_dir(&dir.0).unwrap().count(), 2, "no staging folder left");
    }

    #[test]
    fn protect_writes_aes_256_with_a_user_and_an_owner_password() {
        let dir = TempDir::new("protect");
        let plain = dir.path("plain.pdf");
        plain_pdf(&plain, "TO PROTECT");
        let out = dir.path("protected.pdf");
        protect(&plain, &out, "new-secret ü", "new-owner").unwrap();
        assert_eq!(lock_info(&out).unwrap(), LockInfo { encrypted: true, needs_password: true, restricted: false });
        let state = Document::load_with_password(&out, "new-secret ü").unwrap().encryption_state.unwrap();
        assert_eq!((state.version(), state.revision()), (5, 6), "AES-256 (V5 R6)");
        assert!(text(&out, Some("new-secret ü")).unwrap().contains("TO PROTECT"));
        assert!(is_owner_password(&out, "new-owner").unwrap());
        assert_eq!(unlock(&out, "wrong", &dir.path("x.pdf")).unwrap_err(), WRONG_PASSWORD);

        // Without an owner password, the user password is the owner password too
        let out2 = dir.path("protected2.pdf");
        protect(&plain, &out2, "only-one", "").unwrap();
        assert!(is_owner_password(&out2, "only-one").unwrap());
        assert!(!is_owner_password(&out2, "").unwrap(), "an empty owner password would give all rights to anyone");

        // An empty user password is refused
        assert!(protect(&plain, &dir.path("x.pdf"), "", "o").is_err());
        // Protecting a file over itself, from an unlocked copy of another protection
        let file = dir.path("doc.pdf");
        std::fs::copy(fixture("user-rc4-128"), &file).unwrap();
        let unlocked = dir.path("unlocked.pdf");
        unlock(&file, "rider-rc4", &unlocked).unwrap();
        protect(&unlocked, &file, "changed", "").unwrap();
        assert!(text(&file, Some("changed")).unwrap().contains("USER-RC4-128 - page 1"));
        assert_eq!(unlock(&file, "rider-rc4", &dir.path("y.pdf")).unwrap_err(), WRONG_PASSWORD, "the old password no longer opens it");
    }

    #[test]
    fn unlocked_copies_are_discarded_by_tab_and_all_at_start() {
        let dir = TempDir::new("discard");
        for n in ["pdf-rider-unlocked-open-w1-a-1-x.pdf", "pdf-rider-unlocked-display-w1-a-1-x.pdf", "pdf-rider-unlocked-open-w1-b-2-y.pdf", "pdf-rider-display-w1-a-1-x.pdf", "other.pdf"] {
            std::fs::write(dir.path(n), b"%PDF").unwrap();
        }
        let keep = [dir.path("pdf-rider-unlocked-display-w1-a-1-x.pdf")];
        assert_eq!(discard_unlocked(&dir.0, Some("w1-a-1"), &keep), 1);
        assert!(!dir.path("pdf-rider-unlocked-open-w1-a-1-x.pdf").exists());
        assert!(keep[0].exists() && dir.path("pdf-rider-unlocked-open-w1-b-2-y.pdf").exists());
        assert_eq!(discard_unlocked(&dir.0, None, &[]), 2);
        let left: Vec<_> = std::fs::read_dir(&dir.0).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        assert_eq!(left.len(), 2, "{left:?}: only the unlocked copies go");
        // A tab id that is a prefix of another's does not take the other's copies
        std::fs::write(dir.path("pdf-rider-unlocked-open-w1-a-10-z.pdf"), b"%PDF").unwrap();
        assert_eq!(discard_unlocked(&dir.0, Some("w1-a-1"), &[]), 0);
    }
}
