//! One image as one PDF page: JPEG files are embedded as they are (the PDF
//! reads JPEG itself), the other formats are decoded by the image crate and
//! stored losslessly (Flate), their transparency as a soft mask. The page is
//! the image's size at 96 dpi, so 100 % shows it pixel for pixel, turned the
//! way its EXIF orientation says.

use std::io::{Cursor, Write};
use std::path::Path;

use flate2::write::ZlibEncoder;
use flate2::Compression;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader};
use lopdf::{dictionary, Document, Object, Stream};

/// The largest page side a PDF allows (ISO 32000, 200 inches).
pub const MAX_SIDE_PT: f32 = 14_400.0;

/// An image ready to be a page.
pub struct PageImage {
    /// Pixels of the image as stored.
    pub width: u32,
    pub height: u32,
    /// Clockwise turn of the page (0, 90, 180, 270).
    pub rotate: i64,
    pub xobject: Stream,
    /// The transparency (DeviceGray), if any.
    pub smask: Option<Stream>,
}

fn damaged(e: impl std::fmt::Display) -> String {
    format!("FORMAT_DAMAGED: {e}")
}

/// `bytes`, an image file, as a page; Err(FORMAT_DAMAGED…) when it cannot be read.
pub fn page_image(bytes: &[u8]) -> Result<PageImage, String> {
    let format = image::guess_format(bytes).map_err(damaged)?;
    let mut decoder = ImageReader::with_format(Cursor::new(bytes), format).into_decoder().map_err(damaged)?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    if format == ImageFormat::Jpeg {
        // 8-bit grey or colour, turned (not mirrored): the file itself is the image.
        if let (Some((8, n @ (1 | 3))), Some(rotate)) = (jpeg_frame(bytes), turn(orientation)) {
            let (width, height) = decoder.dimensions();
            let colour = if n == 1 { "DeviceGray" } else { "DeviceRGB" };
            let mut xobject = Stream::new(image_dict(width, height, colour), bytes.to_vec());
            xobject.dict.set("Filter", "DCTDecode");
            return Ok(PageImage { width, height, rotate, xobject, smask: None });
        }
    }
    let mut img = DynamicImage::from_decoder(decoder).map_err(damaged)?;
    img.apply_orientation(orientation);
    Ok(from_pixels(&img))
}

/// The page turn showing an image of this orientation; None when mirrored.
fn turn(o: Orientation) -> Option<i64> {
    match o {
        Orientation::NoTransforms => Some(0),
        Orientation::Rotate90 => Some(90),
        Orientation::Rotate180 => Some(180),
        Orientation::Rotate270 => Some(270),
        _ => None,
    }
}

/// Bits per sample and number of components of a JPEG, from its frame header.
fn jpeg_frame(bytes: &[u8]) -> Option<(u8, u8)> {
    if !bytes.starts_with(&[0xff, 0xd8]) {
        return None;
    }
    let mut i = 2;
    while i + 4 <= bytes.len() {
        if bytes[i] != 0xff {
            return None;
        }
        let marker = bytes[i + 1];
        if marker == 0xff {
            i += 1; // fill byte
            continue;
        }
        if marker == 0x01 || (0xd0..=0xd8).contains(&marker) {
            i += 2; // no length
            continue;
        }
        // Start of frame (not DHT C4, JPG C8, DAC CC)
        if (0xc0..=0xcf).contains(&marker) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
            return Some((*bytes.get(i + 4)?, *bytes.get(i + 9)?));
        }
        if marker == 0xda || marker == 0xd9 {
            return None; // a scan or the end before any frame
        }
        i += 2 + u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
    }
    None
}

fn image_dict(width: u32, height: u32, colour: &str) -> lopdf::Dictionary {
    dictionary! {
        "Type" => "XObject",
        "Subtype" => "Image",
        "Width" => width as i64,
        "Height" => height as i64,
        "ColorSpace" => colour,
        "BitsPerComponent" => 8,
    }
}

