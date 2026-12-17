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

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use lopdf::encryption::crypt_filters::{Aes256CryptFilter, CryptFilter};
use lopdf::{decode_text_string, Document, EncryptionState, EncryptionVersion, Object, Permissions, StringFormat};
use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};

use crate::pdf::load::{load_document, read_pdf_bytes};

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

pub fn lock_info(path: &Path) -> Result<LockInfo, String> {
    let bytes = read_pdf_bytes(path).map_err(|e| e.to_string())?;
    let doc = Document::load_mem(&bytes).map_err(|e| e.to_string())?;
    let Some(probe) = security(&doc) else {
        return Ok(LockInfo { encrypted: false, needs_password: false, restricted: false });
    };
    let p = probe.get_encrypted().and_then(|d| d.get(b"P")).and_then(Object::as_i64).unwrap_or(-1);
    Ok(LockInfo { encrypted: true, needs_password: doc.encryption_state.is_none(), restricted: !all_granted(p) })
}

/// Opens `path` with `password` and writes it decrypted to `out` (the unlocked copy).
pub fn unlock(path: &Path, password: &str, out: &Path) -> Result<Unlocked, String> {
    let doc = open_with(path, password)?;
    let owner = doc.owner;
    let mut doc = doc.doc;
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).map_err(|e| e.to_string())?;
    write_replacing(out, &bytes)?;
    Ok(Unlocked { owner })
}

/// `password` is `path`'s owner password (it gives every right).
pub fn is_owner_password(path: &Path, password: &str) -> Result<bool, String> {
    let bytes = read_pdf_bytes(path).map_err(|e| e.to_string())?;
    let doc = Document::load_mem(&bytes).map_err(|e| e.to_string())?;
    Ok(security(&doc).is_some_and(|probe| probe.authenticate_owner_password(password).is_ok()))
}

/// Runs `write` to `out`, or, with a lock, to a staging copy that is then
/// locked into `out` (`out` may be the lock's source itself).
pub fn with_lock<T>(out: &Path, lock: Option<&Lock>, write: impl FnOnce(&Path) -> Result<T, String>) -> Result<T, String> {
    let Some(lock) = lock else { return write(out) };
    // Read before anything is written: `out` may be the source.
    let state = lock.state()?;
    let stage = stage_path("pdf");
    let result = write(&stage).and_then(|v| lock_into(&stage, &state, out).map(|_| v));
    let _ = std::fs::remove_file(&stage);
    result
}

/// The same for a command that writes files into a folder (it returns their
/// paths): each file written is locked into `dir`, and their paths there returned.
pub fn with_lock_dir(dir: &Path, lock: Option<&Lock>, write: impl FnOnce(&Path) -> Result<Vec<PathBuf>, String>) -> Result<Vec<PathBuf>, String> {
    let Some(lock) = lock else { return write(dir) };
    let state = lock.state()?;
    let stage = stage_path("dir");
    let result = std::fs::create_dir_all(&stage).map_err(|e| e.to_string()).and_then(|_| write(&stage)).and_then(|written| {
        written
            .iter()
            .map(|f| {
                let target = dir.join(f.file_name().ok_or("no file name")?);
                lock_into(f, &state, &target).map(|_| target)
            })
            .collect()
    });
    let _ = std::fs::remove_dir_all(&stage);
    result
}

/// Writes `plain` to `out` encrypted with AES-256 (V5 R6): `user` opens it,
/// `owner` ("" = the user password) also; every permission granted.
pub fn protect(plain: &Path, out: &Path, user: &str, owner: &str) -> Result<(), String> {
    if user.is_empty() {
        return Err("EMPTY_PASSWORD".into());
    }
    let owner = if owner.is_empty() { user } else { owner };
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(|e| e.to_string())?;
    let filter: Arc<dyn CryptFilter> = Arc::new(Aes256CryptFilter);
    let state = EncryptionState::try_from(EncryptionVersion::V5 {
        encrypt_metadata: true,
        crypt_filters: BTreeMap::from([(b"StdCF".to_vec(), filter)]),
        file_encryption_key: &key,
        stream_filter: b"StdCF".to_vec(),
        string_filter: b"StdCF".to_vec(),
        owner_password: owner,
        user_password: user,
        permissions: Permissions::all(),
    })
    .map_err(|e| e.to_string())?;
    let mut doc = load_document(plain).map_err(|e| e.to_string())?;
    if doc.trailer.get(b"ID").is_err() {
        let mut id = [0u8; 16];
        getrandom::fill(&mut id).map_err(|e| e.to_string())?;
        let id = Object::String(id.to_vec(), StringFormat::Hexadecimal);
        doc.trailer.set("ID", Object::Array(vec![id.clone(), id]));
    }
    encrypt_and_write(doc, &state, out)
}

