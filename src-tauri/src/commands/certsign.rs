//! Certificate signatures: see pdf/certsign.rs (the PDF) and certsign_win.rs
//! (the certificates and the cryptography, through Windows). A .pfx password
//! stays in memory: it is never logged, stored, or put in an error message,
//! and it is wiped once the file is imported.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use serde::Deserialize;

use crate::commands::pdf::save_annotated_pdf;
use crate::pdf::certsign::{find_signatures, sign_pdf, CmsSigner, SignOptions};
use crate::pdf::models::{Annotation, SignatureAnnotation};
use crate::pdf::text_edit::TextEdit;
use crate::pdf::writer::FormFieldValue;
use crate::pdf::protect::{write_replacing, Lock, UNLOCKED_PREFIX};

#[cfg(windows)]
use crate::certsign_win::{self, CertificateInfo, SignatureCheck, Source, WinSigner};

/// Where the certificate to sign with is.
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CertSource {
    /// In the user's personal store (smart cards included), by thumbprint.
    Store { id: String },
    /// In a .pfx/.p12 file, with its password.
    Pfx { path: String, password: String },
}

/// The changes not saved yet, signed with the document.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Edits {
    pub annotations: Vec<Annotation>,
    pub rotation_delta: i64,
    pub form_fields: Vec<FormFieldValue>,
    /// Unsaved edits of the page text (#66), saved with the rest before signing.
    #[serde(default)]
    pub text_edits: Vec<TextEdit>,
}

/// What signing needs besides the certificate.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignRequest {
    /// The document's file (for a protected one, the protected file itself).
    pub source_path: String,
    /// The file the viewer shows (its unlocked or working copy, else the file).
    pub display_path: String,
    pub output_path: String,
    /// Unsaved changes: saved first (with the document's protection), then signed.
    pub edits: Option<Edits>,
    pub lock: Option<Lock>,
    /// The box the signature shows in, its appearance drawn by the frontend; None: invisible.
    pub visible: Option<SignatureAnnotation>,
    /// The signing time, a PDF date in the PC's time zone.
    pub signing_time: String,
}

/// The certificates of the user's personal store that can sign.
#[tauri::command]
pub async fn signing_certificates() -> Result<Vec<CertificateInfoOut>, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(certsign_win::store_certificates).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        Ok(Vec::new())
    }
}

/// The certificate a .pfx/.p12 file signs with (WRONG_PASSWORD, NOT_A_PFX,
/// NO_SIGNING_CERTIFICATE).
#[tauri::command]
pub async fn pfx_certificate(path: String, password: String) -> Result<CertificateInfoOut, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            let bytes = std::fs::read(&path).map_err(|_| "NOT_A_PFX".to_string())?;
            certsign_win::pfx_certificate(bytes, password)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (path, password);
        Err("UNSUPPORTED".into())
    }
}

/// Signs the document into `output_path` (a new revision appended to its
/// bytes). Returns the signer's name.
#[tauri::command]
pub async fn sign_with_certificate(request: SignRequest, certificate: CertSource) -> Result<String, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            let source = match certificate {
                CertSource::Store { id } => Source::Store(id),
                CertSource::Pfx { path, password } => {
                    let bytes = std::fs::read(&path).map_err(|_| "NOT_A_PFX".to_string())?;
                    Source::Pfx(bytes, password)
                }
            };
            let mut signer = WinSigner::new(source)?;
            let name = signer.signer_name();
            sign_file(&request, &name, &mut signer)?;
            Ok(name)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (request, certificate);
        Err("UNSUPPORTED".into())
    }
}

/// The signatures of `file_path` (opened with `password` when protected), checked.
#[tauri::command]
pub async fn pdf_signatures(file_path: String, password: Option<String>) -> Result<Vec<SignatureCheckOut>, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            // As it is on disk: what follows %%EOF may be covered by a signature
            let bytes = std::fs::read(&file_path).map_err(|e| e.to_string())?;
            Ok(find_signatures(&bytes, password.as_deref())?.iter().map(|f| certsign_win::check(f, &bytes)).collect())
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (file_path, password);
        Ok(Vec::new())
    }
}

