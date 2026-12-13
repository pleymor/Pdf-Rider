use std::io::Write;
use std::path::{Path, PathBuf};

use lopdf::Document;

use serde::Serialize;

use crate::pdf::compress::{self, CompressionLevel};
use crate::commands::pdf::{page_contents_to_keep, verify_pages_kept};
use crate::pdf::load::load_document;

/// Returned to the frontend after a compression in place.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CompressResult {
    pub original_bytes: u64,
    pub compressed_bytes: u64,
    /// `false` when the compressed result was not smaller: the file was left untouched.
    pub replaced: bool,
}

/// Compresses the PDF at `path` and overwrites it with the result.
///
/// Safe by construction: the result is written to a temporary file in the
/// same folder, flushed to disk and read back; only then does it replace the
/// original, in one rename. Any failure removes the temporary file and leaves
/// the original as it was. A result that is not smaller is discarded.
///
/// Error strings start with a code the frontend translates:
/// `COMPRESS_READ_ONLY`, `COMPRESS_WRITE_FAILED`, `COMPRESS_LOCKED`, `COMPRESS_UNSAFE`.
#[tauri::command]
pub fn compress_pdf_in_place(path: String, level: String) -> Result<CompressResult, String> {
    let level = CompressionLevel::from_str(&level)
        .ok_or_else(|| format!("Unknown compression level: {level}"))?;
    compress_in_place(Path::new(&path), level)
}

pub fn compress_in_place(path: &Path, level: CompressionLevel) -> Result<CompressResult, String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.permissions().readonly() {
        return Err(format!("COMPRESS_READ_ONLY: {} is read-only", path.display()));
    }
    let original_bytes = meta.len();
    let originals = page_contents_to_keep(&load_document(path).map_err(|e| e.to_string())?);

    let mut doc = run_pipeline(path, level)?;

    let tmp = temp_path_for(path);
    let result = write_and_check(&mut doc, &tmp, &originals).and_then(|compressed_bytes| {
        if compressed_bytes >= original_bytes {
            return Ok(CompressResult { original_bytes, compressed_bytes, replaced: false });
        }
        // Same folder, so one rename on the same volume: the file is either
        // the original or the complete compressed copy, never a mix.
        std::fs::rename(&tmp, path)
            .map_err(|e| format!("COMPRESS_LOCKED: {} could not be replaced ({e})", path.display()))?;
        Ok(CompressResult { original_bytes, compressed_bytes, replaced: true })
    });
    // Gone after a successful rename; anything else is discarded.
    let _ = std::fs::remove_file(&tmp);
    result
}

/// Writes `doc` to `tmp`, flushed to disk, and checks it reads back with every
/// page and its content. Returns the size written.
fn write_and_check(doc: &mut Document, tmp: &Path, originals: &[(u32, Vec<Vec<u8>>)]) -> Result<u64, String> {
    let mut write = || -> std::io::Result<u64> {
        let mut file = std::fs::File::create(tmp)?;
        {
            let mut w = std::io::BufWriter::new(&mut file);
            doc.save_to(&mut w)?;
            w.flush()?;
        }
        file.sync_all()?;
        Ok(file.metadata()?.len())
    };
    let written = write().map_err(|e| format!("COMPRESS_WRITE_FAILED: {e}"))?;
    verify_pages_kept(tmp, originals).map_err(|e| format!("COMPRESS_UNSAFE: {}", e.trim_start_matches("FLATTEN_UNSAFE: ")))?;
    Ok(written)
}

fn temp_path_for(path: &Path) -> PathBuf {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    path.with_file_name(format!("~{name}.pdf-rider-compress-{}.tmp", std::process::id()))
}