/// The unlocked copies in `temp`: of the tab `tab` (all tabs: None), except
/// `keep`. Returns how many were deleted.
pub fn discard_unlocked(temp: &Path, tab: Option<&str>, keep: &[PathBuf]) -> usize {
    let Ok(entries) = std::fs::read_dir(temp) else { return 0 };
    let tag = tab.map(|t| format!("-{t}-"));
    let keep: Vec<String> = keep.iter().filter_map(|k| k.file_name()).map(|n| n.to_string_lossy().to_lowercase()).collect();
    let mut n = 0;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(rest) = name.strip_prefix(UNLOCKED_PREFIX) else { continue };
        if tag.as_ref().is_some_and(|t| !rest.contains(t.as_str())) || keep.contains(&name.to_lowercase()) {
            continue;
        }
        let path = entry.path();
        let gone = if path.is_dir() { std::fs::remove_dir_all(&path) } else { std::fs::remove_file(&path) };
        if gone.is_ok() {
            n += 1;
        }
    }
    n
}

/// Names of the unlocked copies (decrypted, in the temp folder).
pub const UNLOCKED_PREFIX: &str = "pdf-rider-unlocked-";

const PAD: [u8; 32] = [
    0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08, 0x2E, 0x2E, 0x00, 0xB6, 0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C,
    0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
];

/// Every permission of P granted (bits 3-6 and 9-12).
fn all_granted(p: i64) -> bool {
    let wanted = 0b1111_0011_1100;
    p & wanted == wanted
}

/// A document holding `doc`'s encryption dictionary and ID, to check
/// passwords against; None when `doc` is not encrypted. lopdf drops the
/// dictionary once it has decrypted a file that opens without a password.
fn security(doc: &Document) -> Option<Document> {
    let mut probe = Document::new();
    if let Ok(id) = doc.trailer.get(b"ID") {
        probe.trailer.set("ID", id.clone());
    }
    let dict = if let Ok(dict) = doc.get_encrypted() {
        dict.clone()
    } else {
        doc.encryption_state.as_ref()?.encode().ok()?
    };
    let id = probe.add_object(dict);
    probe.trailer.set("Encrypt", id);
    Some(probe)
}

struct Opened {
    doc: Document,
    owner: bool,
}

/// `path` decrypted with `password`, or WRONG_PASSWORD.
fn open_with(path: &Path, password: &str) -> Result<Opened, String> {
    let bytes = read_pdf_bytes(path).map_err(|e| e.to_string())?;
    open_mem_with(&bytes, password)
}

/// A file's bytes decrypted with `password` (its key kept in
/// `encryption_state`), or WRONG_PASSWORD.
pub(crate) fn open_bytes_with(bytes: &[u8], password: &str) -> Result<Document, String> {
    open_mem_with(bytes, password).map(|o| o.doc)
}

fn open_mem_with(bytes: &[u8], password: &str) -> Result<Opened, String> {
    let probe = security(&Document::load_mem(bytes).map_err(|e| e.to_string())?).ok_or("NOT_ENCRYPTED")?;
    let owner = probe.authenticate_owner_password(password).is_ok();
    // lopdf 0.39 accepts the owner password of a revision 2-4 file but derives
    // the file key from it as if it were the user password: give it the user
    // password, recovered from the owner password (ISO 32000 algorithm 7).
    let mut given = password.to_string();
    if owner && probe.authenticate_user_password(password).is_err() {
        if let Some(user) = user_password_from_owner(&probe, password) {
            given = user;
        }
    }
    match Document::load_mem_with_password(bytes, &given) {
        Ok(doc) if doc.encryption_state.is_some() => Ok(Opened { doc, owner }),
        Ok(_) | Err(lopdf::Error::InvalidPassword) | Err(lopdf::Error::Decryption(_)) => Err(WRONG_PASSWORD.into()),
        Err(e) => Err(e.to_string()),
    }
}

