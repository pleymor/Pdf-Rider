//! A new PDF from images (File › Create PDF from images…): one page per image,
//! and one per page of a multi-page TIFF, in the order given.

use std::path::Path;

use serde::{Deserialize, Serialize};

/// Error code for a file that cannot be read as an image: `IMAGE_UNREADABLE:<file name>: <why>`.
pub const IMAGE_UNREADABLE: &str = "IMAGE_UNREADABLE";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PageSize {
    /// The page takes the image's size (at its recorded resolution).
    Fit,
    A4,
    Letter,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Orientation {
    /// Portrait or landscape, following each image's shape.
    Auto,
    Portrait,
    Landscape,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ImageInfo {
    /// The pages the image gives: more than one for a multi-page TIFF.
    pub pages: u32,
}

/// Resolution assumed when an image records none (or an implausible one).
const DEFAULT_DPI: f64 = 96.0;
/// The largest page PDF readers accept (200 inches).
const MAX_PAGE_PT: f64 = 14_400.0;
const A4: (f64, f64) = (595.28, 841.89);
const LETTER: (f64, f64) = (612.0, 792.0);

fn unreadable(path: &Path, why: impl std::fmt::Display) -> String {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.display().to_string());
    format!("{IMAGE_UNREADABLE}:{name}: {why}")
}

/// Pixels ready for a PDF image XObject.
enum Pixels {
    /// A JPEG kept as it is (DCTDecode).
    Jpeg { data: Vec<u8>, components: u8, adobe: bool },
    /// 8-bit gray (1 component) or RGB (3), uncompressed, with an optional 8-bit alpha.
    Raw { data: Vec<u8>, components: u8, alpha: Option<Vec<u8>> },
    /// 1 bit per pixel, rows padded to a byte, 1 = white.
    Bilevel(Vec<u8>),
    /// 8-bit CMYK (0 = no ink), uncompressed.
    Cmyk(Vec<u8>),
    /// Palette indices (`bits` per pixel, rows padded to a byte) into RGB `palette`.
    Indexed { data: Vec<u8>, bits: u8, palette: Vec<u8> },
}

struct Picture {
    width: u32,
    height: u32,
    /// Horizontal and vertical resolution, in dots per inch.
    dpi: (f64, f64),
    /// EXIF / TIFF orientation, 1 to 8.
    orientation: u8,
    pixels: Pixels,
}

impl Picture {
    /// Size as shown, in points, at the image's resolution (turned as its orientation says).
    fn shown_size(&self) -> (f64, f64) {
        let (w, h) = (self.width as f64 * 72.0 / self.dpi.0, self.height as f64 * 72.0 / self.dpi.1);
        if self.orientation >= 5 { (h, w) } else { (w, h) }
    }
}

fn plausible_dpi(v: f64) -> Option<f64> {
    (v.is_finite() && (20.0..=4800.0).contains(&v)).then_some(v)
}

fn dpi_pair(x: Option<f64>, y: Option<f64>) -> (f64, f64) {
    match (x.and_then(plausible_dpi), y.and_then(plausible_dpi)) {
        (Some(x), Some(y)) => (x, y),
        (Some(v), None) | (None, Some(v)) => (v, v),
        (None, None) => (DEFAULT_DPI, DEFAULT_DPI),
    }
}

// ── JPEG ──────────────────────────────────────────────────────────────────────

struct JpegHeader {
    width: u32,
    height: u32,
    components: u8,
    precision: u8,
    /// Baseline, extended or progressive Huffman (what DCTDecode reads).
    dct: bool,
    adobe: bool,
    density: Option<(f64, f64)>,
}

/// Reads the markers of a JPEG up to its frame header.
fn jpeg_header(data: &[u8]) -> Option<JpegHeader> {
    if data.len() < 4 || data[0] != 0xFF || data[1] != 0xD8 {
        return None;
    }
    let (mut i, mut adobe, mut density) = (2usize, false, None);
    while i + 4 <= data.len() {
        if data[i] != 0xFF {
            // Stray bytes between segments: skipped, as decoders do.
            i += 1;
            continue;
        }
        let marker = data[i + 1];
        if marker == 0xFF { i += 1; continue; }
        if (0xD0..=0xD9).contains(&marker) || marker == 0x01 { i += 2; continue; }
        let len = u16::from_be_bytes([data[i + 2], data[i + 3]]) as usize;
        let seg = data.get(i + 4..i + 2 + len)?;
        match marker {
            0xE0 if seg.len() >= 12 && &seg[..5] == b"JFIF\0" => {
                let (unit, x, y) = (seg[7], u16::from_be_bytes([seg[8], seg[9]]) as f64, u16::from_be_bytes([seg[10], seg[11]]) as f64);
                density = match unit { 1 => Some((x, y)), 2 => Some((x * 2.54, y * 2.54)), _ => None };
            }
            0xEE if seg.len() >= 5 && &seg[..5] == b"Adobe" => adobe = true,
            0xC0..=0xCF if marker != 0xC4 && marker != 0xC8 && marker != 0xCC => {
                if seg.len() < 6 { return None; }
                return Some(JpegHeader {
                    precision: seg[0],
                    height: u16::from_be_bytes([seg[1], seg[2]]) as u32,
                    width: u16::from_be_bytes([seg[3], seg[4]]) as u32,
                    components: seg[5],
                    dct: matches!(marker, 0xC0..=0xC2),
                    adobe,
                    density,
                });
            }
            _ => {}
        }
        i += 2 + len;
    }
    None
}

fn image_orientation(o: image::metadata::Orientation) -> u8 {
    use image::metadata::Orientation::*;
    match o {
        NoTransforms => 1,
        FlipHorizontal => 2,
        Rotate180 => 3,
        FlipVertical => 4,
        Rotate90FlipH => 5,
        Rotate90 => 6,
        Rotate270FlipH => 7,
        Rotate270 => 8,
    }
}

fn jpeg_picture(path: &Path, data: Vec<u8>) -> Result<Picture, String> {
    use image::ImageDecoder;
    let header = jpeg_header(&data).ok_or_else(|| unreadable(path, "not a JPEG"))?;
    let decoder = || {
        let mut d = image::codecs::jpeg::JpegDecoder::new(std::io::Cursor::new(&data))?;
        d.set_limits(image::Limits::default())?;
        Ok::<_, image::ImageError>(d)
    };
    let dpi = dpi_pair(header.density.map(|d| d.0), header.density.map(|d| d.1));
    if header.dct && header.precision == 8 && matches!(header.components, 1 | 3 | 4) && header.width > 0 && header.height > 0 {
        // Embedded as it is: the decoder only reads the EXIF orientation, and a
        // JPEG it cannot parse is still shown upright as stored.
        let orientation = decoder().ok().and_then(|mut d| d.orientation().ok()).map(image_orientation).unwrap_or(1);
        let pixels = Pixels::Jpeg { components: header.components, adobe: header.adobe, data };
        return Ok(Picture { width: header.width, height: header.height, dpi, orientation, pixels });
    }
    // Arithmetic-coded or 12-bit: decoded, stored losslessly.
    let mut decoder = decoder().map_err(|e| unreadable(path, e))?;
    let orientation = decoder.orientation().map(image_orientation).unwrap_or(1);
    let img = image::DynamicImage::from_decoder(decoder).map_err(|e| unreadable(path, e))?;
    let mut p = raw_picture(img);
    p.dpi = dpi;
    p.orientation = orientation;
    Ok(p)
}

// ── PNG, BMP, GIF, WebP… ──────────────────────────────────────────────────────

/// The pixels of a decoded image: gray or RGB, alpha apart when not all opaque.
fn raw_picture(img: image::DynamicImage) -> Picture {
    let (width, height) = (img.width(), img.height());
    let gray = matches!(img.color(), image::ColorType::L8 | image::ColorType::L16 | image::ColorType::La8 | image::ColorType::La16);
    let alpha = img.color().has_alpha().then(|| img.to_luma_alpha8().pixels().map(|p| p.0[1]).collect::<Vec<u8>>()).filter(|a| a.iter().any(|&v| v != 255));
    let (data, components) = if gray { (img.to_luma8().into_raw(), 1) } else { (img.to_rgb8().into_raw(), 3) };
    Picture { width, height, dpi: (DEFAULT_DPI, DEFAULT_DPI), orientation: 1, pixels: Pixels::Raw { data, components, alpha } }
}

/// The resolution a PNG records (pHYs, in pixels per metre).
fn png_dpi(data: &[u8]) -> (f64, f64) {
    let mut i = 8;
    while i + 12 <= data.len() {
        let len = u32::from_be_bytes([data[i], data[i + 1], data[i + 2], data[i + 3]]) as usize;
        let kind = &data[i + 4..i + 8];
        if kind == b"pHYs" && len == 9 && i + 17 <= data.len() {
            let c = &data[i + 8..i + 17];
            if c[8] == 1 {
                let x = u32::from_be_bytes([c[0], c[1], c[2], c[3]]) as f64 * 0.0254;
                let y = u32::from_be_bytes([c[4], c[5], c[6], c[7]]) as f64 * 0.0254;
                return dpi_pair(Some(x), Some(y));
            }
            break;
        }
        if kind == b"IDAT" || kind == b"IEND" {
            break;
        }
        i += 12 + len;
    }
    (DEFAULT_DPI, DEFAULT_DPI)
}

fn decoded_picture(path: &Path, data: &[u8], format: image::ImageFormat) -> Result<Picture, String> {
    use image::ImageDecoder;
    let mut decoder = image::ImageReader::with_format(std::io::Cursor::new(data), format).into_decoder().map_err(|e| unreadable(path, e))?;
    let orientation = decoder.orientation().map(image_orientation).unwrap_or(1);
    let img = image::DynamicImage::from_decoder(decoder).map_err(|e| unreadable(path, e))?;
    let mut p = raw_picture(img);
    p.orientation = orientation;
    if format == image::ImageFormat::Png {
        p.dpi = png_dpi(data);
    }
    Ok(p)
}

// ── TIFF ──────────────────────────────────────────────────────────────────────

type Tiff<'a> = tiff::decoder::Decoder<std::io::Cursor<&'a [u8]>>;

fn tiff_decoder<'a>(path: &Path, data: &'a [u8]) -> Result<Tiff<'a>, String> {
    // Large scans pass (an A4 page at 600 dpi in colour is about 100 MB); a
    // few bytes claiming gigapixels are refused instead of exhausting memory.
    let mut limits = tiff::decoder::Limits::default();
    limits.decoding_buffer_size = 1 << 30;
    tiff::decoder::Decoder::new(std::io::Cursor::new(data))
        .map(|d| d.with_limits(limits))
        .map_err(|e| unreadable(path, e))
}

