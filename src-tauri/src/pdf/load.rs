//! Reading the user's PDFs with lopdf.
//!
//! lopdf only looks for `%%EOF` in the last 512 bytes of a file. Some files
//! carry junk after it: a web server that failed after sending the PDF can
//! append its HTML error page to the download (seen on a CERFA form from
//! service-public.fr). pdf.js, which renders the pages, opens such files, so
//! we drop what follows the last `%%EOF` before handing the bytes to lopdf.
//! The file on disk is never changed.

use std::path::Path;

use lopdf::{Document, IncrementalDocument};

const EOF_MARKER: &[u8] = b"%%EOF";

/// Cuts `bytes` right after the last `%%EOF` when what follows is junk.
///
/// The tail is left alone when it is only whitespace (nothing to fix) or when
/// it holds a `startxref`: then it is a later revision missing its `%%EOF`,
/// and cutting it would silently show an older version of the document.
pub fn strip_trailing_junk(bytes: &mut Vec<u8>) {
    let Some(eof) = bytes.windows(EOF_MARKER.len()).rposition(|w| w == EOF_MARKER) else {
        return;
    };
    let end = eof + EOF_MARKER.len();
    let tail = &bytes[end..];
    if tail.iter().all(u8::is_ascii_whitespace) {
        return;
    }
    if tail.windows(b"startxref".len()).any(|w| w == b"startxref") {
        return;
    }
    bytes.truncate(end);
    bytes.push(b'\n');
}

/// The file's bytes, without junk after the last `%%EOF`.
pub fn read_pdf_bytes(path: impl AsRef<Path>) -> std::io::Result<Vec<u8>> {
    let mut bytes = std::fs::read(path)?;
    strip_trailing_junk(&mut bytes);
    Ok(bytes)
}

/// `Document::load`, tolerant of junk after the last `%%EOF`.
pub fn load_document(path: impl AsRef<Path>) -> lopdf::Result<Document> {
    Document::load_mem(&read_pdf_bytes(path)?)
}

/// `IncrementalDocument::load`, tolerant of junk after the last `%%EOF`.
/// The junk is not part of the previous revision, so a save drops it.
pub fn load_incremental(path: impl AsRef<Path>) -> lopdf::Result<IncrementalDocument> {
    let bytes = read_pdf_bytes(path)?;
    let doc = Document::load_mem(&bytes)?;
    Ok(IncrementalDocument::create_from(bytes, doc))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stripped(input: &[u8]) -> Vec<u8> {
        let mut bytes = input.to_vec();
        strip_trailing_junk(&mut bytes);
        bytes
    }

    #[test]
    fn junk_after_the_last_eof_is_dropped() {
        assert_eq!(stripped(b"%PDF-1.7\n...\n%%EOF\n<!DOCTYPE html><html></html>"), b"%PDF-1.7\n...\n%%EOF\n");
    }

    #[test]
    fn a_well_formed_file_is_left_alone() {
        for ok in [&b"%PDF-1.7\n...\n%%EOF"[..], b"%PDF-1.7\n...\n%%EOF\r\n", b"%PDF-1.7\n...\n%%EOF\n\n  \n"] {
            assert_eq!(stripped(ok), ok);
        }
    }

    #[test]
    fn a_later_revision_missing_its_eof_is_not_cut_off() {
        let updated = b"%PDF-1.7\n...\n%%EOF\n9 0 obj\n<<>>\nendobj\nxref\n0 1\ntrailer\n<<>>\nstartxref\n15\n";
        assert_eq!(stripped(updated), updated);
    }

    #[test]
    fn a_file_without_eof_is_left_alone() {
        assert_eq!(stripped(b"<!DOCTYPE html><html></html>"), b"<!DOCTYPE html><html></html>");
    }
}