/// Samples stored losslessly (Flate, fast: a page decodes the same either way).
fn flate_image(width: u32, height: u32, colour: &str, samples: &[u8]) -> Stream {
    let mut e = ZlibEncoder::new(Vec::with_capacity(samples.len() / 2), Compression::fast());
    // Writing to a Vec does not fail.
    let _ = e.write_all(samples);
    let data = e.finish().unwrap_or_default();
    let mut dict = image_dict(width, height, colour);
    dict.set("Filter", "FlateDecode");
    Stream::new(dict, data)
}

fn from_pixels(img: &DynamicImage) -> PageImage {
    let (width, height) = (img.width(), img.height());
    let colour = img.color();
    let xobject = if colour.has_color() {
        flate_image(width, height, "DeviceRGB", img.to_rgb8().as_raw())
    } else {
        flate_image(width, height, "DeviceGray", img.to_luma8().as_raw())
    };
    let smask = colour.has_alpha().then(|| img.to_rgba8().pixels().map(|p| p[3]).collect::<Vec<u8>>());
    let smask = smask.filter(|a| a.iter().any(|&v| v != 255)).map(|a| flate_image(width, height, "DeviceGray", &a));
    PageImage { width, height, rotate: 0, xobject, smask }
}

/// Page size in points for an image of `w`×`h` pixels: 96 dpi, scaled down to fit a PDF page.
pub fn page_size(w: u32, h: u32) -> (f32, f32) {
    let (pw, ph) = (w as f32 * 0.75, h as f32 * 0.75);
    let fit = (MAX_SIDE_PT / pw.max(ph)).min(1.0);
    (pw * fit, ph * fit)
}