fn tiff_dpi(d: &mut Tiff<'_>) -> (f64, f64) {
    use tiff::tags::Tag;
    let unit = d.find_tag_unsigned::<u16>(Tag::ResolutionUnit).ok().flatten().unwrap_or(2);
    let get = |d: &mut Tiff<'_>, tag| match d.find_tag(tag).ok().flatten()? {
        tiff::decoder::ifd::Value::Rational(n, den) if den != 0 => Some(n as f64 / den as f64),
        v => v.into_f64().ok(),
    };
    let (x, y) = (get(d, Tag::XResolution), get(d, Tag::YResolution));
    match unit {
        2 => dpi_pair(x, y),
        3 => dpi_pair(x.map(|v| v * 2.54), y.map(|v| v * 2.54)),
        _ => (DEFAULT_DPI, DEFAULT_DPI),
    }
}

fn to_u8(r: tiff::decoder::DecodingResult) -> Option<Vec<u8>> {
    use tiff::decoder::DecodingResult as D;
    match r {
        D::U8(v) => Some(v),
        D::U16(v) => Some(v.into_iter().map(|x| (x >> 8) as u8).collect()),
        _ => None,
    }
}

/// The page the decoder is on.
fn tiff_page(path: &Path, d: &mut Tiff<'_>) -> Result<Picture, String> {
    use tiff::ColorType as C;
    let (width, height) = d.dimensions().map_err(|e| unreadable(path, e))?;
    let color = d.colortype().map_err(|e| unreadable(path, e))?;
    let dpi = tiff_dpi(d);
    let orientation = d.find_tag_unsigned::<u16>(tiff::tags::Tag::Orientation).ok().flatten().filter(|o| (1..=8).contains(o)).unwrap_or(1) as u8;
    let palette = if matches!(color, C::Palette(_)) {
        let map = d.get_tag_u32_vec(tiff::tags::Tag::ColorMap).map_err(|e| unreadable(path, e))?;
        let n = map.len() / 3;
        Some((0..n).flat_map(|i| [map[i], map[n + i], map[2 * n + i]]).map(|v| (v >> 8) as u8).collect::<Vec<u8>>())
    } else {
        None
    };
    let unsupported = || unreadable(path, format!("unsupported TIFF colours ({color:?})"));
    // Planes stored apart: the decoder reads only the first one.
    let planar = d.find_tag_unsigned::<u16>(tiff::tags::Tag::PlanarConfiguration).ok().flatten() == Some(2);
    if planar && !matches!(color, C::Gray(_) | C::Palette(_)) {
        return Err(unreadable(path, "TIFFs with separate colour planes are not supported"));
    }
    let result = d.read_image().map_err(|e| unreadable(path, e))?;
    let data = to_u8(result).ok_or_else(unsupported)?;
    let n = width as usize * height as usize;
    // Every arm below checks the bytes match what the image declares.
    let sized = |data: Vec<u8>, len: usize| if data.len() == len { Ok(data) } else { Err(unreadable(path, "the TIFF's data does not match its size")) };
    let row_bits = |bits: usize| (width as usize * bits).div_ceil(8) * height as usize;
    let split_alpha = |data: Vec<u8>, ch: usize| -> (Vec<u8>, Option<Vec<u8>>) {
        let colour: Vec<u8> = data.chunks_exact(ch).flat_map(|p| p[..ch - 1].to_vec()).collect();
        let alpha: Vec<u8> = data.chunks_exact(ch).map(|p| p[ch - 1]).collect();
        let alpha = Some(alpha).filter(|a| a.iter().any(|&v| v != 255));
        (colour, alpha)
    };
    let pixels = match color {
        C::Gray(1) => Pixels::Bilevel(sized(data, row_bits(1))?),
        C::Gray(8) | C::Gray(16) => Pixels::Raw { data: sized(data, n)?, components: 1, alpha: None },
        // Gray with an extra sample: tiff reports it as two bands.
        C::GrayA(8 | 16) | C::Multiband { bit_depth: 8 | 16, num_samples: 2 } => {
            let (data, alpha) = split_alpha(sized(data, n * 2)?, 2);
            Pixels::Raw { data, components: 1, alpha }
        }
        C::RGB(8) | C::RGB(16) => Pixels::Raw { data: sized(data, n * 3)?, components: 3, alpha: None },
        // JPEG-compressed scans come back in YCbCr.
        C::YCbCr(8) => Pixels::Raw { data: ycbcr_to_rgb(sized(data, n * 3)?), components: 3, alpha: None },
        C::RGBA(8) | C::RGBA(16) => { let (data, alpha) = split_alpha(sized(data, n * 4)?, 4); Pixels::Raw { data, components: 3, alpha } }
        C::CMYK(8) | C::CMYK(16) => Pixels::Cmyk(sized(data, n * 4)?),
        C::Palette(bits @ (1 | 2 | 4 | 8)) => Pixels::Indexed { data: sized(data, row_bits(bits as usize))?, bits, palette: palette.unwrap_or_default() },
        _ => return Err(unsupported()),
    };
    Ok(Picture { width, height, dpi, orientation, pixels })
}

