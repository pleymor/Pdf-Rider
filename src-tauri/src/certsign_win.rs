//! Certificate signatures: the Windows side (CryptoAPI, crypt32).
//!
//! Certificates come from the user's personal store (`CurrentUser\My`, which
//! also lists the certificates of a smart card or an ID card in its reader)
//! or from a .pfx/.p12 file, imported in memory only (`PKCS12_NO_PERSIST_KEY`:
//! nothing is added to the store or written to disk; the file's bytes and
//! password are wiped once imported). The CMS is computed by Windows with the
//! certificate's own key (`CryptMsgOpenToEncode`): the private key never
//! leaves the store, the card or the in-memory import, and a card's PIN is
//! asked by Windows.
//!
//! Checks are offline: the signature against the bytes it covers
//! (`CryptVerifyDetachedMessageSignature`), and the signer's certificate
//! chained to a root this PC trusts, from what is already on the PC and in the
//! signature (`CERT_CHAIN_CACHE_ONLY_URL_RETRIEVAL`): no download, no
//! revocation check.

use std::ffi::c_void;

use serde::Serialize;
use windows::core::{PCSTR, PCWSTR, PSTR};
use windows::Win32::Security::Cryptography::*;

use crate::pdf::certsign::{signing_certificate_v2, CmsSigner, FoundSignature, CMS_OVERHEAD, OID_SIGNING_CERTIFICATE_V2};

const ENCODING: CERT_QUERY_ENCODING_TYPE = CERT_QUERY_ENCODING_TYPE(X509_ASN_ENCODING.0 | PKCS_7_ASN_ENCODING.0);
const OID_SHA256: &[u8] = b"2.16.840.1.101.3.4.2.1\0";

/// A certificate that can sign.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CertificateInfo {
    /// Its SHA-1 thumbprint, in hexadecimal: how the store finds it again.
    pub id: String,
    /// Who it names (the subject's common name, or e-mail).
    pub name: String,
    /// Who issued it.
    pub issuer: String,
    /// Valid until (YYYY-MM-DD).
    pub not_after: String,
}

/// What a signature check found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureCheck {
    pub field: String,
    /// The signer's name, from its certificate (else the signature's /Name).
    pub signer: Option<String>,
    pub issuer: Option<String>,
    /// The signing time the signature claims (a PDF date: the signer's clock).
    pub time: Option<String>,
    /// The bytes it covers are those that were signed, with that certificate.
    pub intact: bool,
    /// Nothing was added to the file after it.
    pub covers_whole_file: bool,
    /// The signer's certificate leads to a root this PC trusts and is valid
    /// now (the signing time it claims is only the signer's clock).
    pub trusted: bool,
}

/// Where the certificate to sign with is.
pub enum Source {
    /// In the user's personal store, by thumbprint.
    Store(String),
    /// In a .pfx/.p12 file: its bytes and password (wiped once imported).
    Pfx(Vec<u8>, String),
}

// ── Handles freed when dropped ────────────────────────────────────────────────

struct Store(HCERTSTORE);
impl Drop for Store {
    fn drop(&mut self) {
        unsafe {
            let _ = CertCloseStore(Some(self.0), 0);
        }
    }
}

