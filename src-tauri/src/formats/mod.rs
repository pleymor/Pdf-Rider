//! Files that are not PDFs, opened in a tab like one (#69): an image is one
//! page, a comic archive (CBZ) one page per image in reading order. They are
//! converted on this PC into a PDF in the temp folder, which the viewer opens
//! read-only; the original file is never written.
//!
//! Errors are codes the frontend translates: FORMAT_UNSUPPORTED,
//! FORMAT_DAMAGED, FORMAT_EMPTY (an archive without images),
//! FORMAT_ENCRYPTED, FORMAT_RAR (a CBR, or a CBZ that is really a RAR),
//! optionally followed by ": " and details.

pub mod images;
pub mod zip;

use std::cmp::Ordering;
use std::path::Path;

/// What kind of file, by its extension.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Image,
    Comic,
}

/// Image extensions opened as one page.
pub const IMAGE_EXTS: &[&str] = &["jpg", "jpeg", "jpe", "jfif", "png", "gif", "bmp", "dib", "webp", "tif", "tiff"];
/// Comic archives (ZIP).
pub const COMIC_EXTS: &[&str] = &["cbz"];

/// The kind of `path`, None for a PDF or a format not opened.
pub fn kind_of(path: &Path) -> Option<Kind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    if IMAGE_EXTS.contains(&ext.as_str()) {
        Some(Kind::Image)
    } else if COMIC_EXTS.contains(&ext.as_str()) {
        Some(Kind::Comic)
    } else {
        None
    }
}

/// How a file was converted.
#[derive(Debug, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Converted {
    pub pages: usize,
    /// Images of a comic that could not be read (left out).
    pub skipped: usize,
}

/// Compares names the way a reader expects pages: numbers by value
/// ("2" before "10"), letters without regard to case.
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let (mut x, mut y) = (a.chars().peekable(), b.chars().peekable());
    loop {
        match (x.peek().copied(), y.peek().copied()) {
            (None, None) => return a.cmp(b), // equal but for case or leading zeros: a stable order
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(c), Some(d)) if c.is_ascii_digit() && d.is_ascii_digit() => {
                let n = take_number(&mut x);
                let m = take_number(&mut y);
                // By value: fewer significant digits first, then digit by digit.
                let order = n.len().cmp(&m.len()).then_with(|| n.cmp(&m));
                if order != Ordering::Equal {
                    return order;
                }
            }
            (Some(c), Some(d)) => {
                let order = c.to_lowercase().cmp(d.to_lowercase());
                if order != Ordering::Equal {
                    return order;
                }
                x.next();
                y.next();
            }
        }
    }
}

/// The digits at the start of `it` (consumed), without leading zeros.
fn take_number(it: &mut std::iter::Peekable<std::str::Chars>) -> String {
    let mut n = String::new();
    while let Some(c) = it.peek().copied().filter(char::is_ascii_digit) {
        if !(n.is_empty() && c == '0') {
            n.push(c);
        }
        it.next();
    }
    n
}

fn is_rar(data: &[u8]) -> bool {
    data.starts_with(b"Rar!\x1a\x07")
}

/// The images of a comic archive, in reading order (folders and files the
/// system adds, like __MACOSX and hidden files, left out).
fn comic_pages(data: &[u8]) -> Result<Vec<Vec<u8>>, String> {
    use self::zip::ZipError;
    let code = |e: ZipError| match e {
        ZipError::Damaged => "FORMAT_DAMAGED".to_string(),
        ZipError::Encrypted => "FORMAT_ENCRYPTED".to_string(),
        ZipError::Unsupported => "FORMAT_UNSUPPORTED: archive".to_string(),
    };
    let mut list: Vec<_> = zip::entries(data)
        .map_err(code)?
        .into_iter()
        .filter(|e| {
            let name = e.name.rsplit('/').next().unwrap_or("");
            !e.is_dir()
                && !e.name.starts_with("__MACOSX/")
                && !name.starts_with('.')
                && kind_of(Path::new(name)) == Some(Kind::Image)
        })
        .collect();
    if list.is_empty() {
        return Err("FORMAT_EMPTY".into());
    }
    list.sort_by(|a, b| natural_cmp(&a.name, &b.name));
    let mut pages = Vec::with_capacity(list.len());
    for e in &list {
        match zip::read(data, e) {
            Ok(bytes) => pages.push(bytes),
            Err(ZipError::Damaged) => pages.push(Vec::new()), // a page that cannot be read: left out below
            Err(other) => return Err(code(other)),
        }
    }
    Ok(pages)
}

/// Writes `path` (an image or a comic) to `out` as a PDF.
pub fn to_pdf(path: &Path, out: &Path) -> Result<Converted, String> {
    let kind = kind_of(path);
    let is_cbr = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("cbr"));
    if kind.is_none() && !is_cbr {
        return Err("FORMAT_UNSUPPORTED".into());
    }
    let data = std::fs::read(path).map_err(|e| e.to_string())?;
    if is_rar(&data) || is_cbr {
        return Err("FORMAT_RAR".into());
    }
    let (pages, skipped) = match kind {
        Some(Kind::Image) => (vec![images::page_image(&data)?], 0),
        _ => {
            let files = comic_pages(&data)?;
            let total = files.len();
            let pages: Vec<_> = files.iter().filter_map(|f| images::page_image(f).ok()).collect();
            if pages.is_empty() {
                return Err("FORMAT_DAMAGED: no readable image".into());
            }
            let n = pages.len();
            (pages, total - n)
        }
    };
    let n = pages.len();
    images::write_pdf(pages, out)?;
    Ok(Converted { pages: n, skipped })
}