/// Writes `pages` to `out` as a PDF, one page each.
pub fn write_pdf(pages: Vec<PageImage>, out: &Path) -> Result<(), String> {
    let mut doc = Document::with_version("1.7");
    let pages_id = doc.new_object_id();
    let mut kids: Vec<Object> = Vec::with_capacity(pages.len());
    for p in pages {
        let (w, h) = page_size(p.width, p.height);
        let mut xobject = p.xobject;
        if let Some(mask) = p.smask {
            let mask_id = doc.add_object(mask);
            xobject.dict.set("SMask", mask_id);
        }
        let image_id = doc.add_object(xobject);
        let content = Stream::new(dictionary! {}, format!("q {w} 0 0 {h} 0 0 cm /Im0 Do Q").into_bytes());
        let content_id = doc.add_object(content);
        let mut page = dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), Object::Real(w), Object::Real(h)],
            "Contents" => content_id,
            "Resources" => dictionary! { "XObject" => dictionary! { "Im0" => image_id } },
        };
        if p.rotate != 0 {
            page.set("Rotate", p.rotate);
        }
        kids.push(doc.add_object(page).into());
    }
    let count = kids.len() as i64;
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => count }));
    let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog_id);
    let mut file = std::io::BufWriter::new(std::fs::File::create(out).map_err(|e| e.to_string())?);
    doc.save_to(&mut file).map_err(|e| e.to_string())?;
    file.flush().map_err(|e| e.to_string())
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use image::{DynamicImage, ImageFormat, Rgb, RgbImage, Rgba, RgbaImage};
    use lopdf::{Document, Object};
    use std::io::Cursor;

    pub fn encode(img: &DynamicImage, fmt: ImageFormat) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        img.write_to(&mut out, fmt).unwrap();
        out.into_inner()
    }

    pub fn rgb(w: u32, h: u32) -> DynamicImage {
        DynamicImage::ImageRgb8(RgbImage::from_fn(w, h, |x, y| Rgb([(x * 40) as u8, (y * 60) as u8, 128])))
    }

    /// A JPEG with an EXIF orientation tag (APP1 written by hand after SOI).
    pub fn jpeg_with_orientation(img: &DynamicImage, orientation: u16) -> Vec<u8> {
        let jpeg = encode(img, ImageFormat::Jpeg);
        let mut tiff = Vec::new();
        tiff.extend_from_slice(b"MM\0\x2a\0\0\0\x08"); // big-endian, IFD at 8
        tiff.extend_from_slice(&1u16.to_be_bytes()); // one entry
        tiff.extend_from_slice(&0x0112u16.to_be_bytes()); // Orientation
        tiff.extend_from_slice(&3u16.to_be_bytes()); // SHORT
        tiff.extend_from_slice(&1u32.to_be_bytes());
        tiff.extend_from_slice(&orientation.to_be_bytes());
        tiff.extend_from_slice(&[0, 0]);
        tiff.extend_from_slice(&0u32.to_be_bytes()); // no next IFD
        let mut app1 = b"Exif\0\0".to_vec();
        app1.extend_from_slice(&tiff);
        let mut out = jpeg[..2].to_vec();
        out.extend_from_slice(&[0xff, 0xe1]);
        out.extend_from_slice(&((app1.len() + 2) as u16).to_be_bytes());
        out.extend_from_slice(&app1);
        out.extend_from_slice(&jpeg[2..]);
        out
    }

    fn filter(s: &Stream) -> Vec<u8> {
        s.dict.get(b"Filter").and_then(|f| f.as_name()).map(|n| n.to_vec()).unwrap_or_default()
    }

    fn name(s: &Stream, key: &[u8]) -> Vec<u8> {
        s.dict.get(key).and_then(|f| f.as_name()).map(|n| n.to_vec()).unwrap_or_default()
    }

    #[test]
    fn a_jpeg_is_embedded_as_it_is() {
        let jpeg = encode(&rgb(5, 3), ImageFormat::Jpeg);
        let p = page_image(&jpeg).unwrap();
        assert_eq!((p.width, p.height, p.rotate), (5, 3, 0));
        assert_eq!(filter(&p.xobject), b"DCTDecode");
        assert_eq!(name(&p.xobject, b"ColorSpace"), b"DeviceRGB");
        assert_eq!(p.xobject.content, jpeg);
        assert!(p.smask.is_none());
    }

    #[test]
    fn a_grey_jpeg_stays_grey() {
        let jpeg = encode(&DynamicImage::ImageLuma8(image::GrayImage::new(4, 4)), ImageFormat::Jpeg);
        let p = page_image(&jpeg).unwrap();
        assert_eq!(name(&p.xobject, b"ColorSpace"), b"DeviceGray");
    }

    #[test]
    fn a_photo_turned_by_its_exif_orientation_turns_the_page() {
        for (tag, rotate) in [(1, 0), (6, 90), (3, 180), (8, 270)] {
            let p = page_image(&jpeg_with_orientation(&rgb(6, 4), tag)).unwrap();
            assert_eq!(p.rotate, rotate, "orientation {tag}");
            assert_eq!(filter(&p.xobject), b"DCTDecode", "orientation {tag}: still embedded as is");
        }
        // Mirrored: decoded and drawn the right way round
        let p = page_image(&jpeg_with_orientation(&rgb(6, 4), 5)).unwrap();
        assert_eq!((p.width, p.height, p.rotate), (4, 6, 0));
        assert_eq!(filter(&p.xobject), b"FlateDecode");
    }

    #[test]
    fn transparency_becomes_a_soft_mask() {
        let img = DynamicImage::ImageRgba8(RgbaImage::from_fn(4, 3, |x, _| Rgba([255, 0, 0, (x * 60) as u8])));
        let p = page_image(&encode(&img, ImageFormat::Png)).unwrap();
        assert_eq!((p.width, p.height), (4, 3));
        assert_eq!(filter(&p.xobject), b"FlateDecode");
        assert_eq!(name(&p.xobject, b"ColorSpace"), b"DeviceRGB");
        let mask = p.smask.expect("soft mask");
        assert_eq!(name(&mask, b"ColorSpace"), b"DeviceGray");
        let alpha = mask.decompressed_content().unwrap();
        assert_eq!(&alpha[..4], &[0, 60, 120, 180]);
    }

    #[test]
    fn an_opaque_image_has_no_mask() {
        let img = DynamicImage::ImageRgba8(RgbaImage::from_pixel(2, 2, Rgba([1, 2, 3, 255])));
        let p = page_image(&encode(&img, ImageFormat::Png)).unwrap();
        assert!(p.smask.is_none());
        assert_eq!(p.xobject.decompressed_content().unwrap(), [1, 2, 3].repeat(4));
    }

    #[test]
    fn every_format_offered_opens() {
        let img = rgb(7, 5);
        for fmt in [ImageFormat::Png, ImageFormat::Jpeg, ImageFormat::Gif, ImageFormat::Bmp, ImageFormat::WebP, ImageFormat::Tiff] {
            let p = page_image(&encode(&img, fmt)).unwrap_or_else(|e| panic!("{fmt:?}: {e}"));
            assert_eq!((p.width, p.height), (7, 5), "{fmt:?}");
        }
        let grey = DynamicImage::ImageLuma16(image::ImageBuffer::from_pixel(3, 3, image::Luma([40000u16])));
        let p = page_image(&encode(&grey, ImageFormat::Png)).unwrap();
        assert_eq!(name(&p.xobject, b"ColorSpace"), b"DeviceGray");
        let px = p.xobject.decompressed_content().unwrap();
        assert_eq!(px.len(), 9, "8 bits per sample");
        assert!(px.iter().all(|&v| (155..=156).contains(&v)), "{px:?}");
    }

    #[test]
    fn a_damaged_image_says_so() {
        let e = page_image(b"\x89PNG\r\n\x1a\nbroken").err().unwrap();
        assert!(e.starts_with("FORMAT_DAMAGED"), "{e}");
        let jpeg = encode(&rgb(8, 8), ImageFormat::Jpeg);
        let e = page_image(&jpeg[..20]).err().unwrap();
        assert!(e.starts_with("FORMAT_DAMAGED"), "{e}");
        assert!(page_image(b"plain text").err().unwrap().starts_with("FORMAT_DAMAGED"));
    }

    #[test]
    fn pages_are_the_image_size_at_96_dpi_within_pdf_limits() {
        assert_eq!(page_size(800, 600), (600.0, 450.0));
        let (w, h) = page_size(40_000, 10_000);
        assert!((w - MAX_SIDE_PT).abs() < 0.01 && (h - MAX_SIDE_PT / 4.0).abs() < 0.01, "{w}×{h}");
    }

    #[test]
    fn writes_a_pdf_with_one_page_per_image() {
        let dir = std::env::temp_dir().join(format!("pdf-rider-images-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let out = dir.join("out.pdf");
        let a = page_image(&encode(&rgb(800, 600), ImageFormat::Jpeg)).unwrap();
        let b = page_image(&jpeg_with_orientation(&rgb(400, 200), 6)).unwrap();
        write_pdf(vec![a, b], &out).unwrap();
        let doc = Document::load(&out).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        let pages: Vec<_> = doc.get_pages().into_values().collect();
        assert_eq!(pages.len(), 2);
        let page = doc.get_dictionary(pages[0]).unwrap();
        let mb: Vec<f32> = page.get(b"MediaBox").unwrap().as_array().unwrap().iter().map(|o| o.as_float().unwrap()).collect();
        assert_eq!(mb, [0.0, 0.0, 600.0, 450.0]);
        let second = doc.get_dictionary(pages[1]).unwrap();
        assert_eq!(second.get(b"Rotate").unwrap(), &Object::Integer(90));
        let content = doc.get_page_content(pages[0]).unwrap();
        assert!(String::from_utf8_lossy(&content).contains("Do"));
    }
}