struct Cert(*const CERT_CONTEXT);
impl Drop for Cert {
    fn drop(&mut self) {
        unsafe {
            let _ = CertFreeCertificateContext(Some(self.0));
        }
    }
}
impl Cert {
    fn der(&self) -> &[u8] {
        unsafe { std::slice::from_raw_parts((*self.0).pbCertEncoded, (*self.0).cbCertEncoded as usize) }
    }
    fn name(&self, issuer: bool) -> String {
        let flags = if issuer { CERT_NAME_ISSUER_FLAG } else { 0 };
        unsafe {
            let n = CertGetNameStringW(self.0, CERT_NAME_SIMPLE_DISPLAY_TYPE, flags, None, None);
            let mut buf = vec![0u16; n as usize];
            let n = CertGetNameStringW(self.0, CERT_NAME_SIMPLE_DISPLAY_TYPE, flags, None, Some(&mut buf));
            String::from_utf16_lossy(&buf[..(n as usize).saturating_sub(1)])
        }
    }
    fn thumbprint(&self) -> String {
        prop(self.0, CERT_HASH_PROP_ID).map(|h| h.iter().map(|b| format!("{b:02X}")).collect()).unwrap_or_default()
    }
    fn has_private_key(&self) -> bool {
        [CERT_KEY_PROV_INFO_PROP_ID, CERT_KEY_CONTEXT_PROP_ID, CERT_NCRYPT_KEY_HANDLE_PROP_ID].iter().any(|&id| prop(self.0, id).is_some())
    }
    /// Valid now, and its key usage (when it says) allows signing.
    fn can_sign(&self) -> bool {
        unsafe {
            if CertVerifyTimeValidity(None, (*self.0).pCertInfo) != 0 {
                return false;
            }
            let mut usage = [0u8; 2];
            match CertGetIntendedKeyUsage(ENCODING, (*self.0).pCertInfo, &mut usage) {
                Ok(()) => u32::from(usage[0]) & (CERT_DIGITAL_SIGNATURE_KEY_USAGE | CERT_NON_REPUDIATION_KEY_USAGE) != 0,
                // No key usage extension: any use
                Err(_) => true,
            }
        }
    }
    fn not_after(&self) -> String {
        unsafe {
            let ft = (*(*self.0).pCertInfo).NotAfter;
            let mut st = windows::Win32::Foundation::SYSTEMTIME::default();
            if windows::Win32::System::Time::FileTimeToSystemTime(&ft, &mut st).is_err() {
                return String::new();
            }
            format!("{:04}-{:02}-{:02}", st.wYear, st.wMonth, st.wDay)
        }
    }
    fn info(&self) -> CertificateInfo {
        CertificateInfo { id: self.thumbprint(), name: self.name(false), issuer: self.name(true), not_after: self.not_after() }
    }
}

fn prop(cert: *const CERT_CONTEXT, id: u32) -> Option<Vec<u8>> {
    unsafe {
        let mut n = 0u32;
        CertGetCertificateContextProperty(cert, id, None, &mut n).ok()?;
        let mut buf = vec![0u8; n as usize];
        CertGetCertificateContextProperty(cert, id, Some(buf.as_mut_ptr().cast()), &mut n).ok()?;
        buf.truncate(n as usize);
        Some(buf)
    }
}

fn open_my_store() -> Result<Store, String> {
    let name: Vec<u16> = "MY\0".encode_utf16().collect();
    unsafe {
        CertOpenStore(
            CERT_STORE_PROV_SYSTEM_W,
            CERT_QUERY_ENCODING_TYPE(0),
            None,
            CERT_OPEN_STORE_FLAGS(CERT_SYSTEM_STORE_CURRENT_USER | CERT_STORE_READONLY_FLAG.0),
            Some(name.as_ptr().cast()),
        )
        .map(Store)
        .map_err(|e| e.to_string())
    }
}

/// The certificates of `store` that can sign (a private key, valid now, a
/// signing key usage).
fn signing_certs(store: &Store) -> Vec<Cert> {
    let mut out = Vec::new();
    let mut prev: *mut CERT_CONTEXT = std::ptr::null_mut();
    loop {
        prev = unsafe { CertEnumCertificatesInStore(store.0, Some(prev)) };
        if prev.is_null() {
            break;
        }
        let dup = Cert(unsafe { CertDuplicateCertificateContext(Some(prev)) });
        if dup.has_private_key() && dup.can_sign() {
            out.push(dup);
        }
    }
    out
}

/// The certificates of the user's personal store that can sign.
pub fn store_certificates() -> Result<Vec<CertificateInfo>, String> {
    let store = open_my_store()?;
    let mut certs: Vec<CertificateInfo> = signing_certs(&store).iter().map(Cert::info).collect();
    certs.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then(a.not_after.cmp(&b.not_after)));
    Ok(certs)
}

/// A .pfx/.p12 file's bytes imported in memory (keys not persisted). The
/// bytes and the password are wiped.
fn import_pfx(mut bytes: Vec<u8>, mut password: String) -> Result<Store, String> {
    let mut wide: Vec<u16> = password.encode_utf16().chain(std::iter::once(0)).collect();
    let blob = CRYPT_INTEGER_BLOB { cbData: bytes.len() as u32, pbData: bytes.as_mut_ptr() };
    let store = unsafe { PFXImportCertStore(&blob, PCWSTR(wide.as_ptr()), PKCS12_NO_PERSIST_KEY | PKCS12_ALWAYS_CNG_KSP) };
    wipe(&mut bytes);
    wide.iter_mut().for_each(|c| *c = 0);
    std::hint::black_box(&wide);
    unsafe { wipe(password.as_bytes_mut()) };
    match store {
        Ok(s) => Ok(Store(s)),
        Err(e) if e.code().0 as u32 == 0x8007_0056 => Err("WRONG_PASSWORD".into()),
        Err(_) => Err("NOT_A_PFX".into()),
    }
}