#[cfg(windows)]
type CertificateInfoOut = CertificateInfo;
#[cfg(windows)]
type SignatureCheckOut = SignatureCheck;
#[cfg(not(windows))]
type CertificateInfoOut = serde_json::Value;
#[cfg(not(windows))]
type SignatureCheckOut = serde_json::Value;

/// Signs the document of `req` with `signer`: its file as it is, or, with
/// unsaved changes, the file they save to (with its protection), first.
pub(crate) fn sign_file(req: &SignRequest, signer_name: &str, signer: &mut dyn CmsSigner) -> Result<(), String> {
    let password = req.lock.as_ref().map(|l| l.password.as_str());
    let staged = match &req.edits {
        Some(e) => {
            let stage = stage_path();
            let saved = save_annotated_pdf(
                req.display_path.clone(),
                stage.to_string_lossy().into_owned(),
                e.annotations.clone(),
                e.rotation_delta,
                e.form_fields.clone(),
                req.lock.clone(),
                Some(e.text_edits.clone()),
            );
            if let Err(err) = saved {
                let _ = std::fs::remove_file(&stage);
                return Err(err);
            }
            Some(stage)
        }
        None => None,
    };
    let base = staged.as_deref().unwrap_or(Path::new(&req.source_path));
    // As it is on disk: sign_pdf keeps what an earlier signature may cover
    let result = std::fs::read(base).map_err(|e| e.to_string()).and_then(|bytes| {
        let opts = SignOptions { visible: req.visible.clone(), signer_name: signer_name.to_string(), signing_time: req.signing_time.clone() };
        let signed = sign_pdf(&bytes, password, &opts, signer)?;
        write_replacing(Path::new(&req.output_path), &signed)
    });
    if let Some(stage) = staged {
        let _ = std::fs::remove_file(stage);
    }
    result
}

