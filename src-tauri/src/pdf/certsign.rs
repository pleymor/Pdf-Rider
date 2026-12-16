//! Certificate signatures (PAdES B-B): the PDF side.
//!
//! A signature is added as an *incremental update*: the file's bytes are kept
//! as they are and a new revision is appended to them, holding a signature
//! field (its widget visible in a box on a page, or invisible), the signature
//! dictionary (`/SubFilter /ETSI.CAdES.detached`) and the updated page and
//! form. The signature covers every byte of the file but its own `/Contents`
//! (`/ByteRange`): it is computed by a [`CmsSigner`] (Windows, in
//! `certsign_win.rs`: the private key never leaves the certificate store or
//! the in-memory PFX), then written in the room left for it.
//!
//! A password-protected file stays protected: the new objects are encrypted
//! with its own key, the signature's `/Contents` excepted (ISO 32000 7.6.2).
//!
//! [`find_signatures`] reads the signatures back, with what each one covers,
//! for the Windows side to check them.

use std::collections::BTreeSet;
use std::io::Write;

use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream, StringFormat};
use sha2::{Digest, Sha256};

use super::models::SignatureAnnotation;

/// What computes the CMS signature (detached, over the bytes given).
pub trait CmsSigner {
    /// The most bytes the signature can take: the room left for it in the file.
    fn max_len(&self) -> usize;
    /// The DER-encoded CMS SignedData over `data` (detached).
    fn sign(&mut self, data: &[u8]) -> Result<Vec<u8>, String>;
}

/// How to sign.
#[derive(Debug, Clone)]
pub struct SignOptions {
    /// The box the signature shows in, its appearance an image (the frontend
    /// draws it: the signer's name, the date, the drawn signature), in the
    /// same terms as a placed signature. None: an invisible signature.
    pub visible: Option<SignatureAnnotation>,
    /// The signer's name (the certificate's), for `/Name`.
    pub signer_name: String,
    /// The signing time, as a PDF date (`D:YYYYMMDDHHmmSS+HH'mm'`).
    pub signing_time: String,
}

/// A signature found in a file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FoundSignature {
    /// The field's name.
    pub field: String,
    /// `/SubFilter` (`ETSI.CAdES.detached`, `adbe.pkcs7.detached`…).
    pub sub_filter: String,
    /// `/Name`, when given.
    pub name: Option<String>,
    /// `/M`, when given (a PDF date).
    pub time: Option<String>,
    /// The DER-encoded CMS (the `/Contents` without its padding); empty when
    /// the byte range does not hold one.
    pub cms: Vec<u8>,
    /// The two parts of the file the signature covers (all of it before
    /// `/Contents`, then after it up to where it ends): see [`Self::signed_parts`].
    pub covered: [std::ops::Range<usize>; 2],
    /// The byte range is well formed: from the file's start, around `/Contents` only.
    pub well_formed: bool,
    /// The signature covers the whole file: nothing was added after it.
    pub covers_whole_file: bool,
}

impl FoundSignature {
    /// The bytes of `file` (the one it was found in) the signature covers.
    pub fn signed_parts<'a>(&self, file: &'a [u8]) -> [&'a [u8]; 2] {
        [&file[self.covered[0].clone()], &file[self.covered[1].clone()]]
    }
    /// The same, in one piece.
    pub fn signed_data(&self, file: &[u8]) -> Vec<u8> {
        self.signed_parts(file).concat()
    }
}

/// Room for the signature beyond its certificates: the signature value (up to
/// RSA 4096), the signed attributes and the CMS structure.
pub const CMS_OVERHEAD: usize = 6 * 1024;

/// The signing-certificate-v2 attribute value (RFC 5035), for `cert_der`:
/// `SigningCertificateV2 ::= SEQUENCE { certs SEQUENCE OF ESSCertIDv2 }`,
/// `ESSCertIDv2 ::= SEQUENCE { certHash OCTET STRING }` (SHA-256, the default).
pub fn signing_certificate_v2(cert_der: &[u8]) -> Vec<u8> {
    let mut v = vec![0x30, 0x26, 0x30, 0x24, 0x30, 0x22, 0x04, 0x20];
    v.extend_from_slice(&Sha256::digest(cert_der));
    v
}

/// OID of the signing-certificate-v2 attribute (id-aa-signingCertificateV2).
pub const OID_SIGNING_CERTIFICATE_V2: &str = "1.2.840.113549.1.9.16.2.47";

/// The placeholder written for each offset of `/ByteRange`, overwritten once
/// the update is laid out (padded with spaces to the same width).
const RANGE_PLACEHOLDER: i64 = 9_999_999_999;