fn wipe(b: &mut [u8]) {
    b.iter_mut().for_each(|x| *x = 0);
    std::hint::black_box(b);
}

/// The certificate a .pfx/.p12 file signs with.
pub fn pfx_certificate(bytes: Vec<u8>, password: String) -> Result<CertificateInfo, String> {
    let store = import_pfx(bytes, password)?;
    let cert = signing_certs(&store).into_iter().next().ok_or("NO_SIGNING_CERTIFICATE")?;
    Ok(cert.info())
}

/// Signs with a certificate's key, through Windows.
pub struct WinSigner {
    cert: Cert,
    /// The certificates put in the signature: the signer's and its chain.
    chain: Vec<Vec<u8>>,
    _store: Store,
}

impl WinSigner {
    pub fn new(source: Source) -> Result<Self, String> {
        let (store, cert) = match source {
            Source::Store(id) => {
                let store = open_my_store()?;
                let cert = signing_certs(&store).into_iter().find(|c| c.thumbprint().eq_ignore_ascii_case(&id)).ok_or("NO_SUCH_CERTIFICATE")?;
                (store, cert)
            }
            Source::Pfx(bytes, password) => {
                let store = import_pfx(bytes, password)?;
                let cert = signing_certs(&store).into_iter().next().ok_or("NO_SIGNING_CERTIFICATE")?;
                (store, cert)
            }
        };
        let chain = chain_of(&cert, Some(&store)).unwrap_or_else(|| vec![cert.der().to_vec()]);
        Ok(WinSigner { cert, chain, _store: store })
    }
    pub fn signer_name(&self) -> String {
        self.cert.name(false)
    }
}

/// The certificates from `cert` up to its root, as far as this PC knows them.
fn chain_of(cert: &Cert, extra: Option<&Store>) -> Option<Vec<Vec<u8>>> {
    let ctx = build_chain(cert, extra)?;
    let mut out = Vec::new();
    unsafe {
        if (*ctx.0).cChain > 0 {
            let simple = *(*ctx.0).rgpChain;
            for i in 0..(*simple).cElement {
                let el = *(*simple).rgpElement.add(i as usize);
                let c = (*el).pCertContext;
                out.push(std::slice::from_raw_parts((*c).pbCertEncoded, (*c).cbCertEncoded as usize).to_vec());
            }
        }
    }
    (!out.is_empty()).then_some(out)
}

struct Chain(*mut CERT_CHAIN_CONTEXT);
impl Drop for Chain {
    fn drop(&mut self) {
        unsafe { CertFreeCertificateChain(self.0) }
    }
}

/// `cert`'s chain, offline (cache only, no root update download).
fn build_chain(cert: &Cert, extra: Option<&Store>) -> Option<Chain> {
    let para = CERT_CHAIN_PARA { cbSize: std::mem::size_of::<CERT_CHAIN_PARA>() as u32, ..Default::default() };
    let mut ctx: *mut CERT_CHAIN_CONTEXT = std::ptr::null_mut();
    unsafe {
        CertGetCertificateChain(
            None,
            cert.0,
            None,
            extra.map(|s| s.0),
            &para,
            CERT_CHAIN_CACHE_ONLY_URL_RETRIEVAL | CERT_CHAIN_DISABLE_AUTH_ROOT_AUTO_UPDATE,
            None,
            &mut ctx,
        )
        .ok()?;
    }
    (!ctx.is_null()).then_some(Chain(ctx))
}

impl CmsSigner for WinSigner {
    fn max_len(&self) -> usize {
        self.chain.iter().map(Vec::len).sum::<usize>() + CMS_OVERHEAD
    }