/// A staging file in the temp folder, swept at start if a crash leaves it.
fn stage_path() -> PathBuf {
    static N: AtomicUsize = AtomicUsize::new(0);
    let n = N.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!("{UNLOCKED_PREFIX}certsign-{}-{n}.pdf", std::process::id()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::certsign::tests::{sample_pdf, sig_box, FakeSigner};

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("pdf-rider-certsign-cmd-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
        fn path(&self, name: &str) -> String {
            self.0.join(name).to_string_lossy().into_owned()
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn request(dir: &TempDir, source: &str, edits: Option<Edits>, lock: Option<Lock>) -> SignRequest {
        SignRequest {
            source_path: source.into(),
            display_path: source.into(),
            output_path: dir.path("signed.pdf"),
            edits,
            lock,
            visible: Some(sig_box(1, 0)),
            signing_time: "D:20261216120000+01'00'".into(),
        }
    }

    /// Tests that sign with changes take turns: each checks that no staging
    /// file of this process is left, which another one could be writing.
    static STAGING: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn without_changes_the_file_is_signed_as_it_is() {
        let dir = TempDir::new("as-is");
        let src = dir.path("doc.pdf");
        std::fs::write(&src, sample_pdf(1, false, false)).unwrap();
        let req = request(&dir, &src, None, None);
        sign_file(&req, "Ada", &mut FakeSigner::new()).unwrap();
        let out = std::fs::read(&req.output_path).unwrap();
        assert!(out.starts_with(&std::fs::read(&src).unwrap()), "the original bytes, then the signature");
        assert_eq!(find_signatures(&out, None).unwrap()[0].name.as_deref(), Some("Ada"));
    }

    #[test]
    fn unsaved_changes_are_saved_then_signed() {
        let _turn = STAGING.lock().unwrap_or_else(|e| e.into_inner());
        let dir = TempDir::new("edits");
        let src = dir.path("doc.pdf");
        std::fs::write(&src, sample_pdf(1, false, false)).unwrap();
        let text: Annotation = serde_json::from_value(serde_json::json!({
            "kind": "text", "page": 1, "x": 72.0, "y": 500.0, "width": 300.0,
            "content": "ADDED BEFORE SIGNING", "fontSize": 12.0, "color": { "r": 0, "g": 0, "b": 0 },
            "bold": false, "italic": false, "underline": false, "alignment": "left"
        }))
        .unwrap();
        let edits = Edits { annotations: vec![text], rotation_delta: 0, form_fields: vec![], text_edits: vec![] };
        let req = request(&dir, &src, Some(edits), None);
        sign_file(&req, "Ada", &mut FakeSigner::new()).unwrap();
        let out = std::fs::read(&req.output_path).unwrap();
        let doc = lopdf::Document::load_mem(&out).unwrap();
        assert!(doc.extract_text(&[1]).unwrap().contains("ADDED BEFORE SIGNING"));
        assert!(find_signatures(&out, None).unwrap()[0].covers_whole_file);
        let left: Vec<_> = std::fs::read_dir(std::env::temp_dir())
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.starts_with(&format!("{UNLOCKED_PREFIX}certsign-{}-", std::process::id())))
            .collect();
        assert!(left.is_empty(), "no staging file left: {left:?}");
    }

    #[test]
    fn unsaved_text_edits_are_saved_then_signed() {
        let _turn = STAGING.lock().unwrap_or_else(|e| e.into_inner());
        let dir = TempDir::new("text-edits");
        let src = dir.path("doc.pdf");
        let base = sample_pdf(1, false, false);
        std::fs::write(&src, &base).unwrap();
        let doc = lopdf::Document::load_mem(&base).unwrap();
        let runs = crate::pdf::text_edit::page_text(&doc, 1, &Default::default()).unwrap().runs;
        let run = runs.iter().find(|r| r.text.contains("PAGE 1")).expect("the page's line");
        let edit = TextEdit { page: 1, run: run.id, original: run.text.clone(), content: "PAGE ONE".into() };
        let edits = Edits { annotations: vec![], rotation_delta: 0, form_fields: vec![], text_edits: vec![edit] };
        let req = request(&dir, &src, Some(edits), None);
        sign_file(&req, "Ada", &mut FakeSigner::new()).unwrap();
        let out = std::fs::read(&req.output_path).unwrap();
        let text = lopdf::Document::load_mem(&out).unwrap().extract_text(&[1]).unwrap();
        assert!(text.contains("PAGE ONE") && !text.contains("PAGE 1"), "the edited line is in the signed copy: {text:?}");
        assert!(find_signatures(&out, None).unwrap()[0].covers_whole_file);
    }

    #[test]
    fn a_protected_document_is_signed_from_its_protected_file() {
        let _turn = STAGING.lock().unwrap_or_else(|e| e.into_inner());
        let dir = TempDir::new("protected");
        let src = dir.path("doc.pdf");
        std::fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/encrypted/user-aes-128.pdf"), &src).unwrap();
        let lock = Lock { source: src.clone(), password: "rider-aes128".into() };
        // Without changes: its bytes as they are
        let req = request(&dir, &src, None, Some(lock.clone()));
        sign_file(&req, "Ada", &mut FakeSigner::new()).unwrap();
        let out = std::fs::read(&req.output_path).unwrap();
        assert!(out.starts_with(&std::fs::read(&src).unwrap()));
        assert!(crate::pdf::protect::lock_info(Path::new(&req.output_path)).unwrap().needs_password);
        // With changes, saved from its unlocked copy: still protected, signed
        let unlocked = dir.path("unlocked.pdf");
        crate::pdf::protect::unlock(Path::new(&src), "rider-aes128", Path::new(&unlocked)).unwrap();
        let mut req = request(&dir, &src, Some(Edits { annotations: vec![], rotation_delta: 90, form_fields: vec![], text_edits: vec![] }), Some(lock));
        req.display_path = unlocked;
        sign_file(&req, "Ada", &mut FakeSigner::new()).unwrap();
        let out = std::fs::read(&req.output_path).unwrap();
        assert!(crate::pdf::protect::lock_info(Path::new(&req.output_path)).unwrap().needs_password);
        let found = find_signatures(&out, Some("rider-aes128")).unwrap();
        assert!(found.len() == 1 && found[0].covers_whole_file);
    }
}