/// Algorithm 7 (revisions 2 to 4): the user password, from the owner password.
fn user_password_from_owner(probe: &Document, owner: &str) -> Option<String> {
    let dict = probe.get_encrypted().ok()?;
    let r = dict.get(b"R").and_then(Object::as_i64).ok()?;
    if !(2..=4).contains(&r) {
        return None;
    }
    let o = dict.get(b"O").and_then(Object::as_str).ok()?;
    let n = if r == 2 { 5 } else { (dict.get(b"Length").and_then(Object::as_i64).unwrap_or(40) / 8).clamp(5, 16) as usize };
    let pw: Vec<u8> = owner.chars().map(|c| u8::try_from(u32::from(c)).unwrap_or(b'?')).take(32).collect();
    let mut h: [u8; 16] = Md5::new().chain_update(&pw).chain_update(&PAD[..32 - pw.len()]).finalize().into();
    if r >= 3 {
        for _ in 0..50 {
            h = Md5::digest(&h[..n]).into();
        }
    }
    let key = &h[..n];
    let mut user = o.to_vec();
    if r == 2 {
        user = rc4(key, &user);
    } else {
        for i in (0..=19u8).rev() {
            let k: Vec<u8> = key.iter().map(|b| b ^ i).collect();
            user = rc4(&k, &user);
        }
    }
    // The padded user password: cut where the padding starts
    let len = (0..=32).find(|&i| user[i..] == PAD[..32 - i])?;
    decode_text_string(&Object::String(user[..len].to_vec(), StringFormat::Literal)).ok()
}

fn rc4(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut s: [u8; 256] = std::array::from_fn(|i| i as u8);
    let mut j = 0u8;
    for i in 0..256 {
        j = j.wrapping_add(s[i]).wrapping_add(key[i % key.len()]);
        s.swap(i, j as usize);
    }
    let (mut i, mut j) = (0u8, 0u8);
    data.iter()
        .map(|b| {
            i = i.wrapping_add(1);
            j = j.wrapping_add(s[i as usize]);
            s.swap(i as usize, j as usize);
            b ^ s[s[i as usize].wrapping_add(s[j as usize]) as usize]
        })
        .collect()
}

/// A protection, read from the file it is put back from.
struct LockState {
    state: EncryptionState,
    id: Option<Object>,
}

impl Lock {
    fn state(&self) -> Result<LockState, String> {
        let opened = open_with(Path::new(&self.source), &self.password)?;
        let id = opened.doc.trailer.get(b"ID").ok().cloned();
        let state = opened.doc.encryption_state.ok_or("NOT_ENCRYPTED")?;
        Ok(LockState { state, id })
    }
}

/// `plain` encrypted with `lock`, written to `out`. The ID is the source's:
/// revisions 2 to 4 derive the file key from it.
fn lock_into(plain: &Path, lock: &LockState, out: &Path) -> Result<(), String> {
    let mut doc = load_document(plain).map_err(|e| e.to_string())?;
    if let Some(id) = &lock.id {
        doc.trailer.set("ID", id.clone());
    }
    encrypt_and_write(doc, &lock.state, out)
}

fn encrypt_and_write(mut doc: Document, state: &EncryptionState, out: &Path) -> Result<(), String> {
    doc.encryption_state = None;
    doc.trailer.remove(b"Encrypt");
    doc.encrypt(state).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).map_err(|e| e.to_string())?;
    write_replacing(out, &bytes)
}