/// `base` (a whole PDF file) signed: `base` followed by an incremental update
/// holding the signature. `password` opens `base` when it is protected
/// (Some("") for a file with an owner password only).
pub fn sign_pdf(base: &[u8], password: Option<&str>, opts: &SignOptions, signer: &mut dyn CmsSigner) -> Result<Vec<u8>, String> {
    if !is_pdf_date(&opts.signing_time) {
        return Err("BAD_SIGNING_TIME".into());
    }
    if base.len() > u32::MAX as usize {
        return Err("FILE_TOO_LARGE".into());
    }
    let base = without_trailing_junk(base).into_owned();
    let mut doc = open(&base, password)?;
    let state = doc.encryption_state.clone();
    let (prev, prev_is_stream) = last_xref(&base)?;
    let encrypt = if state.is_some() { Some(encrypt_ref(&base, prev).ok_or("NO_ENCRYPT_DICTIONARY")?) } else { None };
    let first_new = doc.max_id + 1;
    let mut changed: BTreeSet<ObjectId> = BTreeSet::new();

    // The signature dictionary: /Contents last, so that a reader decrypting
    // the strings of a protected file (lopdf) gets through the others first.
    let room = signer.max_len();
    let mut sig = dictionary! {
        "Type" => "Sig",
        "Filter" => "Adobe.PPKLite",
        "SubFilter" => "ETSI.CAdES.detached",
        "ByteRange" => vec![Object::Integer(0), Object::Integer(RANGE_PLACEHOLDER), Object::Integer(RANGE_PLACEHOLDER), Object::Integer(RANGE_PLACEHOLDER)],
        "M" => Object::String(opts.signing_time.as_bytes().to_vec(), StringFormat::Literal),
    };
    if !opts.signer_name.is_empty() {
        sig.set("Name", lopdf::text_string(&opts.signer_name));
    }
    let sig_id = doc.add_object(Object::Dictionary(sig));

    // The widget (merged with its field)
    let pages = doc.get_pages();
    let page_no = opts.visible.as_ref().map_or(1, |v| v.page);
    let page_id = *pages.get(&page_no).ok_or("NO_SUCH_PAGE")?;
    let field_name = free_field_name(&doc);
    let (rect, ap) = match &opts.visible {
        Some(b) => {
            let rect = [b.x, b.y, b.x + b.width, b.y + b.height];
            let mut ops = Vec::new();
            let (name, img, _) = super::writer::write_image(&mut ops, b, &mut doc)?;
            let form = Stream::new(
                dictionary! {
                    "Type" => "XObject", "Subtype" => "Form", "BBox" => rect.iter().map(|&v| real(v)).collect::<Vec<_>>(),
                    "Resources" => dictionary! { "XObject" => dictionary! { name => img } },
                },
                ops,
            );
            (rect, doc.add_object(form))
        }
        None => {
            let form = Stream::new(dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), 0.into(), 0.into()] }, Vec::new());
            ([0.0; 4], doc.add_object(form))
        }
    };
    let widget = doc.add_object(dictionary! {
        "Type" => "Annot", "Subtype" => "Widget", "FT" => "Sig",
        "T" => lopdf::text_string(&field_name),
        "V" => sig_id,
        "Rect" => rect.iter().map(|&v| real(v)).collect::<Vec<_>>(),
        "F" => 132,
        "P" => page_id,
        "AP" => dictionary! { "N" => ap },
    });

    // The page's /Annots, the catalog's /AcroForm /Fields
    push_to_array(&mut doc, page_id, b"Annots", widget, &mut changed)?;
    let catalog_id = super::writer::catalog_id(&doc)?;
    let form_id = match doc.get_dictionary(catalog_id).map_err(|e| e.to_string())?.get(b"AcroForm") {
        Ok(Object::Reference(id)) => *id,
        Ok(Object::Dictionary(d)) => {
            let d = d.clone();
            let id = doc.add_object(d);
            doc.get_dictionary_mut(catalog_id).map_err(|e| e.to_string())?.set("AcroForm", id);
            changed.insert(catalog_id);
            id
        }
        _ => {
            let id = doc.add_object(dictionary! { "Fields" => Vec::<Object>::new() });
            doc.get_dictionary_mut(catalog_id).map_err(|e| e.to_string())?.set("AcroForm", id);
            changed.insert(catalog_id);
            id
        }
    };
    push_to_array(&mut doc, form_id, b"Fields", widget, &mut changed)?;
    doc.get_dictionary_mut(form_id).map_err(|e| e.to_string())?.set("SigFlags", 3);
    changed.insert(form_id);

    // What the update holds: the new objects and the changed ones
    let mut ids: BTreeSet<ObjectId> = doc.objects.keys().filter(|id| id.0 >= first_new).copied().collect();
    ids.extend(changed);

    // Lay the update out
    let mut out = base;
    if !out.ends_with(b"\n") && !out.ends_with(b"\r") {
        out.push(b'\n');
    }
    let mut offsets: Vec<(ObjectId, usize)> = Vec::new();
    let mut contents_at = None;
    for id in &ids {
        let mut obj = doc.get_object(*id).map_err(|e| e.to_string())?.clone();
        if let Some(state) = &state {
            lopdf::encryption::encrypt_object(state, *id, &mut obj).map_err(|e| e.to_string())?;
        }
        offsets.push((*id, out.len()));
        writeln!(out, "{} {} obj", id.0, id.1).map_err(|e| e.to_string())?;
        write_object(&mut out, &obj);
        if *id == sig_id {
            // /Contents, never encrypted, last
            out.truncate(out.len() - 2); // ">>"
            out.extend_from_slice(b" /Contents ");
            contents_at = Some(out.len());
            out.push(b'<');
            out.extend(std::iter::repeat_n(b'0', room * 2));
            out.extend_from_slice(b">>>");
        }
        out.extend_from_slice(b"\nendobj\n");
    }
    let contents_at = contents_at.ok_or("no signature written")?;

    // The cross-reference section and trailer
    let size = doc.trailer.get(b"Size").and_then(Object::as_i64).unwrap_or(0).max(doc.max_id as i64 + 1);
    let mut trailer = Dictionary::new();
    for key in [b"Root".as_slice(), b"Info", b"ID"] {
        if let Ok(v) = doc.trailer.get(key) {
            trailer.set(key, v.clone());
        }
    }
    if let Some(e) = encrypt {
        trailer.set("Encrypt", e);
    }
    trailer.set("Prev", prev as i64);
    let xref_at = out.len();
    if prev_is_stream {
        let xref_id = size as u32;
        offsets.push(((xref_id, 0), xref_at));
        trailer.set("Size", size + 1);
        trailer.set("Type", "XRef");
        let (index, rows) = xref_rows(&offsets);
        let mut data = Vec::new();
        for (_, off, gen) in rows {
            data.push(1u8);
            data.extend_from_slice(&(off as u32).to_be_bytes());
            data.extend_from_slice(&gen.to_be_bytes());
        }
        trailer.set("W", vec![1.into(), 4.into(), 2.into()]);
        trailer.set("Index", index.into_iter().map(Object::Integer).collect::<Vec<_>>());
        let stream = Stream::new(trailer, data);
        writeln!(out, "{xref_id} 0 obj").map_err(|e| e.to_string())?;
        write_object(&mut out, &Object::Stream(stream));
        out.extend_from_slice(b"\nendobj\n");
    } else {
        trailer.set("Size", size);
        out.extend_from_slice(b"xref\n");
        let (index, rows) = xref_rows(&offsets);
        let mut row = rows.into_iter();
        for pair in index.chunks(2) {
            writeln!(out, "{} {}", pair[0], pair[1]).map_err(|e| e.to_string())?;
            for (_, off, gen) in row.by_ref().take(pair[1] as usize) {
                write!(out, "{off:010} {gen:05} n\r\n").map_err(|e| e.to_string())?;
            }
        }
        out.extend_from_slice(b"trailer\n");
        write_object(&mut out, &Object::Dictionary(trailer));
        out.push(b'\n');
    }
    write!(out, "startxref\n{xref_at}\n%%EOF\n").map_err(|e| e.to_string())?;

    // The byte range, then the signature over it
    let a = contents_at;
    let b = a + room * 2 + 2;
    let c = out.len() - b;
    let ph = format!("[0 {RANGE_PLACEHOLDER} {RANGE_PLACEHOLDER} {RANGE_PLACEHOLDER}]");
    let at = find(&out[offsets.iter().find(|(id, _)| *id == sig_id).map(|(_, o)| *o).unwrap_or(0)..], ph.as_bytes())
        .map(|i| i + offsets.iter().find(|(id, _)| *id == sig_id).map(|(_, o)| *o).unwrap_or(0))
        .ok_or("no byte range written")?;
    let range = format!("[0 {a} {b} {c}]");
    let range = format!("{range:<width$}", width = ph.len());
    out[at..at + ph.len()].copy_from_slice(range.as_bytes());
    let mut data = out[..a].to_vec();
    data.extend_from_slice(&out[b..]);
    let cms = signer.sign(&data)?;
    if cms.len() > room {
        return Err("SIGNATURE_TOO_LARGE".into());
    }
    for (i, byte) in cms.iter().enumerate() {
        let hex = format!("{byte:02X}");
        out[a + 1 + 2 * i..a + 3 + 2 * i].copy_from_slice(hex.as_bytes());
    }
    Ok(out)
}