/// YCbCr samples (ITU-R BT.601, full range, as JPEG stores them) to RGB.
fn ycbcr_to_rgb(mut data: Vec<u8>) -> Vec<u8> {
    // (Indexing rather than chunks_exact/as_chunks, as in writer.rs: clippy
    // flags the former and the latter needs Rust 1.88, above the 1.77 minimum.)
    let c = |v: f32| v.round().clamp(0.0, 255.0) as u8;
    for i in (0..data.len() / 3).map(|k| k * 3) {
        let (y, cb, cr) = (data[i] as f32, data[i + 1] as f32 - 128.0, data[i + 2] as f32 - 128.0);
        data[i] = c(y + 1.402 * cr);
        data[i + 1] = c(y - 0.344_136 * cb - 0.714_136 * cr);
        data[i + 2] = c(y + 1.772 * cb);
    }
    data
}

fn tiff_page_count(path: &Path, data: &[u8]) -> Result<u32, String> {
    let mut d = tiff_decoder(path, data)?;
    let mut n = 1;
    while d.more_images() {
        d.next_image().map_err(|e| unreadable(path, e))?;
        n += 1;
    }
    Ok(n)
}

// ── Reading ───────────────────────────────────────────────────────────────────

fn read(path: &Path) -> Result<(Vec<u8>, image::ImageFormat), String> {
    let data = std::fs::read(path).map_err(|e| unreadable(path, e))?;
    let format = image::guess_format(&data).map_err(|_| unreadable(path, "not an image"))?;
    Ok((data, format))
}

/// Hands every page an image gives (one, or each page of a TIFF) to `each`,
/// one at a time, so a long scan is never all in memory at once.
fn for_each_picture(path: &Path, mut each: impl FnMut(Picture)) -> Result<(), String> {
    let (data, format) = read(path)?;
    match format {
        image::ImageFormat::Jpeg => each(jpeg_picture(path, data)?),
        image::ImageFormat::Tiff => {
            let mut d = tiff_decoder(path, &data)?;
            each(tiff_page(path, &mut d)?);
            while d.more_images() {
                d.next_image().map_err(|e| unreadable(path, e))?;
                each(tiff_page(path, &mut d)?);
            }
        }
        f => each(decoded_picture(path, &data, f)?),
    }
    Ok(())
}

/// What the image at `path` gives, or `IMAGE_UNREADABLE` when it is not an image this can read.
pub fn image_info(path: &Path) -> Result<ImageInfo, String> {
    let (data, format) = read(path)?;
    let pages = match format {
        image::ImageFormat::Tiff => tiff_page_count(path, &data)?,
        image::ImageFormat::Jpeg => { jpeg_header(&data).ok_or_else(|| unreadable(path, "not a JPEG"))?; 1 }
        f => {
            image::ImageReader::with_format(std::io::Cursor::new(&data), f).into_dimensions().map_err(|e| unreadable(path, e))?;
            1
        }
    };
    Ok(ImageInfo { pages })
}

