use std::io::Write;
use std::path::Path;

use lopdf::Document;
use serde::Serialize;

use crate::pdf::compress::{self, CompressionLevel};
use crate::pdf::load::load_document;
use crate::pdf::protect::{with_lock, Lock};

/// Returned to the frontend after a successful compression.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompressResult {
    pub original_bytes: u64,
    pub compressed_bytes: u64,
}

/// Loads `input_path`, re-encodes compressible images at the chosen quality
/// level, saves the result to `output_path`, and returns both file sizes.
///
/// The source file is never modified, unless it is also the output (the user
/// chose to replace it in the Save As dialog). The output is written to a
/// temporary file next to it and renamed over it only once complete, so a
/// failed write never leaves it truncated.
pub fn compress_pdf_plain(
    input_path: String,
    output_path: String,
    level: String,
) -> Result<CompressResult, String> {
    let compression_level = CompressionLevel::from_str(&level)
        .ok_or_else(|| format!("Unknown compression level: {level}"))?;

    let original_bytes = std::fs::metadata(&input_path)
        .map_err(|e| e.to_string())?
        .len();

    let mut doc = load_document(&input_path).map_err(|e| e.to_string())?;

    compress::flatten_forms(&mut doc);
    compress::compress_images(&mut doc, compression_level);
    compress::compress_streams(&mut doc);
    compress::strip_metadata(&mut doc);
    compress::prune_dead_objects(&mut doc);

    let compressed_bytes = save_atomically(&mut doc, Path::new(&output_path))?;

    Ok(CompressResult {
        original_bytes,
        compressed_bytes,
    })
}

/// Writes `doc` to a temporary file in `out`'s folder, flushed to disk, then
/// renames it to `out`. On failure the temporary file is removed and `out`, if
/// it existed, is left as it was. Returns the size written.
fn save_atomically(doc: &mut Document, out: &Path) -> Result<u64, String> {
    let name = out.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = out.with_file_name(format!("~{name}.pdf-rider-compress-{}.tmp", std::process::id()));
    let mut write = || -> std::io::Result<u64> {
        let mut file = std::fs::File::create(&tmp)?;
        {
            let mut w = std::io::BufWriter::new(&mut file);
            doc.save_to(&mut w)?;
            w.flush()?;
        }
        file.sync_all()?;
        let len = file.metadata()?.len();
        drop(file);
        std::fs::rename(&tmp, out)?;
        Ok(len)
    };
    let result = write().map_err(|e| e.to_string());
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// `compress_pdf_plain`, with the protection of `lock` put back on what it writes
/// (a document opened with its password: see pdf/protect.rs).
#[tauri::command]
pub fn compress_pdf(input_path: String, output_path: String, level: String, lock: Option<Lock>) -> Result<CompressResult, String> {
    let locked = lock.is_some();
    let out = output_path.clone();
    let mut r = with_lock(Path::new(&output_path), lock.as_ref(), |dest| compress_pdf_plain(input_path, dest.to_string_lossy().into_owned(), level))?;
    // The size of the file written, protection included
    if locked {
        r.compressed_bytes = std::fs::metadata(&out).map_err(|e| e.to_string())?.len();
    }
    Ok(r)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Object, Stream};

    /// A synthetic one-page PDF with a large uncompressed content stream.
    fn bloated_pdf() -> Document {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let mut ops = Vec::new();
        for i in 0..2000 {
            ops.extend_from_slice(format!("BT /F1 8 Tf 20 {} Td (synthetic line {i}) Tj ET\n", i % 700).as_bytes());
        }
        let content = doc.add_object(Stream::new(dictionary! {}, ops));
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Contents" => content,
        });
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! {
            "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1,
        }));
        let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", cat);
        doc
    }

    fn fresh_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("pdf-rider-compress-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn files_in(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir).unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    fn compress(input: &Path, output: &Path) -> Result<CompressResult, String> {
        compress_pdf_plain(input.to_string_lossy().into(), output.to_string_lossy().into(), "ebook".into())
    }

    #[test]
    fn writes_a_smaller_copy_and_leaves_the_original_and_no_temp_file() {
        let dir = fresh_dir("copy");
        let input = dir.join("doc.pdf");
        bloated_pdf().save(&input).unwrap();
        let original = std::fs::read(&input).unwrap();

        let r = compress(&input, &dir.join("doc small.pdf")).unwrap();

        assert!(r.compressed_bytes < r.original_bytes);
        assert_eq!(std::fs::read(&input).unwrap(), original, "original untouched");
        assert_eq!(Document::load(dir.join("doc small.pdf")).unwrap().get_pages().len(), 1);
        assert_eq!(files_in(&dir), vec!["doc small.pdf", "doc.pdf"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The Save As dialog now opens in the original's folder with its name:
    /// confirming "Replace" makes the output the input itself.
    #[test]
    fn replacing_the_original_leaves_a_complete_pdf_and_no_temp_file() {
        let dir = fresh_dir("replace");
        let path = dir.join("doc.pdf");
        bloated_pdf().save(&path).unwrap();

        let r = compress(&path, &path).unwrap();

        assert_eq!(std::fs::metadata(&path).unwrap().len(), r.compressed_bytes);
        assert_eq!(Document::load(&path).unwrap().get_pages().len(), 1);
        assert_eq!(files_in(&dir), vec!["doc.pdf"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The output cannot be replaced (here: a folder stands at its path):
    /// an error, the existing entry untouched, no temp file left.
    #[test]
    fn a_failed_write_leaves_no_temp_file() {
        let dir = fresh_dir("fail");
        let input = dir.join("doc.pdf");
        bloated_pdf().save(&input).unwrap();
        let blocked = dir.join("out.pdf");
        std::fs::create_dir(&blocked).unwrap();

        assert!(compress(&input, &blocked).is_err());

        assert!(blocked.is_dir());
        assert_eq!(files_in(&dir), vec!["doc.pdf", "out.pdf"]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