/// The signatures of `bytes` (a whole PDF file), in the order of their fields.
pub fn find_signatures(bytes: &[u8], password: Option<&str>) -> Result<Vec<FoundSignature>, String> {
    // Ranges are read on the file as it is; lopdf gets it without trailing junk.
    let doc = open(&without_trailing_junk(bytes), password)?;
    let Ok(catalog) = doc.catalog() else { return Ok(Vec::new()) };
    let form = match catalog.get(b"AcroForm") {
        Ok(Object::Reference(id)) => doc.get_dictionary(*id).ok(),
        Ok(Object::Dictionary(d)) => Some(d),
        _ => None,
    };
    let Some(fields) = form.and_then(|f| f.get(b"Fields").ok()).and_then(|f| deref(&doc, f).as_array().ok()) else {
        return Ok(Vec::new());
    };
    let mut found = Vec::new();
    let mut stack: Vec<(Object, String, bool)> = fields.iter().rev().map(|f| (f.clone(), String::new(), false)).collect();
    let mut seen = BTreeSet::new();
    while let Some((f, parent, parent_sig)) = stack.pop() {
        if let Object::Reference(id) = f {
            if !seen.insert(id) {
                continue;
            }
        }
        let Ok(d) = deref(&doc, &f).as_dict() else { continue };
        let own = d.get(b"T").ok().and_then(|t| t.as_str().ok()).and_then(super::writer::pdf_text_to_string);
        let name = match (&own, parent.is_empty()) {
            (Some(t), true) => t.clone(),
            (Some(t), false) => format!("{parent}.{t}"),
            (None, _) => parent.clone(),
        };
        let is_sig = d.get(b"FT").and_then(Object::as_name).map(|n| n == b"Sig").unwrap_or(parent_sig);
        if let Ok(kids) = d.get(b"Kids").map(|k| deref(&doc, k)).and_then(Object::as_array) {
            for k in kids.iter().rev() {
                stack.push((k.clone(), name.clone(), is_sig));
            }
        }
        if !is_sig {
            continue;
        }
        let Ok(v) = d.get(b"V").map(|v| deref(&doc, v)).and_then(Object::as_dict) else { continue };
        found.push(read_signature(bytes, name, v));
    }
    Ok(found)
}

/// What a signature dictionary `v` of `bytes` says and covers.
fn read_signature(bytes: &[u8], field: String, v: &Dictionary) -> FoundSignature {
    let text = |k: &[u8]| v.get(k).ok().and_then(|o| o.as_str().ok()).and_then(super::writer::pdf_text_to_string);
    let sub_filter = v.get(b"SubFilter").and_then(Object::as_name).map(|n| String::from_utf8_lossy(n).into_owned()).unwrap_or_default();
    let range: Vec<i64> = v.get(b"ByteRange").and_then(Object::as_array).map(|a| a.iter().filter_map(|o| o.as_i64().ok()).collect()).unwrap_or_default();
    let mut f = FoundSignature { field, sub_filter, name: text(b"Name"), time: text(b"M"), cms: Vec::new(), covered: [0..0, 0..0], well_formed: false, covers_whole_file: false };
    // From the start, around `/Contents` (`<…>`, at least `<>`), inside the file
    let Some((a, b, end)) = (|| {
        let [s0, l0, s1, l1] = range.as_slice() else { return None };
        let [s0, a, b, l1] = [*s0, *l0, *s1, *l1].map(|n| usize::try_from(n).ok());
        let (a, b, l1) = (a?, b?, l1?);
        let end = b.checked_add(l1)?;
        (s0? == 0 && a >= 2 && b >= a.checked_add(2)? && end <= bytes.len()).then_some((a, b, end))
    })() else {
        return f;
    };
    if bytes[a] != b'<' || bytes[b - 1] != b'>' {
        return f;
    }
    let hex: Vec<u8> = bytes[a + 1..b - 1].iter().copied().filter(|c| !c.is_ascii_whitespace()).collect();
    let Some(cms) = decode_hex(&hex) else { return f };
    f.cms = der_trim(&cms).to_vec();
    f.covered = [0..a, b..end];
    f.well_formed = true;
    f.covers_whole_file = bytes[end..].iter().all(u8::is_ascii_whitespace);
    f
}

/// `bytes` without what follows its last `%%EOF` when that is junk (see
/// [`super::load::strip_trailing_junk`]), but keeping the end of line after
/// `%%EOF`: a signature made by another tool may cover it.
fn without_trailing_junk(bytes: &[u8]) -> std::borrow::Cow<'_, [u8]> {
    let mut copy = bytes.to_vec();
    super::load::strip_trailing_junk(&mut copy);
    if copy.len() == bytes.len() && copy == bytes {
        return std::borrow::Cow::Borrowed(bytes);
    }
    // Cut after %%EOF (at copy.len() - 1) and the end of line that follows it
    let eof_end = copy.len() - 1;
    let eol = bytes[eof_end..].iter().take(2).take_while(|c| **c == b'\r' || **c == b'\n').count();
    let mut kept = bytes[..eof_end + eol].to_vec();
    if eol == 0 {
        kept.push(b'\n');
    }
    std::borrow::Cow::Owned(kept)
}