// ── Writing ───────────────────────────────────────────────────────────────────

/// The page for an image shown `w`×`h` points, and where the image goes on it: `(page, (x, y, w, h))`.
fn layout(shown: (f64, f64), size: PageSize, orientation: Orientation) -> ((f64, f64), (f64, f64, f64, f64)) {
    let (w, h) = shown;
    let paper = match size {
        PageSize::Fit => {
            let k = (MAX_PAGE_PT / w.max(h)).min(1.0);
            let (w, h) = (w * k, h * k);
            return ((w, h), (0.0, 0.0, w, h));
        }
        PageSize::A4 => A4,
        PageSize::Letter => LETTER,
    };
    let landscape = match orientation {
        Orientation::Auto => w > h,
        Orientation::Portrait => false,
        Orientation::Landscape => true,
    };
    let (pw, ph) = if landscape { (paper.1, paper.0) } else { paper };
    let k = (pw / w).min(ph / h);
    let (iw, ih) = (w * k, h * k);
    ((pw, ph), ((pw - iw) / 2.0, (ph - ih) / 2.0, iw, ih))
}

/// The `cm` matrix drawing the image's unit square in the box (x, y, w, h)
/// (sizes as shown), turned or mirrored as its orientation says.
fn placement(orientation: u8, (x, y, w, h): (f64, f64, f64, f64)) -> [f64; 6] {
    match orientation {
        2 => [-w, 0.0, 0.0, h, x + w, y],
        3 => [-w, 0.0, 0.0, -h, x + w, y + h],
        4 => [w, 0.0, 0.0, -h, x, y + h],
        5 => [0.0, -h, -w, 0.0, x + w, y + h],
        6 => [0.0, -h, w, 0.0, x, y + h],
        7 => [0.0, h, w, 0.0, x, y],
        8 => [0.0, h, -w, 0.0, x + w, y],
        _ => [w, 0.0, 0.0, h, x, y],
    }
}