    fn sign(&mut self, data: &[u8]) -> Result<Vec<u8>, String> {
        unsafe {
            let mut key = HCRYPTPROV_OR_NCRYPT_KEY_HANDLE::default();
            let mut spec = CERT_KEY_SPEC(0);
            let mut free = windows::core::BOOL(0);
            CryptAcquireCertificatePrivateKey(
                self.cert.0,
                // The cache: an in-memory PFX key is only there (no provider info).
                // Through CNG even for a key of an older provider (SHA-256)
                CRYPT_ACQUIRE_PREFER_NCRYPT_KEY_FLAG | CRYPT_ACQUIRE_CACHE_FLAG,
                None,
                &mut key,
                Some(&mut spec),
                Some(&mut free),
            )
            .map_err(|e| format!("NO_PRIVATE_KEY: {e}"))?;
            let release = |key: HCRYPTPROV_OR_NCRYPT_KEY_HANDLE| {
                if free.as_bool() {
                    if spec == CERT_NCRYPT_KEY_SPEC {
                        let _ = NCryptFreeObject(NCRYPT_HANDLE(key.0));
                    } else {
                        let _ = CryptReleaseContext(key.0, 0);
                    }
                }
            };

            let mut attr_value = signing_certificate_v2(self.cert.der());
            let mut attr_blob = CRYPT_INTEGER_BLOB { cbData: attr_value.len() as u32, pbData: attr_value.as_mut_ptr() };
            let mut oid = format!("{OID_SIGNING_CERTIFICATE_V2}\0").into_bytes();
            let mut attr = CRYPT_ATTRIBUTE { pszObjId: PSTR(oid.as_mut_ptr()), cValue: 1, rgValue: &mut attr_blob };
            let mut hash_oid = OID_SHA256.to_vec();
            let mut signer = CMSG_SIGNER_ENCODE_INFO {
                cbSize: std::mem::size_of::<CMSG_SIGNER_ENCODE_INFO>() as u32,
                pCertInfo: (*self.cert.0).pCertInfo,
                dwKeySpec: spec.0,
                HashAlgorithm: CRYPT_ALGORITHM_IDENTIFIER { pszObjId: PSTR(hash_oid.as_mut_ptr()), ..Default::default() },
                // With signed attributes, Windows adds content-type and message-digest.
                cAuthAttr: 1,
                rgAuthAttr: &mut attr,
                ..Default::default()
            };
            if spec == CERT_NCRYPT_KEY_SPEC {
                signer.Anonymous.hNCryptKey = NCRYPT_KEY_HANDLE(key.0);
            } else {
                signer.Anonymous.hCryptProv = key.0;
            }
            let mut certs: Vec<CRYPT_INTEGER_BLOB> =
                self.chain.iter_mut().map(|c| CRYPT_INTEGER_BLOB { cbData: c.len() as u32, pbData: c.as_mut_ptr() }).collect();
            let info = CMSG_SIGNED_ENCODE_INFO {
                cbSize: std::mem::size_of::<CMSG_SIGNED_ENCODE_INFO>() as u32,
                cSigners: 1,
                rgSigners: &mut signer,
                cCertEncoded: certs.len() as u32,
                rgCertEncoded: certs.as_mut_ptr(),
                ..Default::default()
            };
            let msg = CryptMsgOpenToEncode(ENCODING.0, CMSG_DETACHED_FLAG, CMSG_SIGNED, (&info as *const CMSG_SIGNED_ENCODE_INFO).cast(), PCSTR::null(), None);
            if msg.is_null() {
                release(key);
                return Err(format!("SIGN_FAILED: {}", windows::core::Error::from_win32()));
            }
            let result = (|| {
                CryptMsgUpdate(msg, Some(data), true).map_err(|e| format!("SIGN_FAILED: {e}"))?;
                let mut n = 0u32;
                CryptMsgGetParam(msg, CMSG_CONTENT_PARAM, 0, None, &mut n).map_err(|e| e.to_string())?;
                let mut out = vec![0u8; n as usize];
                CryptMsgGetParam(msg, CMSG_CONTENT_PARAM, 0, Some(out.as_mut_ptr().cast::<c_void>()), &mut n).map_err(|e| e.to_string())?;
                out.truncate(n as usize);
                Ok(out)
            })();
            let _ = CryptMsgClose(Some(msg));
            release(key);
            result
        }
    }
}