/// `bytes` opened with `password` (None: the file opens without one), or
/// WRONG_PASSWORD; a protected file is decrypted with its key kept.
fn open(bytes: &[u8], password: Option<&str>) -> Result<Document, String> {
    let doc = Document::load_mem(bytes).map_err(|e| e.to_string())?;
    let encrypted = doc.encryption_state.is_some() || doc.trailer.get(b"Encrypt").is_ok();
    if !encrypted {
        return Ok(doc);
    }
    // Opens without a password (an owner password only)
    if doc.encryption_state.is_some() && password.unwrap_or("").is_empty() {
        return Ok(doc);
    }
    let password = password.ok_or(super::protect::WRONG_PASSWORD)?;
    super::protect::open_bytes_with(bytes, password)
}

/// `o`, its reference resolved.
fn deref<'a>(doc: &'a Document, o: &'a Object) -> &'a Object {
    match o {
        Object::Reference(id) => doc.get_object(*id).unwrap_or(o),
        _ => o,
    }
}

/// Adds `item` to the array `key` of the dictionary `owner` (an array of its
/// own or an indirect one), marking what changes.
fn push_to_array(doc: &mut Document, owner: ObjectId, key: &[u8], item: ObjectId, changed: &mut BTreeSet<ObjectId>) -> Result<(), String> {
    let current = doc.get_dictionary(owner).map_err(|e| e.to_string())?.get(key).ok().cloned();
    match current {
        Some(Object::Reference(id)) if doc.get_object(id).map(|o| o.as_array().is_ok()).unwrap_or(false) => {
            doc.get_object_mut(id).map_err(|e| e.to_string())?.as_array_mut().map_err(|e| e.to_string())?.push(Object::Reference(item));
            changed.insert(id);
        }
        Some(Object::Array(mut a)) => {
            a.push(Object::Reference(item));
            doc.get_dictionary_mut(owner).map_err(|e| e.to_string())?.set(key, a);
            changed.insert(owner);
        }
        _ => {
            doc.get_dictionary_mut(owner).map_err(|e| e.to_string())?.set(key, vec![Object::Reference(item)]);
            changed.insert(owner);
        }
    }
    Ok(())
}

/// A field name no field of `doc` has: Signature1, Signature2…
fn free_field_name(doc: &Document) -> String {
    let names: BTreeSet<Vec<u8>> = doc
        .objects
        .values()
        .filter_map(|o| o.as_dict().ok())
        .filter_map(|d| d.get(b"T").ok().and_then(|t| t.as_str().ok()).and_then(super::writer::pdf_text_to_string))
        .map(String::into_bytes)
        .collect();
    (1..).map(|n| format!("Signature{n}")).find(|n| !names.contains(n.as_bytes())).unwrap_or_default()
}

/// The offset of the last `startxref`'s section, and whether it is a
/// cross-reference stream.
fn last_xref(bytes: &[u8]) -> Result<(usize, bool), String> {
    let at = bytes.windows(9).rposition(|w| w == b"startxref").ok_or("NO_STARTXREF")?;
    let digits: String = bytes[at + 9..].iter().skip_while(|c| c.is_ascii_whitespace()).take_while(|c| c.is_ascii_digit()).map(|&c| c as char).collect();
    let off: usize = digits.parse().map_err(|_| "NO_STARTXREF")?;
    let rest = bytes.get(off..).ok_or("NO_STARTXREF")?;
    let rest: Vec<u8> = rest.iter().skip_while(|c| c.is_ascii_whitespace()).take(4).copied().collect();
    Ok((off, rest != b"xref"))
}

/// The `/Encrypt` reference of the trailer (or cross-reference stream) at `xref`.
fn encrypt_ref(bytes: &[u8], xref: usize) -> Option<Object> {
    let tail = &bytes[xref..];
    let end = find(tail, b"startxref").unwrap_or(tail.len());
    let end = find(&tail[..end], b"stream").unwrap_or(end);
    let at = find(&tail[..end], b"/Encrypt")? + 8;
    let nums: Vec<u32> = String::from_utf8_lossy(&tail[at..end])
        .split(|c: char| c.is_ascii_whitespace())
        .filter(|s| !s.is_empty())
        .take(3)
        .collect::<Vec<_>>()
        .windows(3)
        .next()
        .filter(|w| w[2].starts_with('R'))
        .map(|w| vec![w[0].parse().ok(), w[1].parse().ok()])?
        .into_iter()
        .collect::<Option<Vec<u32>>>()?;
    Some(Object::Reference((nums[0], nums[1] as u16)))
}

/// The subsections (`/Index` pairs) and rows (id, offset, generation) of a
/// cross-reference section for `offsets`.
fn xref_rows(offsets: &[(ObjectId, usize)]) -> (Vec<i64>, Vec<(u32, usize, u16)>) {
    let mut rows: Vec<(u32, usize, u16)> = offsets.iter().map(|((id, gen), off)| (*id, *off, *gen)).collect();
    rows.sort();
    let mut index: Vec<i64> = Vec::new();
    for (i, (id, _, _)) in rows.iter().enumerate() {
        if i > 0 && rows[i - 1].0 + 1 == *id {
            *index.last_mut().unwrap() += 1;
        } else {
            index.push(*id as i64);
            index.push(1);
        }
    }
    (index, rows)
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

fn real(v: f64) -> Object {
    if v.fract() == 0.0 && v.abs() < 1e15 {
        Object::Integer(v as i64)
    } else {
        Object::Real(v as f32)
    }
}

/// A PDF date: `D:` and at least the year, then only digits, `+-Z'`.
fn is_pdf_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 6 && b.starts_with(b"D:") && b[2..6].iter().all(u8::is_ascii_digit) && b[2..].iter().all(|c| c.is_ascii_digit() || b"+-Z'".contains(c))
}

fn decode_hex(hex: &[u8]) -> Option<Vec<u8>> {
    let val = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
    let mut v = Vec::with_capacity(hex.len() / 2 + 1);
    for pair in hex.chunks(2) {
        let hi = val(pair[0])?;
        let lo = if pair.len() == 2 { val(pair[1])? } else { 0 };
        v.push(hi << 4 | lo);
    }
    Some(v)
}