#[cfg(test)]
mod tests {
    use super::images::tests::{encode, rgb};
    use super::zip::tests::build_zip;
    use super::*;
    use image::ImageFormat;
    use lopdf::Document;
    use std::path::PathBuf;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("pdf-rider-formats-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
        fn file(&self, name: &str, bytes: &[u8]) -> PathBuf {
            let p = self.0.join(name);
            std::fs::write(&p, bytes).unwrap();
            p
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn page_sizes(pdf: &Path) -> Vec<(f32, f32)> {
        let doc = Document::load(pdf).unwrap();
        doc.get_pages()
            .into_values()
            .map(|id| {
                let mb = doc.get_dictionary(id).unwrap().get(b"MediaBox").unwrap().as_array().unwrap().clone();
                (mb[2].as_float().unwrap(), mb[3].as_float().unwrap())
            })
            .collect()
    }

    #[test]
    fn tells_the_kind_by_extension() {
        for n in ["a.jpg", "a.JPEG", "a.png", "a.gif", "a.bmp", "a.webp", "a.tif", "a.TIFF", "a.jfif"] {
            assert_eq!(kind_of(Path::new(n)), Some(Kind::Image), "{n}");
        }
        assert_eq!(kind_of(Path::new(r"C:\Comics\Vol 1.CBZ")), Some(Kind::Comic));
        for n in ["a.pdf", "a.cbr", "a.epub", "a.txt", "noext", "a.png.exe"] {
            assert_eq!(kind_of(Path::new(n)), None, "{n}");
        }
    }

    #[test]
    fn orders_pages_as_a_reader_does() {
        let mut names = vec!["p10.jpg", "P2.jpg", "p1.jpg", "cover.jpg", "p02b.jpg", "ch2/p1.jpg", "ch10/p1.jpg"];
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(names, ["ch2/p1.jpg", "ch10/p1.jpg", "cover.jpg", "p1.jpg", "P2.jpg", "p02b.jpg", "p10.jpg"]);
        assert_eq!(natural_cmp("a", "a"), Ordering::Equal);
        assert_eq!(natural_cmp("img99999999999999999999999.png", "img2.png"), Ordering::Greater);
    }

    #[test]
    fn an_image_becomes_one_page() {
        let dir = TempDir::new("image");
        let src = dir.file("photo.png", &encode(&rgb(800, 600), ImageFormat::Png));
        let out = dir.0.join("out.pdf");
        assert_eq!(to_pdf(&src, &out).unwrap(), Converted { pages: 1, skipped: 0 });
        assert_eq!(page_sizes(&out), [(600.0, 450.0)]);
    }

    #[test]
    fn a_comic_becomes_its_images_in_reading_order() {
        let dir = TempDir::new("comic");
        let p = |w| encode(&rgb(w, 40), ImageFormat::Jpeg);
        let (p1, p2, p10) = (p(40), p(80), p(120));
        let png = encode(&rgb(160, 40), ImageFormat::Png);
        let zip = build_zip(&[
            ("Comic/page10.jpg", &p10, false),
            ("Comic/", b"", false),
            ("Comic/page2.jpg", &p2, true),
            ("Comic/ComicInfo.xml", b"<ComicInfo/>", true),
            ("__MACOSX/Comic/._page1.jpg", b"junk", false),
            ("Comic/.hidden.jpg", b"junk", false),
            ("Comic/page1.jpg", &p1, false),
            ("Comic/page11.png", &png, true),
        ]);
        let src = dir.file("comic.cbz", &zip);
        let out = dir.0.join("out.pdf");
        assert_eq!(to_pdf(&src, &out).unwrap(), Converted { pages: 4, skipped: 0 });
        assert_eq!(page_sizes(&out), [(30.0, 30.0), (60.0, 30.0), (90.0, 30.0), (120.0, 30.0)]);
    }

    #[test]
    fn an_unreadable_page_is_left_out_and_counted() {
        let dir = TempDir::new("skip");
        let good = encode(&rgb(40, 40), ImageFormat::Jpeg);
        let src = dir.file("c.cbz", &build_zip(&[("1.jpg", &good, false), ("2.jpg", b"not an image", false)]));
        let out = dir.0.join("out.pdf");
        assert_eq!(to_pdf(&src, &out).unwrap(), Converted { pages: 1, skipped: 1 });
    }

    #[test]
    fn says_why_a_file_cannot_be_opened() {
        let dir = TempDir::new("errors");
        let out = dir.0.join("out.pdf");
        let code = |p: &Path| to_pdf(p, &out).unwrap_err();
        assert!(code(&dir.file("a.png", b"\x89PNG\r\n\x1a\ncut")).starts_with("FORMAT_DAMAGED"));
        assert!(code(&dir.file("a.cbz", b"PK\x03\x04 cut short")).starts_with("FORMAT_DAMAGED"));
        assert!(code(&dir.file("b.cbz", &build_zip(&[("readme.txt", b"hi", false)]))).starts_with("FORMAT_EMPTY"));
        assert!(code(&dir.file("c.cbz", &build_zip(&[("1.jpg", b"bad", false)]))).starts_with("FORMAT_DAMAGED"));
        assert!(code(&dir.file("d.cbz", b"Rar!\x1a\x07\x01\x00rest")).starts_with("FORMAT_RAR"));
        assert!(code(&dir.file("e.cbr", b"Rar!\x1a\x07\x00rest")).starts_with("FORMAT_RAR"));
        assert!(code(&dir.file("f.epub", b"PK")).starts_with("FORMAT_UNSUPPORTED"));
        let locked = super::zip::tests::build_zip_with(&[("1.jpg", b"x", false)], 1);
        assert!(code(&dir.file("g.cbz", &locked)).starts_with("FORMAT_ENCRYPTED"));
        assert!(!out.exists(), "nothing written");
    }
}