fn run_pipeline(path: &Path, level: CompressionLevel) -> Result<Document, String> {
    let mut doc = load_document(path).map_err(|e| e.to_string())?;
    compress::flatten_forms(&mut doc);
    compress::compress_images(&mut doc, level);
    compress::compress_streams(&mut doc);
    compress::strip_metadata(&mut doc);
    compress::prune_dead_objects(&mut doc);
    Ok(doc)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{dictionary, Object, Stream};

    /// A synthetic two-page PDF whose page content is large and uncompressed.
    fn bloated_pdf() -> Document {
        let mut doc = Document::with_version("1.7");
        let pages_id = doc.new_object_id();
        let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
        let mut kids = vec![];
        for p in 0..2 {
            let mut ops = Vec::new();
            for i in 0..2000 {
                ops.extend_from_slice(format!("BT /F1 8 Tf 20 {} Td (synthetic line {i} page {p}) Tj ET\n", i % 700).as_bytes());
            }
            let content = doc.add_object(Stream::new(dictionary! {}, ops));
            let page = doc.add_object(dictionary! {
                "Type" => "Page", "Parent" => pages_id,
                "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
                "Contents" => content,
                "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
            });
            kids.push(Object::Reference(page));
        }
        doc.objects.insert(pages_id, Object::Dictionary(dictionary! {
            "Type" => "Pages", "Kids" => kids, "Count" => 2,
        }));
        let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", cat);
        doc
    }

    /// A fresh folder of its own, so leftover temporary files can be detected.
    fn fresh_dir(name: &str) -> PathBuf {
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

    #[test]
    fn overwrites_the_file_with_a_smaller_valid_pdf_and_leaves_no_temp_file() {
        let dir = fresh_dir("ok");
        let path = dir.join("doc.pdf");
        bloated_pdf().save(&path).unwrap();
        let before = std::fs::metadata(&path).unwrap().len();

        let r = compress_in_place(&path, CompressionLevel::Ebook).unwrap();

        let after = std::fs::metadata(&path).unwrap().len();
        assert!(r.replaced, "the file is replaced");
        assert_eq!(r.original_bytes, before);
        assert_eq!(r.compressed_bytes, after);
        assert!(after < before, "{after} < {before}");
        let reloaded = Document::load(&path).expect("the replaced file is a readable PDF");
        assert_eq!(reloaded.get_pages().len(), 2);
        assert_eq!(files_in(&dir), vec!["doc.pdf"], "no temporary file left behind");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// After the reload, PDF Rider must still find the annotations it saved.
    #[test]
    fn keeps_pdf_rider_annotations_editable() {
        use crate::pdf::models::{Annotation, RectAnnotation, RgbColor};
        use crate::pdf::writer;
        let rect = Annotation::Rect(RectAnnotation {
            page: 1, x: 100.0, y: 100.0, width: 50.0, height: 30.0,
            color: RgbColor { r: 255, g: 0, b: 0 }, stroke_width: 2.0,
        });
        let mut doc = bloated_pdf();
        let page_id = *doc.get_pages().get(&1).unwrap();
        let sid = writer::write_annotations_for_page(&mut doc, page_id, std::slice::from_ref(&rect), None).unwrap().unwrap();
        let mut meta = writer::load_meta(&doc);
        meta.annotations = vec![rect];
        meta.stream_ids.insert(1, [sid.0, sid.1 as u32]);
        writer::save_meta(&mut doc, &meta).unwrap();
        let dir = fresh_dir("annots");
        let path = dir.join("doc.pdf");
        doc.save(&path).unwrap();

        assert!(compress_in_place(&path, CompressionLevel::Screen).unwrap().replaced);

        let saved = Document::load(&path).unwrap();
        let meta = writer::load_meta(&saved);
        assert_eq!(meta.annotations.len(), 1);
        let burn = meta.stream_ids.get(&1).expect("burn stream recorded");
        assert!(saved.get_object((burn[0], burn[1] as u16)).is_ok(), "burn stream still there");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn keeps_the_original_when_the_result_is_not_smaller() {
        let dir = fresh_dir("not-smaller");
        let path = dir.join("doc.pdf");
        // Already compressed by the same pipeline: nothing left to gain.
        let src = dir.join("src.pdf");
        bloated_pdf().save(&src).unwrap();
        run_pipeline(&src, CompressionLevel::Ebook).unwrap().save(&path).unwrap();
        std::fs::remove_file(&src).unwrap();
        let original = std::fs::read(&path).unwrap();

        let r = compress_in_place(&path, CompressionLevel::Ebook).unwrap();

        assert!(!r.replaced);
        assert!(r.original_bytes > 0);
        assert!(r.compressed_bytes >= r.original_bytes);
        assert_eq!(std::fs::read(&path).unwrap(), original, "original bytes untouched");
        assert_eq!(files_in(&dir), vec!["doc.pdf"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_a_read_only_file_and_leaves_it_intact() {
        let dir = fresh_dir("ro");
        let path = dir.join("doc.pdf");
        bloated_pdf().save(&path).unwrap();
        let original = std::fs::read(&path).unwrap();
        let mut perms = std::fs::metadata(&path).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&path, perms.clone()).unwrap();

        let err = compress_in_place(&path, CompressionLevel::Ebook).unwrap_err();

        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        std::fs::set_permissions(&path, perms).unwrap();
        assert!(err.starts_with("COMPRESS_READ_ONLY"), "{err}");
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert_eq!(files_in(&dir), vec!["doc.pdf"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// The folder refuses new files: the temporary file cannot be written.
    #[cfg(unix)]
    #[test]
    fn reports_a_write_failure_and_leaves_the_original_intact() {
        use std::os::unix::fs::PermissionsExt;
        let dir = fresh_dir("ro-dir");
        let path = dir.join("doc.pdf");
        bloated_pdf().save(&path).unwrap();
        let original = std::fs::read(&path).unwrap();
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();

        let res = compress_in_place(&path, CompressionLevel::Ebook);

        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        let err = res.unwrap_err();
        assert!(err.starts_with("COMPRESS_WRITE_FAILED"), "{err}");
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert_eq!(files_in(&dir), vec!["doc.pdf"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Another program holds the file open without allowing it to be
    /// replaced (as Acrobat does): a clear error, original intact.
    #[cfg(windows)]
    #[test]
    fn reports_a_locked_file_and_leaves_it_intact() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = fresh_dir("locked");
        let path = dir.join("doc.pdf");
        bloated_pdf().save(&path).unwrap();
        let original = std::fs::read(&path).unwrap();
        const FILE_SHARE_READ: u32 = 1;
        let lock = std::fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ).open(&path).unwrap();

        let res = compress_in_place(&path, CompressionLevel::Ebook);

        drop(lock);
        let err = res.unwrap_err();
        assert!(err.starts_with("COMPRESS_LOCKED"), "{err}");
        assert_eq!(std::fs::read(&path).unwrap(), original);
        assert_eq!(files_in(&dir), vec!["doc.pdf"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn reports_a_missing_file_without_creating_one() {
        let dir = fresh_dir("missing");
        let path = dir.join("gone.pdf");
        assert!(compress_in_place(&path, CompressionLevel::Ebook).is_err());
        assert!(files_in(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