/// `der` cut to its first DER element (the padding after a CMS dropped).
fn der_trim(der: &[u8]) -> &[u8] {
    if der.len() < 2 {
        return der;
    }
    let (len, head) = match der[1] {
        n if n < 0x80 => (n as usize, 2),
        0x80 => return der,
        n => {
            let k = (n & 0x7f) as usize;
            if k > 4 || der.len() < 2 + k {
                return der;
            }
            (der[2..2 + k].iter().fold(0usize, |acc, &b| acc << 8 | b as usize), 2 + k)
        }
    };
    &der[..(head + len).min(der.len())]
}

/// Writes `obj` in PDF syntax (strings in hexadecimal, a stream's /Length set).
fn write_object(out: &mut Vec<u8>, obj: &Object) {
    match obj {
        Object::Null => out.extend_from_slice(b"null"),
        Object::Boolean(b) => out.extend_from_slice(if *b { b"true" } else { b"false" }),
        Object::Integer(i) => out.extend_from_slice(i.to_string().as_bytes()),
        Object::Real(r) => {
            let s = format!("{r:.4}");
            let s = s.trim_end_matches('0').trim_end_matches('.');
            out.extend_from_slice(if s.is_empty() || s == "-" { "0" } else { s }.as_bytes());
        }
        Object::Name(n) => write_name(out, n),
        Object::String(s, _) => {
            out.push(b'<');
            for b in s {
                out.extend_from_slice(format!("{b:02X}").as_bytes());
            }
            out.push(b'>');
        }
        Object::Array(a) => {
            out.push(b'[');
            for (i, o) in a.iter().enumerate() {
                if i > 0 {
                    out.push(b' ');
                }
                write_object(out, o);
            }
            out.push(b']');
        }
        Object::Dictionary(d) => write_dict(out, d),
        Object::Stream(s) => {
            let mut d = s.dict.clone();
            d.set("Length", s.content.len() as i64);
            write_dict(out, &d);
            out.extend_from_slice(b"\nstream\n");
            out.extend_from_slice(&s.content);
            out.extend_from_slice(b"\nendstream");
        }
        Object::Reference((id, gen)) => out.extend_from_slice(format!("{id} {gen} R").as_bytes()),
    }
}

fn write_dict(out: &mut Vec<u8>, d: &Dictionary) {
    out.extend_from_slice(b"<<");
    for (k, v) in d.iter() {
        write_name(out, k);
        out.push(b' ');
        write_object(out, v);
    }
    out.extend_from_slice(b">>");
}