/// Writes `bytes` to `path` through a file beside it, renamed over it: a
/// failure never leaves half a file in place of the one there.
pub(crate) fn write_replacing(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let name = path.file_name().ok_or("no file name")?.to_string_lossy();
    let tmp = path.with_file_name(format!(".{name}.pdf-rider-{}.tmp", std::process::id()));
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// A staging path in the temp folder, swept at start if a crash leaves it.
fn stage_path(kind: &str) -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let n = N.fetch_add(1, Ordering::Relaxed);
    let ext = if kind == "pdf" { ".pdf" } else { "" };
    std::env::temp_dir().join(format!("{UNLOCKED_PREFIX}stage-{}-{n}{ext}", std::process::id()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Document, Object, ObjectId, Stream};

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
            let by_owner = dir.path(&format!("{name}-by-owner.pdf"));
            assert_eq!(unlock(&out, owner, &by_owner).unwrap(), Unlocked { owner: true }, "{name}");
            assert!(text(&by_owner, None).unwrap().contains("page 1"), "{name}: the owner password, never given, still opens it");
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
    fn text_markup_saved_into_a_protected_file_keeps_its_protection() {
        use crate::pdf::models::{Annotation, MarkupAnnotation, MarkupStyle, RgbColor};
        let dir = TempDir::new("markup");
        let (name, user) = ("user-aes-256", "rider-aes256 é");
        let plain = dir.path("plain.pdf");
        unlock(&fixture(name), user, &plain).unwrap();
        let out = dir.path("saved.pdf");
        let lock = Lock { source: fixture(name).to_string_lossy().into_owned(), password: user.into() };
        let ann = Annotation::Markup(MarkupAnnotation {
            page: 1, x: 72.0, y: 700.0, width: 200.0, height: 24.0,
            color: RgbColor { r: 255, g: 204, b: 0 }, style: MarkupStyle::Highlight,
            quads: vec![[72.0, 724.0, 272.0, 724.0, 72.0, 700.0, 272.0, 700.0]],
        });
        with_lock(&out, Some(&lock), |dest| {
            crate::commands::pdf::save_annotated_pdf_plain(
                plain.to_string_lossy().into_owned(), dest.to_string_lossy().into_owned(), vec![ann], 0, vec![])
        }).unwrap();

        assert!(needs_password(&out), "still needs its password");
        let doc = Document::load_with_password(&out, user).unwrap();
        let page = doc.get_dictionary(*doc.get_pages().get(&1).unwrap()).unwrap();
        let annot = page.get(b"Annots").unwrap().as_array().unwrap()[0].as_reference().unwrap();
        let d = doc.get_dictionary(annot).unwrap();
        assert_eq!(d.get(b"Subtype").unwrap().as_name().unwrap(), b"Highlight");
        assert_eq!(d.get(b"QuadPoints").unwrap().as_array().unwrap().len(), 8);
        let ap = d.get(b"AP").unwrap().as_dict().unwrap().get(b"N").unwrap().as_reference().unwrap();
        let ops = doc.get_object(ap).unwrap().as_stream().unwrap().decompressed_content().unwrap();
        assert!(String::from_utf8_lossy(&ops).contains("PRMultiply gs"), "its appearance reads back decrypted");
        let meta = crate::pdf::writer::load_meta(&doc);
        assert!(matches!(&meta.annotations[..], [Annotation::Markup(_)]), "editable again with the password");
    }

    #[test]
    fn a_drawing_saved_into_a_protected_file_keeps_its_protection() {
        use crate::pdf::models::{Annotation, InkAnnotation, RgbColor};
        let dir = TempDir::new("ink");
        let (name, user) = ("user-aes-256", "rider-aes256 é");
        let plain = dir.path("plain.pdf");
        unlock(&fixture(name), user, &plain).unwrap();
        let out = dir.path("saved.pdf");
        let lock = Lock { source: fixture(name).to_string_lossy().into_owned(), password: user.into() };
        let ann = Annotation::Ink(InkAnnotation {
            page: 1, x: 72.0, y: 700.0, width: 200.0, height: 24.0,
            color: RgbColor { r: 30, g: 58, b: 138 }, stroke_width: 2.0,
            strokes: vec![vec![72.0, 700.0, 272.0, 724.0]], pressures: None, nib: None,
        });
        with_lock(&out, Some(&lock), |dest| {
            crate::commands::pdf::save_annotated_pdf_plain(
                plain.to_string_lossy().into_owned(), dest.to_string_lossy().into_owned(), vec![ann], 0, vec![])
        }).unwrap();

        assert!(needs_password(&out), "still needs its password");
        let doc = Document::load_with_password(&out, user).unwrap();
        let page = doc.get_dictionary(*doc.get_pages().get(&1).unwrap()).unwrap();
        let annot = page.get(b"Annots").unwrap().as_array().unwrap()[0].as_reference().unwrap();
        let d = doc.get_dictionary(annot).unwrap();
        assert_eq!(d.get(b"Subtype").unwrap().as_name().unwrap(), b"Ink");
        let ap = d.get(b"AP").unwrap().as_dict().unwrap().get(b"N").unwrap().as_reference().unwrap();
        let s = doc.get_object(ap).unwrap().as_stream().unwrap();
        // Short enough to stay uncompressed.
        let ops = s.decompressed_content().unwrap_or_else(|_| s.content.clone());
        assert!(String::from_utf8_lossy(&ops).contains("72.0000 700.0000 m 272.0000 724.0000 l S"), "its appearance reads back decrypted");
        let meta = crate::pdf::writer::load_meta(&doc);
        assert!(matches!(&meta.annotations[..], [Annotation::Ink(_)]), "editable again with the password");
    }

    #[test]
    fn a_note_saved_into_a_protected_file_keeps_its_protection() {
        use crate::pdf::models::{Annotation, NoteAnnotation, RgbColor};
        let dir = TempDir::new("note");
        let (name, user) = ("user-aes-256", "rider-aes256 é");
        let plain = dir.path("plain.pdf");
        unlock(&fixture(name), user, &plain).unwrap();
        let out = dir.path("saved.pdf");
        let lock = Lock { source: fixture(name).to_string_lossy().into_owned(), password: user.into() };
        let ann = Annotation::Note(NoteAnnotation {
            page: 1, x: 72.0, y: 700.0, width: 20.0, height: 20.0,
            color: RgbColor { r: 242, g: 194, b: 0 }, contents: "Vérifier — 確認".into(), open: false, source: None, author: None, modified: None,
        });
        with_lock(&out, Some(&lock), |dest| {
            crate::commands::pdf::save_annotated_pdf_plain(
                plain.to_string_lossy().into_owned(), dest.to_string_lossy().into_owned(), vec![ann], 0, vec![])
        }).unwrap();

        assert!(needs_password(&out), "still needs its password");
        let doc = Document::load_with_password(&out, user).unwrap();
        let page = doc.get_dictionary(*doc.get_pages().get(&1).unwrap()).unwrap();
        let annot = page.get(b"Annots").unwrap().as_array().unwrap()[0].as_reference().unwrap();
        let d = doc.get_dictionary(annot).unwrap();
        assert_eq!(d.get(b"Subtype").unwrap().as_name().unwrap(), b"Text");
        let contents = crate::pdf::writer::pdf_text_to_string(d.get(b"Contents").unwrap().as_str().unwrap());
        assert_eq!(contents.as_deref(), Some("Vérifier — 確認"), "its comment reads back decrypted");
        let meta = crate::pdf::writer::load_meta(&doc);
        assert!(matches!(&meta.annotations[..], [Annotation::Note(_)]), "editable again with the password");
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

    /// A file using object streams, its content streams' /Length indirect
    /// (Acrobat / iLovePDF style), as pdf.rs and flatten.rs warn about.
    fn object_stream_pdf(path: &Path, marker: &str) {
        let tmp = path.with_extension("plain.pdf");
        plain_pdf(&tmp, marker);
        let mut doc = Document::load(&tmp).unwrap();
        let _ = std::fs::remove_file(&tmp);
        let streams: Vec<ObjectId> = doc.objects.iter().filter(|(_, o)| matches!(o, Object::Stream(_))).map(|(id, _)| *id).collect();
        for id in streams {
            let len = doc.get_object(id).unwrap().as_stream().unwrap().content.len() as i64;
            let len_id = doc.add_object(Object::Integer(len));
            doc.get_object_mut(id).unwrap().as_stream_mut().unwrap().dict.set("Length", Object::Reference(len_id));
        }
        let mut file = std::fs::File::create(path).unwrap();
        doc.save_modern(&mut file).unwrap();
        assert!(std::fs::read(path).unwrap().windows(6).any(|w| w == b"ObjStm"));
    }

    #[test]
    fn object_stream_files_keep_their_content_through_every_rewrite() {
        let dir = TempDir::new("objstm");
        let plain = dir.path("plain.pdf");
        object_stream_pdf(&plain, "OBJSTM PAGE");
        // Protect it, unlock it, and write from the unlocked copy with the lock
        let protected = dir.path("protected.pdf");
        protect(&plain, &protected, "pw", "").unwrap();
        assert!(text(&protected, Some("pw")).unwrap().contains("OBJSTM PAGE"), "protected");
        let unlocked = dir.path("unlocked.pdf");
        unlock(&protected, "pw", &unlocked).unwrap();
        assert!(text(&unlocked, None).unwrap().contains("OBJSTM PAGE"), "unlocked");
        let lock = Lock { source: protected.to_string_lossy().into_owned(), password: "pw".into() };
        let resaved = dir.path("resaved.pdf");
        with_lock(&resaved, Some(&lock), |out| std::fs::copy(&plain, out).map(|_| ()).map_err(|e| e.to_string())).unwrap();
        assert!(text(&resaved, Some("pw")).unwrap().contains("OBJSTM PAGE"), "locked from an object-stream file");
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