fn num(v: f64) -> String {
    let s = format!("{v:.4}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s.is_empty() || s == "-0" { "0".into() } else { s.to_string() }
}

fn flate(dict: lopdf::Dictionary, data: Vec<u8>) -> lopdf::Stream {
    let mut s = lopdf::Stream::new(dict, data);
    let _ = s.compress();
    s
}

/// Adds the image XObject for `p` to `doc`.
fn add_image(doc: &mut lopdf::Document, p: Picture) -> lopdf::ObjectId {
    use lopdf::{dictionary, Object};
    let mut dict = dictionary! {
        "Type" => "XObject", "Subtype" => "Image",
        "Width" => p.width as i64, "Height" => p.height as i64,
        "BitsPerComponent" => 8,
    };
    let gray_or_rgb = |c: u8| if c == 1 { "DeviceGray" } else { "DeviceRGB" };
    let stream = match p.pixels {
        Pixels::Jpeg { data, components, adobe } => {
            dict.set("ColorSpace", match components { 1 => "DeviceGray", 3 => "DeviceRGB", _ => "DeviceCMYK" });
            if components == 4 && adobe {
                // Adobe's CMYK JPEGs store the inks inverted.
                dict.set("Decode", vec![1.into(), 0.into(), 1.into(), 0.into(), 1.into(), 0.into(), 1.into(), 0.into()]);
            }
            dict.set("Filter", "DCTDecode");
            let mut s = lopdf::Stream::new(dict, data);
            s.allows_compression = false;
            s
        }
        Pixels::Raw { data, components, alpha } => {
            dict.set("ColorSpace", gray_or_rgb(components));
            if let Some(alpha) = alpha {
                let mask = flate(dictionary! {
                    "Type" => "XObject", "Subtype" => "Image",
                    "Width" => p.width as i64, "Height" => p.height as i64,
                    "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8,
                }, alpha);
                dict.set("SMask", doc.add_object(mask));
            }
            flate(dict, data)
        }
        Pixels::Bilevel(data) => {
            dict.set("ColorSpace", "DeviceGray");
            dict.set("BitsPerComponent", 1);
            flate(dict, data)
        }
        Pixels::Cmyk(data) => {
            dict.set("ColorSpace", "DeviceCMYK");
            flate(dict, data)
        }
        Pixels::Indexed { data, bits, palette } => {
            let hival = (palette.len() / 3).saturating_sub(1) as i64;
            dict.set("ColorSpace", vec![Object::Name(b"Indexed".to_vec()), Object::Name(b"DeviceRGB".to_vec()), hival.into(), Object::string_literal(palette)]);
            dict.set("BitsPerComponent", bits as i64);
            flate(dict, data)
        }
    };
    doc.add_object(stream)
}

/// Writes the images at `paths` to `out`, one page each (a page per TIFF page).
/// Returns the number of pages. `out` is written whole or not at all.
pub fn images_to_pdf(paths: &[&Path], out: &Path, size: PageSize, orientation: Orientation) -> Result<u32, String> {
    use lopdf::{dictionary, Document, Object};
    if paths.is_empty() {
        return Err("No image to put in the PDF".into());
    }
    let mut doc = Document::with_version("1.5");
    let pages_id = doc.new_object_id();
    let mut kids: Vec<Object> = Vec::new();
    for path in paths {
        for_each_picture(path, |picture| {
            let ((pw, ph), area) = layout(picture.shown_size(), size, orientation);
            let m = placement(picture.orientation, area);
            let image = add_image(&mut doc, picture);
            let ops = format!("q {} {} {} {} {} {} cm /Im0 Do Q", num(m[0]), num(m[1]), num(m[2]), num(m[3]), num(m[4]), num(m[5]));
            let content = doc.add_object(lopdf::Stream::new(dictionary! {}, ops.into_bytes()));
            let page = doc.add_object(dictionary! {
                "Type" => "Page", "Parent" => pages_id, "Contents" => content,
                "MediaBox" => vec![0.into(), 0.into(), Object::Real(pw as f32), Object::Real(ph as f32)],
                "Resources" => dictionary! { "XObject" => dictionary! { "Im0" => image } },
            });
            kids.push(page.into());
        })?;
    }
    let count = kids.len() as u32;
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => count as i64, "Kids" => kids }));
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog);
    // Staged next to the target, then moved over it: never half a file.
    let tmp = out.with_extension("pdf-rider-images.tmp");
    doc.save(&tmp).map_err(|e| { let _ = std::fs::remove_file(&tmp); e.to_string() })?;
    std::fs::rename(&tmp, out).map_err(|e| { let _ = std::fs::remove_file(&tmp); e.to_string() })?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{Document, Object, ObjectId};
    use std::path::PathBuf;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("pdf-rider-images-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn rgb(w: u32, h: u32, f: impl Fn(u32, u32) -> [u8; 3]) -> image::RgbImage {
        image::RgbImage::from_fn(w, h, |x, y| image::Rgb(f(x, y)))
    }

    fn jpeg(path: &Path, w: u32, h: u32) -> Vec<u8> {
        let mut data = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut data, 90)
            .encode(&rgb(w, h, |x, _| [x as u8, 100, 200]), w, h, image::ExtendedColorType::Rgb8)
            .unwrap();
        std::fs::write(path, &data).unwrap();
        data
    }

    /// A JPEG with an EXIF orientation (as cameras write it): APP1 inserted after SOI.
    fn jpeg_with_orientation(path: &Path, w: u32, h: u32, orientation: u16) {
        let plain = jpeg(path, w, h);
        let mut tiff = b"II*\0\x08\0\0\0\x01\0".to_vec(); // header, IFD at 8, one entry
        tiff.extend_from_slice(&0x0112u16.to_le_bytes()); // Orientation
        tiff.extend_from_slice(&3u16.to_le_bytes()); // SHORT
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&orientation.to_le_bytes());
        tiff.extend_from_slice(&[0, 0, 0, 0, 0, 0]); // value padding, no next IFD
        let mut app1 = b"Exif\0\0".to_vec();
        app1.extend_from_slice(&tiff);
        let mut out = plain[..2].to_vec();
        out.extend_from_slice(&[0xFF, 0xE1]);
        out.extend_from_slice(&((app1.len() + 2) as u16).to_be_bytes());
        out.extend_from_slice(&app1);
        out.extend_from_slice(&plain[2..]);
        std::fs::write(path, out).unwrap();
    }

    /// A PNG, with a pHYs chunk when `dpi` is given.
    fn png(path: &Path, img: image::DynamicImage, dpi: Option<f64>) {
        let mut data = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut data), image::ImageFormat::Png).unwrap();
        if let Some(dpi) = dpi {
            let ppm = (dpi / 0.0254).round() as u32;
            let mut body = b"pHYs".to_vec();
            body.extend_from_slice(&ppm.to_be_bytes());
            body.extend_from_slice(&ppm.to_be_bytes());
            body.push(1);
            let mut chunk = 9u32.to_be_bytes().to_vec();
            chunk.extend_from_slice(&body);
            chunk.extend_from_slice(&crc32(&body).to_be_bytes());
            // After IHDR (8-byte signature + 25-byte IHDR chunk).
            data.splice(33..33, chunk);
        }
        std::fs::write(path, data).unwrap();
    }

    fn crc32(bytes: &[u8]) -> u32 {
        let mut c = 0xFFFF_FFFFu32;
        for &b in bytes {
            c ^= b as u32;
            for _ in 0..8 { c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 }; }
        }
        !c
    }

    /// A multi-page TIFF: one gray page per size, at 200 dpi.
    fn tiff_pages(path: &Path, sizes: &[(u32, u32)]) {
        use tiff::encoder::{colortype, Rational, TiffEncoder};
        let mut f = std::fs::File::create(path).unwrap();
        let mut enc = TiffEncoder::new(&mut f).unwrap();
        for (i, &(w, h)) in sizes.iter().enumerate() {
            let mut img = enc.new_image::<colortype::Gray8>(w, h).unwrap();
            img.resolution(tiff::tags::ResolutionUnit::Inch, Rational { n: 200, d: 1 });
            let px = vec![(i * 60) as u8; (w * h) as usize];
            img.write_data(&px).unwrap();
        }
    }

    /// A bilevel TIFF (1 bit, uncompressed, WhiteIsZero as fax scanners write it): `ink` pixels black.
    fn bilevel_tiff(path: &Path, w: u32, h: u32, ink: impl Fn(u32, u32) -> bool) {
        let row = w.div_ceil(8) as usize;
        let mut px = vec![0u8; row * h as usize];
        for y in 0..h { for x in 0..w { if ink(x, y) { px[y as usize * row + (x / 8) as usize] |= 0x80 >> (x % 8); } } }
        let entries: Vec<(u16, u16, u32)> = vec![
            (256, 4, w), (257, 4, h), (258, 3, 1), (259, 3, 1), (262, 3, 0),
            (273, 4, 8 + 2 + 9 * 12 + 4), (277, 3, 1), (278, 4, h), (279, 4, px.len() as u32),
        ];
        let mut out = b"II*\0\x08\0\0\0".to_vec();
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        for (tag, ty, v) in entries {
            out.extend_from_slice(&tag.to_le_bytes());
            out.extend_from_slice(&ty.to_le_bytes());
            out.extend_from_slice(&1u32.to_le_bytes());
            if ty == 3 { out.extend_from_slice(&(v as u16).to_le_bytes()); out.extend_from_slice(&[0, 0]); } else { out.extend_from_slice(&v.to_le_bytes()); }
        }
        out.extend_from_slice(&[0, 0, 0, 0]);
        out.extend_from_slice(&px);
        std::fs::write(path, out).unwrap();
    }

    /// An uncompressed little-endian TIFF from its tags (type 3 SHORT or 4 LONG,
    /// any count) and its pixel bytes. Strip offsets are given relative to the
    /// pixel data: tag 273's values are moved to where the pixels land.
    fn raw_tiff(path: &Path, tags: &[(u16, u16, Vec<u32>)], px: &[u8]) {
        let ifd_len = 2 + tags.len() * 12 + 4;
        let size = |ty: u16, n: usize| if ty == 3 { 2 * n } else { 4 * n };
        let extra: usize = tags.iter().map(|(_, ty, v)| size(*ty, v.len())).filter(|&n| n > 4).sum();
        let px_at = (8 + ifd_len + extra) as u32;
        let mut out = b"II*\0\x08\0\0\0".to_vec();
        let mut values = Vec::new();
        out.extend_from_slice(&(tags.len() as u16).to_le_bytes());
        for (tag, ty, v) in tags {
            let v: Vec<u32> = if *tag == 273 { v.iter().map(|o| o + px_at).collect() } else { v.clone() };
            let mut bytes = Vec::new();
            for x in &v { if *ty == 3 { bytes.extend_from_slice(&(*x as u16).to_le_bytes()) } else { bytes.extend_from_slice(&x.to_le_bytes()) } }
            out.extend_from_slice(&tag.to_le_bytes());
            out.extend_from_slice(&ty.to_le_bytes());
            out.extend_from_slice(&(v.len() as u32).to_le_bytes());
            if bytes.len() <= 4 {
                bytes.resize(4, 0);
                out.extend_from_slice(&bytes);
            } else {
                out.extend_from_slice(&((8 + ifd_len + values.len()) as u32).to_le_bytes());
                values.extend_from_slice(&bytes);
            }
        }
        out.extend_from_slice(&[0, 0, 0, 0]);
        out.extend_from_slice(&values);
        out.extend_from_slice(px);
        std::fs::write(path, out).unwrap();
    }

    struct Page { media: [f64; 4], matrix: [f64; 6], image: lopdf::Stream, smask: Option<lopdf::Stream> }

    fn f(o: &Object) -> f64 { o.as_float().map(|v| v as f64).or_else(|_| o.as_i64().map(|v| v as f64)).unwrap() }

    fn pages(path: &Path) -> Vec<Page> {
        let doc = Document::load(path).unwrap();
        doc.get_pages().values().map(|&id: &ObjectId| {
            let page = doc.get_dictionary(id).unwrap();
            let mb = page.get(b"MediaBox").unwrap().as_array().unwrap();
            let media = [f(&mb[0]), f(&mb[1]), f(&mb[2]), f(&mb[3])];
            let content = doc.get_page_content(id).unwrap();
            let ops = lopdf::content::Content::decode(&content).unwrap().operations;
            let cm = ops.iter().find(|o| o.operator == "cm").expect("the image is placed with cm");
            let m: Vec<f64> = cm.operands.iter().map(f).collect();
            let (res, _) = doc.get_page_resources(id).unwrap();
            let xobjects = res.unwrap().get(b"XObject").unwrap().as_dict().unwrap();
            let (_, im) = xobjects.iter().next().unwrap();
            let image = doc.get_object(im.as_reference().unwrap()).unwrap().as_stream().unwrap().clone();
            let smask = image.dict.get(b"SMask").ok().map(|r| doc.get_object(r.as_reference().unwrap()).unwrap().as_stream().unwrap().clone());
            Page { media, matrix: [m[0], m[1], m[2], m[3], m[4], m[5]], image, smask }
        }).collect()
    }

    fn name(s: &lopdf::Stream, key: &[u8]) -> String {
        String::from_utf8_lossy(s.dict.get(key).unwrap().as_name().unwrap()).into_owned()
    }
    fn int(s: &lopdf::Stream, key: &[u8]) -> i64 { s.dict.get(key).unwrap().as_i64().unwrap() }
    /// The stream's bytes, decompressed when compressed (lopdf leaves tiny streams as they are).
    fn px(s: &lopdf::Stream) -> Vec<u8> { if s.dict.has(b"Filter") { s.decompressed_content().unwrap() } else { s.content.clone() } }

    /// Where the unit square's point (x, y) lands on the page.
    fn at(m: &[f64; 6], x: f64, y: f64) -> (f64, f64) { (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]) }

    fn close(a: f64, b: f64) -> bool { (a - b).abs() < 0.05 }

    #[test]
    fn a_jpeg_is_embedded_as_it_is_on_a_page_of_its_size() {
        let d = dir("jpeg");
        let data = jpeg(&d.join("photo.jpg"), 192, 96);
        let out = d.join("out.pdf");
        let n = images_to_pdf(&[&d.join("photo.jpg")], &out, PageSize::Fit, Orientation::Auto).unwrap();
        assert_eq!(n, 1);
        let p = &pages(&out)[0];
        assert_eq!(name(&p.image, b"Filter"), "DCTDecode");
        assert_eq!(p.image.content, data, "the JPEG is not decoded and encoded again");
        assert_eq!((int(&p.image, b"Width"), int(&p.image, b"Height")), (192, 96));
        assert_eq!(name(&p.image, b"ColorSpace"), "DeviceRGB");
        // No resolution recorded by the encoder's JFIF (aspect ratio only): 96 dpi.
        assert!(close(p.media[2], 144.0) && close(p.media[3], 72.0), "{:?}", p.media);
        assert!(close(p.matrix[0], 144.0) && close(p.matrix[3], 72.0), "{:?}", p.matrix);
    }

    #[test]
    fn a_fitted_page_takes_the_resolution_the_image_records() {
        let d = dir("dpi");
        png(&d.join("scan.png"), image::DynamicImage::ImageRgb8(rgb(400, 200, |_, _| [255, 255, 255])), Some(200.0));
        let out = d.join("out.pdf");
        images_to_pdf(&[&d.join("scan.png")], &out, PageSize::Fit, Orientation::Auto).unwrap();
        let p = &pages(&out)[0];
        assert!(close(p.media[2], 144.0) && close(p.media[3], 72.0), "400×200 px at 200 dpi is 2×1 inches: {:?}", p.media);
    }

    #[test]
    fn on_a4_the_image_fits_centred_and_auto_follows_its_shape() {
        let d = dir("a4");
        let wide = d.join("wide.png");
        png(&wide, image::DynamicImage::ImageRgb8(rgb(300, 100, |_, _| [0, 0, 0])), None);
        let out = d.join("out.pdf");
        images_to_pdf(&[&wide], &out, PageSize::A4, Orientation::Auto).unwrap();
        let p = &pages(&out)[0];
        assert!(close(p.media[2], 841.89) && close(p.media[3], 595.28), "landscape A4 for a wide image: {:?}", p.media);
        // Fits the width, centred vertically.
        assert!(close(p.matrix[0], 841.89) && close(p.matrix[3], 841.89 / 3.0), "{:?}", p.matrix);
        assert!(close(p.matrix[4], 0.0) && close(p.matrix[5], (595.28 - 841.89 / 3.0) / 2.0), "{:?}", p.matrix);

        images_to_pdf(&[&wide], &out, PageSize::A4, Orientation::Portrait).unwrap();
        let p = &pages(&out)[0];
        assert!(close(p.media[2], 595.28) && close(p.media[3], 841.89), "portrait asked: {:?}", p.media);
        assert!(close(p.matrix[0], 595.28) && close(p.matrix[3], 595.28 / 3.0), "{:?}", p.matrix);

        images_to_pdf(&[&wide], &out, PageSize::Letter, Orientation::Landscape).unwrap();
        let p = &pages(&out)[0];
        assert!(close(p.media[2], 792.0) && close(p.media[3], 612.0), "landscape Letter: {:?}", p.media);
    }

    #[test]
    fn a_multi_page_tiff_gives_one_page_per_tiff_page_in_order_with_the_others() {
        let d = dir("tiff");
        let tif = d.join("scans.tif");
        tiff_pages(&tif, &[(200, 400), (400, 200), (100, 100)]);
        assert_eq!(image_info(&tif).unwrap(), ImageInfo { pages: 3 });
        let jpg = d.join("cover.jpg");
        jpeg(&jpg, 50, 50);
        let out = d.join("out.pdf");
        let n = images_to_pdf(&[&jpg, &tif], &out, PageSize::Fit, Orientation::Auto).unwrap();
        assert_eq!(n, 4);
        let ps = pages(&out);
        assert_eq!(ps.len(), 4);
        assert_eq!(name(&ps[0].image, b"Filter"), "DCTDecode", "the JPEG first, as listed");
        let dims: Vec<(i64, i64)> = ps[1..].iter().map(|p| (int(&p.image, b"Width"), int(&p.image, b"Height"))).collect();
        assert_eq!(dims, vec![(200, 400), (400, 200), (100, 100)]);
        assert_eq!(name(&ps[1].image, b"ColorSpace"), "DeviceGray");
        assert!(close(ps[1].media[2], 72.0) && close(ps[1].media[3], 144.0), "200 dpi: {:?}", ps[1].media);
        let px = px(&ps[2].image);
        assert_eq!(px.len(), 400 * 200);
        assert!(px.iter().all(|&v| v == 60), "the second TIFF page's own pixels");
    }

    #[test]
    fn a_bilevel_scan_stays_one_bit_black_on_white() {
        let d = dir("bilevel");
        let tif = d.join("fax.tif");
        bilevel_tiff(&tif, 16, 2, |x, y| y == 0 && x < 8);
        let out = d.join("out.pdf");
        images_to_pdf(&[&tif], &out, PageSize::Fit, Orientation::Auto).unwrap();
        let p = &pages(&out)[0];
        assert_eq!(int(&p.image, b"BitsPerComponent"), 1);
        assert_eq!(name(&p.image, b"ColorSpace"), "DeviceGray");
        // DeviceGray 1 bit: 0 is black, 1 is white.
        assert_eq!(px(&p.image), vec![0x00, 0xFF, 0xFF, 0xFF]);
    }

    #[test]
    fn transparency_is_kept_as_a_soft_mask() {
        let d = dir("alpha");
        let img = image::RgbaImage::from_fn(4, 2, |x, _| image::Rgba([255, 0, 0, if x < 2 { 0 } else { 255 }]));
        png(&d.join("logo.png"), image::DynamicImage::ImageRgba8(img), None);
        let opaque = d.join("opaque.png");
        png(&opaque, image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(2, 2, image::Rgba([1, 2, 3, 255]))), None);
        let out = d.join("out.pdf");
        images_to_pdf(&[&d.join("logo.png"), &opaque], &out, PageSize::Fit, Orientation::Auto).unwrap();
        let ps = pages(&out);
        let mask = ps[0].smask.as_ref().expect("a soft mask for the transparent PNG");
        assert_eq!(px(mask), vec![0, 0, 255, 255, 0, 0, 255, 255]);
        assert_eq!(px(&ps[0].image).len(), 4 * 2 * 3);
        assert!(ps[1].smask.is_none(), "no mask when every pixel is opaque");
    }

    #[test]
    fn a_photo_turned_by_the_camera_is_shown_upright() {
        let d = dir("exif");
        let jpg = d.join("phone.jpg");
        // Stored 200×100, to be turned 90° clockwise to show (EXIF orientation 6).
        jpeg_with_orientation(&jpg, 200, 100, 6);
        let out = d.join("out.pdf");
        images_to_pdf(&[&jpg], &out, PageSize::Fit, Orientation::Auto).unwrap();
        let p = &pages(&out)[0];
        assert!(close(p.media[2], 75.0) && close(p.media[3], 150.0), "upright: 100×200 px at 96 dpi: {:?}", p.media);
        // The stored image's top-left corner (unit square 0,1) is shown top-right.
        let (x, y) = at(&p.matrix, 0.0, 1.0);
        assert!(close(x, 75.0) && close(y, 150.0), "top-left goes top-right: {x},{y}");
        // Its bottom-left corner (0,0) is shown top-left.
        let (x, y) = at(&p.matrix, 0.0, 0.0);
        assert!(close(x, 0.0) && close(y, 150.0), "bottom-left goes top-left: {x},{y}");
        // On A4 Auto, the upright image is portrait.
        images_to_pdf(&[&jpg], &out, PageSize::A4, Orientation::Auto).unwrap();
        assert!(close(pages(&out)[0].media[2], 595.28));
    }

    #[test]
    fn a_file_that_is_not_an_image_is_named_and_nothing_is_written() {
        let d = dir("bad");
        let bad = d.join("notes.txt");
        std::fs::write(&bad, b"hello").unwrap();
        let good = d.join("ok.jpg");
        jpeg(&good, 10, 10);
        let err = image_info(&bad).unwrap_err();
        assert!(err.starts_with("IMAGE_UNREADABLE:notes.txt"), "{err}");
        let out = d.join("out.pdf");
        let err = images_to_pdf(&[&good, &bad], &out, PageSize::Fit, Orientation::Auto).unwrap_err();
        assert!(err.starts_with("IMAGE_UNREADABLE:notes.txt"), "{err}");
        assert!(!out.exists());
        assert!(images_to_pdf(&[], &out, PageSize::Fit, Orientation::Auto).is_err(), "no image, no file");
        assert!(!out.exists());
    }

    #[test]
    fn a_ycbcr_tiff_is_turned_into_rgb() {
        // As scanners write JPEG-compressed TIFFs, the decoder hands back YCbCr samples.
        let d = dir("ycbcr");
        let tif = d.join("scan.tif");
        let samples = [76u8, 85, 255, 255, 128, 128]; // red, white
        raw_tiff(&tif, &[
            (256, 4, vec![2]), (257, 4, vec![1]), (258, 3, vec![8, 8, 8]), (259, 3, vec![1]), (262, 3, vec![6]),
            (273, 4, vec![0]), (277, 3, vec![3]), (278, 4, vec![1]), (279, 4, vec![6]), (530, 3, vec![1, 1]),
        ], &samples);
        let out = d.join("out.pdf");
        images_to_pdf(&[&tif], &out, PageSize::Fit, Orientation::Auto).unwrap();
        let p = &pages(&out)[0];
        assert_eq!(name(&p.image, b"ColorSpace"), "DeviceRGB");
        let rgb = px(&p.image);
        let near = |a: &[u8], b: [u8; 3]| a.iter().zip(b).all(|(&x, y)| (x as i32 - y as i32).abs() <= 2);
        assert!(near(&rgb[..3], [254, 0, 0]) && near(&rgb[3..6], [255, 255, 255]), "{rgb:?}");
    }

    #[test]
    fn a_planar_colour_tiff_is_refused_rather_than_written_broken() {
        // Only the first plane would be read: a stream a third of its size.
        let d = dir("planar");
        let tif = d.join("planar.tif");
        let samples = [255u8, 0, 0, 0, 0, 255]; // R plane, G plane, B plane of a 2×1 image
        raw_tiff(&tif, &[
            (256, 4, vec![2]), (257, 4, vec![1]), (258, 3, vec![8, 8, 8]), (259, 3, vec![1]), (262, 3, vec![2]),
            (273, 4, vec![0, 2, 4]), (277, 3, vec![3]), (278, 4, vec![1]), (279, 4, vec![2, 2, 2]), (284, 3, vec![2]),
        ], &samples);
        let out = d.join("out.pdf");
        match images_to_pdf(&[&tif], &out, PageSize::Fit, Orientation::Auto) {
            Ok(_) => {
                let p = &pages(&out)[0];
                assert_eq!(px(&p.image), vec![255, 0, 0, 0, 0, 255], "planes interleaved");
            }
            Err(e) => assert!(e.starts_with("IMAGE_UNREADABLE:planar.tif"), "{e}"),
        }
    }

    #[test]
    fn a_gray_tiff_with_alpha_keeps_its_transparency() {
        let d = dir("gray-alpha");
        let tif = d.join("ga.tif");
        let samples = [100u8, 255, 100, 0]; // opaque, transparent
        raw_tiff(&tif, &[
            (256, 4, vec![2]), (257, 4, vec![1]), (258, 3, vec![8, 8]), (259, 3, vec![1]), (262, 3, vec![1]),
            (273, 4, vec![0]), (277, 3, vec![2]), (278, 4, vec![1]), (279, 4, vec![4]), (338, 3, vec![2]),
        ], &samples);
        let out = d.join("out.pdf");
        images_to_pdf(&[&tif], &out, PageSize::Fit, Orientation::Auto).unwrap();
        let p = &pages(&out)[0];
        assert_eq!(name(&p.image, b"ColorSpace"), "DeviceGray");
        assert_eq!(px(&p.image), vec![100, 100]);
        assert_eq!(px(p.smask.as_ref().expect("an SMask")), vec![255, 0]);
    }

    #[test]
    fn a_tiff_claiming_an_enormous_size_is_refused_not_a_crash() {
        // A few bytes claiming 65535×65535 RGB 16-bit: about 25 GB if trusted.
        let d = dir("huge");
        let tif = d.join("huge.tif");
        raw_tiff(&tif, &[
            (256, 4, vec![65535]), (257, 4, vec![65535]), (258, 3, vec![16, 16, 16]), (259, 3, vec![1]), (262, 3, vec![2]),
            (273, 4, vec![0]), (277, 3, vec![3]), (278, 4, vec![65535]), (279, 4, vec![6]),
        ], &[0u8; 6]);
        let out = d.join("out.pdf");
        let err = images_to_pdf(&[&tif], &out, PageSize::Fit, Orientation::Auto).unwrap_err();
        assert!(err.starts_with("IMAGE_UNREADABLE:huge.tif"), "{err}");
        assert!(!out.exists());
    }

    #[test]
    fn a_jpeg_with_padding_between_its_segments_is_still_embedded() {
        // Some writers leave stray bytes between segments; viewers skip them.
        let d = dir("jpeg-pad");
        let jpg = d.join("padded.jpg");
        let mut data = jpeg(&jpg, 16, 8);
        // After the first segment (SOI, then a marker and its length).
        let after = 4 + u16::from_be_bytes([data[4], data[5]]) as usize;
        data.splice(after..after, [0x00, 0x00]);
        std::fs::write(&jpg, &data).unwrap();
        assert_eq!(image_info(&jpg).unwrap().pages, 1);
        let out = d.join("out.pdf");
        images_to_pdf(&[&jpg], &out, PageSize::Fit, Orientation::Auto).unwrap();
        assert_eq!(name(&pages(&out)[0].image, b"Filter"), "DCTDecode");
    }

    #[test]
    fn an_existing_file_is_replaced_whole() {
        let d = dir("replace");
        let out = d.join("out.pdf");
        std::fs::write(&out, b"old content").unwrap();
        let jpg = d.join("a.jpg");
        jpeg(&jpg, 10, 10);
        images_to_pdf(&[&jpg], &out, PageSize::Letter, Orientation::Auto).unwrap();
        assert_eq!(pages(&out).len(), 1);
        assert!(std::fs::read_dir(&d).unwrap().all(|e| !e.unwrap().file_name().to_string_lossy().contains("tmp")), "no temporary file left");
    }
}