fn write_name(out: &mut Vec<u8>, n: &[u8]) {
    out.push(b'/');
    for &b in n {
        if (0x21..=0x7e).contains(&b) && !b"()<>[]{}/%#".contains(&b) {
            out.push(b);
        } else {
            out.extend_from_slice(format!("#{b:02X}").as_bytes());
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    /// A signer for the tests: "signs" with SHA-256 of the data, in a DER
    /// SEQUENCE (so that the padding can be cut as for a real CMS).
    pub(crate) struct FakeSigner {
        pub seen: Vec<u8>,
        pub room: usize,
    }
    impl FakeSigner {
        pub fn new() -> Self {
            FakeSigner { seen: Vec::new(), room: 4096 }
        }
        pub fn token(data: &[u8]) -> Vec<u8> {
            let mut v = vec![0x30, 0x22, 0x04, 0x20];
            v.extend_from_slice(&Sha256::digest(data));
            v
        }
    }
    impl CmsSigner for FakeSigner {
        fn max_len(&self) -> usize {
            self.room
        }
        fn sign(&mut self, data: &[u8]) -> Result<Vec<u8>, String> {
            self.seen = data.to_vec();
            Ok(Self::token(data))
        }
    }

    fn fixture(name: &str) -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/encrypted").join(format!("{name}.pdf"))
    }

    /// A small PDF: `pages` pages, the second turned with /Rotate 90; with
    /// `xref_stream`, object streams and a cross-reference stream; with
    /// `form`, a text field already in an /AcroForm and an indirect /Annots.
    pub(crate) fn sample_pdf(pages: usize, xref_stream: bool, form: bool) -> Vec<u8> {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
        let mut kids = Vec::new();
        let mut first_page = None;
        for i in 0..pages {
            let content = doc.add_object(Stream::new(dictionary! {}, format!("BT /F1 24 Tf 72 700 Td (PAGE {}) Tj ET", i + 1).into_bytes()));
            let mut page = dictionary! {
                "Type" => "Page", "Parent" => pages_id, "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
                "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } }, "Contents" => content,
            };
            if i == 1 {
                page.set("Rotate", 90);
            }
            let id = doc.add_object(page);
            first_page.get_or_insert(id);
            kids.push(Object::Reference(id));
        }
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => pages as i64 }));
        let mut catalog = dictionary! { "Type" => "Catalog", "Pages" => pages_id };
        if form {
            let page = first_page.unwrap();
            let field = doc.add_object(dictionary! {
                "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx", "T" => Object::string_literal("Name"),
                "Rect" => vec![72.into(), 600.into(), 272.into(), 620.into()], "P" => page,
            });
            let annots = doc.add_object(Object::Array(vec![Object::Reference(field)]));
            doc.get_object_mut(page).unwrap().as_dict_mut().unwrap().set("Annots", annots);
            let form = doc.add_object(dictionary! { "Fields" => vec![Object::Reference(field)] });
            catalog.set("AcroForm", form);
        }
        let catalog = doc.add_object(catalog);
        doc.trailer.set("Root", catalog);
        let mut out = Vec::new();
        doc.reference_table.cross_reference_type =
            if xref_stream { lopdf::xref::XrefType::CrossReferenceStream } else { lopdf::xref::XrefType::CrossReferenceTable };
        if xref_stream {
            doc.save_modern(&mut out).unwrap();
        } else {
            doc.save_to(&mut out).unwrap();
        }
        out
    }

    fn opts(visible: Option<SignatureAnnotation>) -> SignOptions {
        SignOptions { visible, signer_name: "Ada Lovelace".into(), signing_time: "D:20261216120000+01'00'".into() }
    }

    /// A visible box on `page`, 180×60 pt, its image a small red PNG.
    pub(crate) fn sig_box(page: u32, rotation: i64) -> SignatureAnnotation {
        use base64::Engine;
        let mut png = Vec::new();
        let img = image::RgbaImage::from_pixel(18, 6, image::Rgba([200, 0, 0, 255]));
        image::DynamicImage::ImageRgba8(img).write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        let (width, height) = if rotation % 180 == 90 { (60.0, 180.0) } else { (180.0, 60.0) };
        SignatureAnnotation {
            page,
            x: 300.0,
            y: 100.0,
            width,
            height,
            rotation,
            image_data: base64::engine::general_purpose::STANDARD.encode(&png),
            vector: None,
        }
    }

    fn int(o: &Object) -> i64 {
        o.as_i64().unwrap()
    }
    fn byte_range(doc: &Document, sig: &Dictionary) -> Vec<i64> {
        let _ = doc;
        sig.get(b"ByteRange").unwrap().as_array().unwrap().iter().map(int).collect()
    }
    /// The (only) signature field of `doc` and its /V.
    fn sig_field(doc: &Document) -> (Dictionary, Dictionary) {
        let catalog = doc.catalog().unwrap();
        let form = match catalog.get(b"AcroForm").unwrap() {
            Object::Reference(id) => doc.get_dictionary(*id).unwrap(),
            o => o.as_dict().unwrap(),
        };
        assert_eq!(int(form.get(b"SigFlags").unwrap()), 3);
        let fields = match form.get(b"Fields").unwrap() {
            Object::Reference(id) => doc.get_object(*id).unwrap().as_array().unwrap(),
            o => o.as_array().unwrap(),
        };
        let field = fields
            .iter()
            .map(|f| doc.get_dictionary(f.as_reference().unwrap()).unwrap())
            .find(|d| d.get(b"FT").and_then(Object::as_name).ok() == Some(b"Sig"))
            .expect("a signature field")
            .clone();
        let v = doc.get_dictionary(field.get(b"V").unwrap().as_reference().unwrap()).unwrap().clone();
        (field, v)
    }

    #[test]
    fn signing_appends_an_update_and_keeps_every_byte_of_the_file() {
        for xref_stream in [false, true] {
            let base = sample_pdf(1, xref_stream, false);
            let mut signer = FakeSigner::new();
            let out = sign_pdf(&base, None, &opts(Some(sig_box(1, 0))), &mut signer).unwrap();
            assert!(out.starts_with(&base), "incremental: the original bytes come first (xref stream: {xref_stream})");
            assert!(out.ends_with(b"%%EOF\n"));
            let update = &out[base.len()..];
            let has = |w: &[u8]| update.windows(w.len()).any(|x| x == w);
            assert_eq!(has(b"/Type /XRef") || has(b"/Type/XRef"), xref_stream, "the update's cross-reference is of the file's kind");
            assert!(has(b"/Prev "), "the update links back to the previous revision");
            let doc = Document::load_mem(&out).unwrap();
            assert_eq!(doc.extract_text(&[1]).unwrap().trim(), "PAGE 1");
        }
    }

    #[test]
    fn the_byte_range_covers_the_whole_file_but_the_signature() {
        let base = sample_pdf(1, false, false);
        let mut signer = FakeSigner::new();
        let out = sign_pdf(&base, None, &opts(Some(sig_box(1, 0))), &mut signer).unwrap();
        let doc = Document::load_mem(&out).unwrap();
        let (_, sig) = sig_field(&doc);
        let br = byte_range(&doc, &sig);
        assert_eq!(br.len(), 4);
        let (a, b, c) = (br[1] as usize, br[2] as usize, br[3] as usize);
        assert_eq!(br[0], 0);
        assert_eq!(b + c, out.len(), "up to the end of the file");
        assert_eq!(out[a], b'<');
        assert_eq!(out[b - 1], b'>');
        let mut covered = out[..a].to_vec();
        covered.extend_from_slice(&out[b..]);
        assert_eq!(signer.seen, covered, "the signer was given exactly the bytes the range covers");
        // The signature is written in its room, padded with zeros
        let hex = std::str::from_utf8(&out[a + 1..b - 1]).unwrap();
        assert!(hex.len() >= 2 * 4096);
        let token: String = FakeSigner::token(&covered).iter().map(|x| format!("{x:02X}")).collect();
        assert!(hex.to_uppercase().starts_with(&token));
        assert!(hex[token.len()..].bytes().all(|x| x == b'0'));
    }

    #[test]
    fn the_signature_dictionary_is_pades() {
        let base = sample_pdf(1, false, false);
        let out = sign_pdf(&base, None, &opts(None), &mut FakeSigner::new()).unwrap();
        let doc = Document::load_mem(&out).unwrap();
        let (field, sig) = sig_field(&doc);
        assert_eq!(sig.get(b"Type").unwrap().as_name().unwrap(), b"Sig");
        assert_eq!(sig.get(b"Filter").unwrap().as_name().unwrap(), b"Adobe.PPKLite");
        assert_eq!(sig.get(b"SubFilter").unwrap().as_name().unwrap(), b"ETSI.CAdES.detached");
        assert_eq!(sig.get(b"M").unwrap().as_str().unwrap(), b"D:20261216120000+01'00'");
        assert_eq!(super::super::writer::pdf_text_to_string(sig.get(b"Name").unwrap().as_str().unwrap()).unwrap(), "Ada Lovelace");
        assert_eq!(field.get(b"Subtype").unwrap().as_name().unwrap(), b"Widget");
        assert_eq!(int(field.get(b"F").unwrap()), 132, "printed and locked");
        let rect: Vec<f64> = field.get(b"Rect").unwrap().as_array().unwrap().iter().map(|o| o.as_float().unwrap() as f64).collect();
        assert_eq!(rect, vec![0.0; 4], "invisible: an empty box");
        // The widget is on page 1
        let page = doc.get_pages()[&1];
        let annots = doc.get_dictionary(page).unwrap().get(b"Annots").unwrap().as_array().unwrap().clone();
        assert_eq!(annots.len(), 1);
        assert_eq!(doc.get_dictionary(annots[0].as_reference().unwrap()).unwrap().get(b"FT").unwrap().as_name().unwrap(), b"Sig");
    }

    #[test]
    fn a_visible_signature_shows_its_image_in_its_box() {
        let base = sample_pdf(2, false, false);
        for (page, rotation) in [(1, 0), (2, 90)] {
            let b = sig_box(page, rotation);
            let out = sign_pdf(&base, None, &opts(Some(b.clone())), &mut FakeSigner::new()).unwrap();
            let doc = Document::load_mem(&out).unwrap();
            let (field, _) = sig_field(&doc);
            let rect: Vec<f64> = field.get(b"Rect").unwrap().as_array().unwrap().iter().map(|o| o.as_float().unwrap() as f64).collect();
            assert_eq!(rect, vec![b.x, b.y, b.x + b.width, b.y + b.height], "page {page}");
            assert_eq!(field.get(b"P").unwrap().as_reference().unwrap(), doc.get_pages()[&page]);
            let ap = field.get(b"AP").unwrap().as_dict().unwrap().get(b"N").unwrap().as_reference().unwrap();
            let ap = doc.get_object(ap).unwrap().as_stream().unwrap();
            let bbox: Vec<f64> = ap.dict.get(b"BBox").unwrap().as_array().unwrap().iter().map(|o| o.as_float().unwrap() as f64).collect();
            assert_eq!(bbox, rect);
            let content = String::from_utf8_lossy(&ap.content).into_owned();
            assert!(content.contains(" Do"), "{content}");
            let xobjects = ap.dict.get(b"Resources").unwrap().as_dict().unwrap().get(b"XObject").unwrap().as_dict().unwrap();
            let (_, img) = xobjects.iter().next().unwrap();
            let img = doc.get_object(img.as_reference().unwrap()).unwrap().as_stream().unwrap();
            assert_eq!(img.dict.get(b"Subtype").unwrap().as_name().unwrap(), b"Image");
            assert_eq!(int(img.dict.get(b"Width").unwrap()), 18);
            let page_annots = doc.get_dictionary(doc.get_pages()[&page]).unwrap().get(b"Annots").unwrap().as_array().unwrap().len();
            assert_eq!(page_annots, 1);
        }
    }

    #[test]
    fn an_existing_form_and_annotations_are_kept() {
        let base = sample_pdf(1, true, true);
        let out = sign_pdf(&base, None, &opts(Some(sig_box(1, 0))), &mut FakeSigner::new()).unwrap();
        let doc = Document::load_mem(&out).unwrap();
        sig_field(&doc);
        let catalog = doc.catalog().unwrap();
        let form = doc.get_dictionary(catalog.get(b"AcroForm").unwrap().as_reference().unwrap()).unwrap();
        let fields = form.get(b"Fields").unwrap().as_array().unwrap();
        assert_eq!(fields.len(), 2, "the text field and the signature");
        let annots = doc.get_dictionary(doc.get_pages()[&1]).unwrap().get(b"Annots").unwrap();
        let annots = doc.get_object(annots.as_reference().unwrap()).unwrap().as_array().unwrap();
        assert_eq!(annots.len(), 2);
    }

    #[test]
    fn signatures_are_found_with_what_they_cover() {
        let base = sample_pdf(1, false, false);
        let mut s1 = FakeSigner::new();
        let once = sign_pdf(&base, None, &opts(Some(sig_box(1, 0))), &mut s1).unwrap();
        let found = find_signatures(&once, None).unwrap();
        assert_eq!(found.len(), 1);
        let f = &found[0];
        assert_eq!(f.field, "Signature1");
        assert_eq!(f.sub_filter, "ETSI.CAdES.detached");
        assert_eq!(f.name.as_deref(), Some("Ada Lovelace"));
        assert_eq!(f.time.as_deref(), Some("D:20261216120000+01'00'"));
        assert_eq!(f.cms, FakeSigner::token(&s1.seen), "the CMS, its padding cut");
        assert_eq!(f.signed_data(&once), s1.seen);
        assert!(f.well_formed && f.covers_whole_file);

        // Signed again: two signatures, the first no longer covers the whole file
        let twice = sign_pdf(&once, None, &opts(None), &mut FakeSigner::new()).unwrap();
        let found = find_signatures(&twice, None).unwrap();
        assert_eq!(found.iter().map(|f| f.field.as_str()).collect::<Vec<_>>(), ["Signature1", "Signature2"]);
        assert!(!found[0].covers_whole_file && found[0].well_formed);
        assert_eq!(found[0].signed_data(&twice), s1.seen, "the first still covers the bytes it signed");
        assert!(found[1].covers_whole_file);

        // A file without signatures has none
        assert!(find_signatures(&base, None).unwrap().is_empty());
    }

    #[test]
    fn a_changed_byte_changes_what_the_signature_covers() {
        let base = sample_pdf(1, false, false);
        let mut s = FakeSigner::new();
        let mut out = sign_pdf(&base, None, &opts(None), &mut s).unwrap();
        let at = out.windows(6).position(|w| w == b"PAGE 1").unwrap();
        out[at + 5] = b'7';
        let found = find_signatures(&out, None).unwrap();
        assert_ne!(found[0].signed_data(&out), s.seen);
        assert_ne!(FakeSigner::token(&found[0].signed_data(&out)), found[0].cms, "the digest no longer matches");
    }

    /// `bytes` with its first `/ByteRange` rewritten to `range`, in place (same length).
    fn set_byte_range(bytes: &mut [u8], range: &str) {
        // The array and the spaces that pad it
        let at = bytes.windows(12).position(|w| w == b"/ByteRange [").unwrap() + 11;
        let mut end = at + bytes[at..].iter().position(|&c| c == b']').unwrap() + 1;
        while bytes[end] == b' ' {
            end += 1;
        }
        let text = format!("[{range}]");
        assert!(text.len() <= end - at, "room for {range}");
        let text = format!("{text:<width$}", width = end - at);
        bytes[at..end].copy_from_slice(text.as_bytes());
    }

    #[test]
    fn a_hostile_byte_range_is_not_well_formed() {
        let signed = sign_pdf(&sample_pdf(1, false, false), None, &opts(None), &mut FakeSigner::new()).unwrap();
        for range in ["0 2 9223372036854775807 1", "0 9223372036854775807 2 1", "0 -5 10 10", "0 99999999999 0 0"] {
            let mut bad = signed.clone();
            set_byte_range(&mut bad, range);
            let found = find_signatures(&bad, None).unwrap();
            assert!(!found[0].well_formed, "{range}");
        }
    }

    #[test]
    fn what_follows_the_last_eof_is_not_cut_from_what_a_signature_covers() {
        // Signed by another tool through "%%EOF\r\n", then junk appended (NULs)
        let mut file = sign_pdf(&sample_pdf(1, false, false), None, &opts(None), &mut FakeSigner::new()).unwrap();
        assert_eq!(file.pop(), Some(b'\n'));
        file.extend_from_slice(b"\r\n");
        let range: Vec<i64> = {
            let at = file.windows(12).position(|w| w == b"/ByteRange [").unwrap() + 12;
            let end = at + file[at..].iter().position(|&c| c == b']').unwrap();
            std::str::from_utf8(&file[at..end]).unwrap().split_whitespace().map(|n| n.parse().unwrap()).collect()
        };
        let covered = format!("0 {} {} {}", range[1], range[2], file.len() as i64 - range[2]);
        set_byte_range(&mut file, &covered);
        let expected = [&file[..range[1] as usize], &file[range[2] as usize..]].concat();
        file.extend_from_slice(b"\0\0junk");
        let found = find_signatures(&file, None).unwrap();
        assert!(found[0].well_formed, "the range still fits the file");
        assert_eq!(found[0].signed_data(&file), expected, "the covered bytes as they are in the file");

        // Signed again: the bytes through "%%EOF\r\n" are kept as they are
        let kept = file.len() - b"\0\0junk".len();
        let twice = sign_pdf(&file, None, &opts(None), &mut FakeSigner::new()).unwrap();
        assert_eq!(&twice[..kept], &file[..kept]);
        let found = find_signatures(&twice, None).unwrap();
        assert_eq!(found[0].signed_data(&twice), expected, "the first signature still covers the same bytes");
        assert!(found[1].covers_whole_file);
    }

    #[test]
    fn the_encrypt_reference_is_read_before_binary_strings() {
        let trailer = b"trailer\n<< /Size 9 /Root 1 0 R /Encrypt 7 0 R /ID [(\xff\xfe\x80) (\x01\x02)] >>\nstartxref\n0\n%%EOF\n";
        assert_eq!(encrypt_ref(trailer, 0), Some(Object::Reference((7, 0))));
    }

    #[test]
    fn a_signing_time_with_other_characters_is_refused() {
        for bad in ["D:200é", "D:é", "20261216", "D:2026x"] {
            assert!(!is_pdf_date(bad), "{bad}");
        }
        assert!(is_pdf_date("D:20261216120000+01'00'"));
    }

    #[test]
    fn a_protected_file_stays_protected_once_signed() {
        for (name, password) in [("user-rc4-128", "rider-rc4"), ("user-aes-128", "rider-aes128"), ("user-aes-256", "rider-aes256 é"), ("owner-only", "")] {
            let base = std::fs::read(fixture(name)).unwrap();
            let mut s = FakeSigner::new();
            let out = sign_pdf(&base, Some(password), &opts(Some(sig_box(1, 0))), &mut s).unwrap();
            assert!(out.starts_with(&base), "{name}");
            let dir = std::env::temp_dir().join(format!("pdf-rider-certsign-{name}-{}.pdf", std::process::id()));
            std::fs::write(&dir, &out).unwrap();
            let info = super::super::protect::lock_info(&dir).unwrap();
            let _ = std::fs::remove_file(&dir);
            assert!(info.encrypted, "{name}: still encrypted");
            assert_eq!(info.needs_password, !password.is_empty(), "{name}");
            if !password.is_empty() {
                assert!(!Document::load_mem(&out).map(|d| d.extract_text(&[1]).unwrap_or_default().contains("page 1")).unwrap_or(false), "{name}: no reading without the password");
            }
            let doc = Document::load_mem_with_password(&out, password).unwrap();
            assert!(doc.extract_text(&[1]).unwrap().contains("page 1"), "{name}");
            let (_, sig) = sig_field(&doc);
            assert_eq!(sig.get(b"M").unwrap().as_str().unwrap(), b"D:20261216120000+01'00'", "{name}: the strings are decrypted with the file's key");
            let found = find_signatures(&out, Some(password)).unwrap();
            assert_eq!(found.len(), 1, "{name}");
            assert_eq!(found[0].cms, FakeSigner::token(&s.seen), "{name}: /Contents is not encrypted");
            assert!(found[0].covers_whole_file, "{name}");
        }
    }

    #[test]
    fn a_wrong_password_signs_nothing() {
        let base = std::fs::read(fixture("user-aes-256")).unwrap();
        assert_eq!(sign_pdf(&base, Some("nope"), &opts(None), &mut FakeSigner::new()).unwrap_err(), super::super::protect::WRONG_PASSWORD);
        assert_eq!(sign_pdf(&base, None, &opts(None), &mut FakeSigner::new()).unwrap_err(), super::super::protect::WRONG_PASSWORD);
    }

    #[test]
    fn a_signature_larger_than_its_room_is_refused() {
        struct Big;
        impl CmsSigner for Big {
            fn max_len(&self) -> usize {
                16
            }
            fn sign(&mut self, _: &[u8]) -> Result<Vec<u8>, String> {
                Ok(vec![0x30; 64])
            }
        }
        assert_eq!(sign_pdf(&sample_pdf(1, false, false), None, &opts(None), &mut Big).unwrap_err(), "SIGNATURE_TOO_LARGE");
    }

    #[test]
    fn field_names_do_not_clash() {
        let base = sample_pdf(1, false, false);
        let mut bytes = base;
        for _ in 0..3 {
            bytes = sign_pdf(&bytes, None, &opts(None), &mut FakeSigner::new()).unwrap();
        }
        let names: Vec<String> = find_signatures(&bytes, None).unwrap().into_iter().map(|f| f.field).collect();
        assert_eq!(names, ["Signature1", "Signature2", "Signature3"]);
    }

    #[test]
    fn the_signing_certificate_attribute_holds_the_certificate_hash() {
        let cert = b"not really a certificate";
        let v = signing_certificate_v2(cert);
        let mut want = vec![0x30, 0x26, 0x30, 0x24, 0x30, 0x22, 0x04, 0x20];
        want.extend_from_slice(&Sha256::digest(cert));
        assert_eq!(v, want);
    }

    #[test]
    fn bad_signing_times_are_refused() {
        let mut o = opts(None);
        o.signing_time = "yesterday".into();
        assert_eq!(sign_pdf(&sample_pdf(1, false, false), None, &o, &mut FakeSigner::new()).unwrap_err(), "BAD_SIGNING_TIME");
    }
}