/// Checks a signature found in `file`.
pub fn check(found: &FoundSignature, file: &[u8]) -> SignatureCheck {
    let mut out = SignatureCheck {
        field: found.field.clone(),
        signer: found.name.clone(),
        issuer: None,
        time: found.time.clone(),
        intact: false,
        covers_whole_file: found.covers_whole_file,
        trusted: false,
    };
    if !found.well_formed || found.cms.is_empty() {
        return out;
    }
    unsafe {
        let para = CRYPT_VERIFY_MESSAGE_PARA {
            cbSize: std::mem::size_of::<CRYPT_VERIFY_MESSAGE_PARA>() as u32,
            dwMsgAndCertEncodingType: ENCODING.0,
            ..Default::default()
        };
        // The two covered parts, as they are in the file (not copied)
        let parts = found.signed_parts(file);
        let (Ok(l0), Ok(l1)) = (u32::try_from(parts[0].len()), u32::try_from(parts[1].len())) else { return out };
        let data = [parts[0].as_ptr(), parts[1].as_ptr()];
        let len = [l0, l1];
        let mut signer: *mut CERT_CONTEXT = std::ptr::null_mut();
        let ok = CryptVerifyDetachedMessageSignature(&para, 0, &found.cms, 2, data.as_ptr(), len.as_ptr(), Some(&mut signer)).is_ok();
        if signer.is_null() {
            return out;
        }
        let cert = Cert(signer);
        out.intact = ok;
        out.signer = Some(cert.name(false));
        out.issuer = Some(cert.name(true));
        if ok {
            let msg_store = CryptGetMessageCertificates(ENCODING.0, None, 0, &found.cms).ok().map(Store);
            if let Some(chain) = build_chain(&cert, msg_store.as_ref()) {
                out.trusted = (*chain.0).TrustStatus.dwErrorStatus == 0;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pdf::certsign::tests::{sample_pdf, sig_box};
    use crate::pdf::certsign::{find_signatures, sign_pdf, SignOptions};
    use std::path::Path;

    const PASSWORD: &str = "rider-sign";

    fn pfx(name: &str) -> Vec<u8> {
        std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/certsign").join(name)).unwrap()
    }
    fn opts(visible: bool) -> SignOptions {
        SignOptions {
            visible: visible.then(|| sig_box(1, 0)),
            signer_name: "PDF Rider Test Signer".into(),
            signing_time: "D:20261216120000+01'00'".into(),
        }
    }

    #[test]
    fn a_pfx_names_its_certificate_and_refuses_a_wrong_password() {
        let info = pfx_certificate(pfx("signer-rsa.pfx"), PASSWORD.into()).unwrap();
        assert_eq!(info.name, "PDF Rider Test Signer");
        assert_eq!(info.issuer, "PDF Rider Test Signer");
        assert_eq!(info.id.len(), 40);
        assert_eq!(pfx_certificate(pfx("signer-rsa.pfx"), "wrong".into()).unwrap_err(), "WRONG_PASSWORD");
        assert_eq!(pfx_certificate(b"not a pfx".to_vec(), PASSWORD.into()).unwrap_err(), "NOT_A_PFX");
    }

    #[test]
    fn the_store_lists_without_failing() {
        // What it holds depends on the PC; every one listed can sign.
        for c in store_certificates().unwrap() {
            assert_eq!(c.id.len(), 40, "{c:?}");
        }
    }

    #[test]
    fn signs_with_rsa_and_ecdsa_keys_and_the_signature_checks_out() {
        for file in ["signer-rsa.pfx", "signer-ecdsa.pfx"] {
            for visible in [true, false] {
                let mut signer = WinSigner::new(Source::Pfx(pfx(file), PASSWORD.into())).unwrap();
                assert!(signer.signer_name().starts_with("PDF Rider Test Signer"));
                let out = sign_pdf(&sample_pdf(1, false, false), None, &opts(visible), &mut signer).unwrap();
                let found = find_signatures(&out, None).unwrap();
                assert_eq!(found.len(), 1);
                let c = check(&found[0], &out);
                assert!(c.intact, "{file}: {c:?}");
                assert!(c.covers_whole_file);
                assert!(c.signer.as_deref().unwrap().starts_with("PDF Rider Test Signer"));
                assert!(!c.trusted, "{file}: a self-signed test certificate is not trusted by this PC");
                assert_eq!(c.time.as_deref(), Some("D:20261216120000+01'00'"));
                // The CMS: SHA-256, the signing-certificate-v2 attribute, detached
                let has = |w: &[u8]| found[0].cms.windows(w.len()).any(|x| x == w);
                assert!(has(&[0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x02, 0x01]), "{file}: SHA-256");
                assert!(has(&[0x06, 0x0B, 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x09, 0x10, 0x02, 0x2F]), "{file}: signing-certificate-v2");
                assert!(!has(b"PAGE 1"), "{file}: detached, the document is not in it");
            }
        }
    }

    #[test]
    fn a_changed_byte_breaks_the_signature() {
        let mut signer = WinSigner::new(Source::Pfx(pfx("signer-rsa.pfx"), PASSWORD.into())).unwrap();
        let mut out = sign_pdf(&sample_pdf(1, false, false), None, &opts(false), &mut signer).unwrap();
        let at = out.windows(6).position(|w| w == b"PAGE 1").unwrap();
        out[at + 5] = b'7';
        let c = check(&find_signatures(&out, None).unwrap()[0], &out);
        assert!(!c.intact, "{c:?}");
    }

    #[test]
    fn a_later_revision_is_told_apart_from_a_broken_signature() {
        let mut signer = WinSigner::new(Source::Pfx(pfx("signer-rsa.pfx"), PASSWORD.into())).unwrap();
        let once = sign_pdf(&sample_pdf(1, false, false), None, &opts(true), &mut signer).unwrap();
        let mut signer = WinSigner::new(Source::Pfx(pfx("signer-ecdsa.pfx"), PASSWORD.into())).unwrap();
        let twice = sign_pdf(&once, None, &opts(false), &mut signer).unwrap();
        let checks: Vec<SignatureCheck> = find_signatures(&twice, None).unwrap().iter().map(|f| check(f, &twice)).collect();
        assert_eq!(checks.len(), 2);
        assert!(checks[0].intact && !checks[0].covers_whole_file, "{:?}", checks[0]);
        assert!(checks[1].intact && checks[1].covers_whole_file, "{:?}", checks[1]);
    }

    #[test]
    fn a_protected_file_is_signed_and_checked_with_its_password() {
        let base = std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/encrypted/user-aes-256.pdf")).unwrap();
        let mut signer = WinSigner::new(Source::Pfx(pfx("signer-rsa.pfx"), PASSWORD.into())).unwrap();
        let out = sign_pdf(&base, Some("rider-aes256 é"), &opts(true), &mut signer).unwrap();
        let c = check(&find_signatures(&out, Some("rider-aes256 é")).unwrap()[0], &out);
        assert!(c.intact && c.covers_whole_file, "{c:?}");
    }

    /// Writes signed samples into $CERTSIGN_OUT (e2e/certsign-verify.sh checks
    /// them with OpenSSL, independently of Windows; open them in Acrobat
    /// Reader to see its verdict): plain, xref stream, visible on a turned
    /// page, invisible, ECDSA, signed twice, and password-protected.
    #[test]
    #[ignore]
    fn write_signed_samples() {
        let dir = std::path::PathBuf::from(std::env::var("CERTSIGN_OUT").expect("CERTSIGN_OUT"));
        std::fs::create_dir_all(&dir).unwrap();
        let sign = |base: &[u8], password: Option<&str>, file: &str, visible: Option<crate::pdf::models::SignatureAnnotation>| {
            let mut signer = WinSigner::new(Source::Pfx(pfx(file), PASSWORD.into())).unwrap();
            let o = SignOptions { visible, signer_name: signer.signer_name(), signing_time: "D:20261216120000+01'00'".into() };
            sign_pdf(base, password, &o, &mut signer).unwrap()
        };
        let plain = sample_pdf(2, false, false);
        std::fs::write(dir.join("signed-visible.pdf"), sign(&plain, None, "signer-rsa.pfx", Some(sig_box(1, 0)))).unwrap();
        std::fs::write(dir.join("signed-turned-page.pdf"), sign(&plain, None, "signer-rsa.pfx", Some(sig_box(2, 90)))).unwrap();
        std::fs::write(dir.join("signed-invisible.pdf"), sign(&plain, None, "signer-rsa.pfx", None)).unwrap();
        std::fs::write(dir.join("signed-ecdsa.pdf"), sign(&plain, None, "signer-ecdsa.pfx", Some(sig_box(1, 0)))).unwrap();
        std::fs::write(dir.join("signed-xref-stream-form.pdf"), sign(&sample_pdf(1, true, true), None, "signer-rsa.pfx", Some(sig_box(1, 0)))).unwrap();
        let once = sign(&plain, None, "signer-rsa.pfx", Some(sig_box(1, 0)));
        std::fs::write(dir.join("signed-twice.pdf"), sign(&once, None, "signer-ecdsa.pfx", None)).unwrap();
        let protected = std::fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/encrypted/user-aes-256.pdf")).unwrap();
        std::fs::write(dir.join("signed-protected-aes256.pdf"), sign(&protected, Some("rider-aes256 é"), "signer-rsa.pfx", Some(sig_box(1, 0)))).unwrap();
    }
}
