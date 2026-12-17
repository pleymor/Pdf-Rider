//! A copy of an image XObject with the pixels under the marks made black
//! (and transparent in its soft mask, unpainted in a stencil mask), so that
//! what they showed is no longer in the file. Samples (raw, Flate, LZW…, any
//! bit depth) and baseline JPEGs in gray or RGB can be edited; anything else
//! (JPEG 2000, JBIG2, CCITT, CMYK JPEGs, Lab…) cannot: `None`.

use std::io::Cursor;

use lopdf::{Dictionary, Document, Object, ObjectId, Stream};

use super::geom::Rect;

fn deref<'a>(doc: &'a Document, o: &'a Object) -> &'a Object {
    match o {
        Object::Reference(r) => doc.get_object(*r).unwrap_or(o),
        _ => o,
    }
}

fn int(doc: &Document, d: &Dictionary, key: &[u8]) -> Option<i64> {
    deref(doc, d.get(key).ok()?).as_i64().ok()
}

fn filters(doc: &Document, d: &Dictionary) -> Vec<Vec<u8>> {
    match d.get(b"Filter").ok().map(|o| deref(doc, o)) {
        Some(Object::Name(n)) => vec![n.clone()],
        Some(Object::Array(a)) => a.iter().filter_map(|o| deref(doc, o).as_name().ok().map(|n| n.to_vec())).collect(),
        _ => Vec::new(),
    }
}

/// Pixel rectangles (x0, y0, x1, y1; rows from the top) of `regions`, given
/// in the image's unit square (y up), on a `w` × `h` image: every pixel a
/// region touches.
fn pixel_boxes(regions: &[Rect], w: usize, h: usize) -> Vec<(usize, usize, usize, usize)> {
    regions
        .iter()
        .filter_map(|r| {
            let x0 = (r.x0 * w as f64).floor().clamp(0.0, w as f64) as usize;
            let x1 = (r.x1 * w as f64).ceil().clamp(0.0, w as f64) as usize;
            let y0 = ((1.0 - r.y1) * h as f64).floor().clamp(0.0, h as f64) as usize;
            let y1 = ((1.0 - r.y0) * h as f64).ceil().clamp(0.0, h as f64) as usize;
            (x1 > x0 && y1 > y0).then_some((x0, y0, x1, y1))
        })
        .collect()
}

/// What "black" (or "nothing") is in an image's samples: one value per component.
struct Samples {
    components: usize,
    bpc: usize,
    target: Vec<u32>,
}

/// The colour components of a colour space and the sample values of its
/// darkest colour (before /Decode). None for what is not handled.
fn colour_space(doc: &Document, cs: &Object, resources: &Dictionary) -> Option<(usize, Vec<f64>)> {
    colour_space_at(doc, cs, resources, 0)
}

/// `colour_space`, `depth` spaces down (a space based on itself is refused).
fn colour_space_at(doc: &Document, cs: &Object, resources: &Dictionary, depth: usize) -> Option<(usize, Vec<f64>)> {
    if depth > 4 {
        return None;
    }
    let cs = deref(doc, cs);
    let named = |n: &[u8]| -> Option<(usize, Vec<f64>)> {
        match n {
            b"DeviceGray" | b"G" | b"CalGray" => Some((1, vec![0.0])),
            b"DeviceRGB" | b"RGB" | b"CalRGB" => Some((3, vec![0.0, 0.0, 0.0])),
            b"DeviceCMYK" | b"CMYK" => Some((4, vec![0.0, 0.0, 0.0, 1.0])),
            _ => None,
        }
    };
    match cs {
        Object::Name(n) => named(n).or_else(|| {
            // A colour space named in the resources.
            let res = resources.get(b"ColorSpace").ok().map(|o| deref(doc, o))?.as_dict().ok()?;
            let o = res.get(n).ok()?.clone();
            if matches!(deref(doc, &o), Object::Name(m) if m == n) {
                return None;
            }
            colour_space_at(doc, &o, &Dictionary::new(), depth + 1)
        }),
        Object::Array(a) => {
            let family = deref(doc, a.first()?).as_name().ok()?;
            match family {
                b"CalGray" | b"CalRGB" | b"CalCMYK" => named(family),
                b"ICCBased" => {
                    let n = deref(doc, a.get(1)?).as_stream().ok()?.dict.get(b"N").ok()?.as_i64().ok()?;
                    match n {
                        1 => Some((1, vec![0.0])),
                        3 => Some((3, vec![0.0; 3])),
                        4 => Some((4, vec![0.0, 0.0, 0.0, 1.0])),
                        _ => None,
                    }
                }
                b"Indexed" | b"I" => {
                    // The darkest entry of the palette.
                    let (base_n, _) = colour_space_at(doc, a.get(1)?, resources, depth + 1)?;
                    let hival = deref(doc, a.get(2)?).as_i64().ok()?.max(0) as usize;
                    let table = match deref(doc, a.get(3)?) {
                        Object::String(s, _) => s.clone(),
                        Object::Stream(s) => s.decompressed_content().ok()?,
                        _ => return None,
                    };
                    let lum = |e: &[u8]| -> f64 {
                        match base_n {
                            1 => e[0] as f64,
                            3 => 0.3 * e[0] as f64 + 0.59 * e[1] as f64 + 0.11 * e[2] as f64,
                            _ => 255.0 * 4.0 - (e[0] as f64 + e[1] as f64 + e[2] as f64) * 0.3 - e[3] as f64,
                        }
                    };
                    let best = (0..=hival)
                        .filter(|i| (i + 1) * base_n <= table.len())
                        .min_by(|&x, &y| lum(&table[x * base_n..(x + 1) * base_n]).total_cmp(&lum(&table[y * base_n..(y + 1) * base_n])))?;
                    Some((1, vec![best as f64]))
                }
                // Full tint: the darkest the ink gets.
                b"Separation" => Some((1, vec![1.0])),
                b"DeviceN" => {
                    let n = deref(doc, a.get(1)?).as_array().ok()?.len();
                    Some((n, vec![1.0; n]))
                }
                _ => named(family),
            }
        }
        _ => None,
    }
}

fn set_samples(data: &mut [u8], w: usize, h: usize, s: &Samples, boxes: &[(usize, usize, usize, usize)]) -> Option<()> {
    let stride = w.checked_mul(s.components)?.checked_mul(s.bpc)?.div_ceil(8);
    if data.len() < stride.checked_mul(h)? {
        return None;
    }
    for &(x0, y0, x1, y1) in boxes {
        for y in y0..y1 {
            let row = &mut data[y * stride..(y + 1) * stride];
            for x in x0..x1 {
                for (k, &v) in s.target.iter().enumerate() {
                    let idx = x * s.components + k;
                    match s.bpc {
                        8 => row[idx] = v as u8,
                        16 => {
                            row[idx * 2] = (v >> 8) as u8;
                            row[idx * 2 + 1] = v as u8;
                        }
                        1 | 2 | 4 => {
                            let bit = idx * s.bpc;
                            let shift = 8 - s.bpc - (bit % 8);
                            let mask = (((1u32 << s.bpc) - 1) << shift) as u8;
                            row[bit / 8] = (row[bit / 8] & !mask) | (((v as u8) << shift) & mask);
                        }
                        _ => return None,
                    }
                }
            }
        }
    }
    Some(())
}

/// The sample values of `colour` (colour values in decoded space), given the
/// image's /Decode (or the default one).
fn encode(doc: &Document, d: &Dictionary, colour: &[f64], bpc: usize, indexed: bool) -> Option<Vec<u32>> {
    let max = ((1u64 << bpc) - 1) as f64;
    let decode: Vec<f64> = match d.get(b"Decode").ok().map(|o| deref(doc, o)) {
        Some(Object::Array(a)) => a.iter().filter_map(|o| match deref(doc, o) {
            Object::Integer(i) => Some(*i as f64),
            Object::Real(r) => Some(*r as f64),
            _ => None,
        }).collect(),
        _ => colour.iter().flat_map(|_| [0.0, if indexed { max } else { 1.0 }]).collect(),
    };
    if decode.len() < colour.len() * 2 {
        return None;
    }
    colour
        .iter()
        .enumerate()
        .map(|(k, &c)| {
            let (dmin, dmax) = (decode[2 * k], decode[2 * k + 1]);
            if (dmax - dmin).abs() < 1e-12 {
                return None;
            }
            Some(((c - dmin) / (dmax - dmin) * max).round().clamp(0.0, max) as u32)
        })
        .collect()
}

/// The edited copy of the image `id`. `regions`: the marks in its unit square.
pub fn black_out(doc: &mut Document, id: ObjectId, regions: &[Rect], resources: &Dictionary) -> Option<Stream> {
    black_out_at(doc, id, regions, resources, 0)
}

/// `black_out`, for an image (0) or its stencil mask (1).
fn black_out_at(doc: &mut Document, id: ObjectId, regions: &[Rect], resources: &Dictionary, depth: usize) -> Option<Stream> {
    if depth > 1 {
        return None;
    }
    let Object::Stream(src) = doc.get_object(id).ok()? else { return None };
    let src = src.clone();
    let mut dict = src.dict.clone();
    let w = int(doc, &dict, b"Width")?.max(0) as usize;
    let h = int(doc, &dict, b"Height")?.max(0) as usize;
    if w == 0 || h == 0 || w.checked_mul(h)? > 200_000_000 {
        return None;
    }
    let boxes = pixel_boxes(regions, w, h);
    let mask = matches!(dict.get(b"ImageMask").ok().map(|o| deref(doc, o)), Some(Object::Boolean(true)));
    let fl = filters(doc, &dict);

    let content = if fl.iter().any(|f| f == b"DCTDecode" || f == b"DCT") {
        if fl.len() != 1 || mask || dict.has(b"Decode") {
            return None;
        }
        let (n, _) = colour_space(doc, dict.get(b"ColorSpace").ok()?, resources)?;
        if n != 1 && n != 3 {
            return None; // CMYK JPEGs: their colours are not reliably decoded
        }
        black_out_jpeg(&src.content, &boxes)?
    } else {
        if fl.iter().any(|f| matches!(f.as_slice(), b"JPXDecode" | b"JBIG2Decode" | b"CCITTFaxDecode" | b"CCF")) {
            return None;
        }
        // TIFF predictor, or PNG predictors under 8 bits: not undone faithfully.
        let parms = dict.get(b"DecodeParms").ok().map(|o| deref(doc, o));
        let predictor = parms.and_then(|p| p.as_dict().ok()).and_then(|p| p.get(b"Predictor").ok()).and_then(|o| o.as_i64().ok()).unwrap_or(1);
        let mut data = if fl.is_empty() { src.content.clone() } else { src.decompressed_content().ok()? };
        let (components, bpc, target) = if mask {
            // Sample 0 paints with the default /Decode [0 1]: "not painted" is 1.
            let painted_is_one = matches!(dict.get(b"Decode").ok().map(|o| deref(doc, o)), Some(Object::Array(a)) if a.first().and_then(|o| o.as_i64().ok()) == Some(1));
            (1, 1, vec![if painted_is_one { 0 } else { 1 }])
        } else {
            let bpc = int(doc, &dict, b"BitsPerComponent")? as usize;
            let cs = dict.get(b"ColorSpace").ok()?.clone();
            let (n, colour) = colour_space(doc, &cs, resources)?;
            let indexed = matches!(deref(doc, &cs), Object::Array(a) if matches!(a.first().map(|o| deref(doc, o)), Some(Object::Name(n)) if n == b"Indexed" || n == b"I"));
            (n, bpc, encode(doc, &dict, &colour, bpc, indexed)?)
        };
        if predictor != 1 && (predictor < 10 || bpc < 8) {
            return None;
        }
        set_samples(&mut data, w, h, &Samples { components, bpc, target }, &boxes)?;
        for k in [b"Filter".as_slice(), b"DecodeParms"] {
            dict.remove(k);
        }
        data
    };

    for k in [b"Length".as_slice(), b"Alternates", b"OPI", b"Metadata", b"Interpolate"] {
        dict.remove(k);
    }
    // The soft mask and the stencil mask show the same shapes: edited too.
    if let Ok(Object::Reference(sm)) = dict.get(b"SMask") {
        let sm = *sm;
        let smask = black_out_mask(doc, sm, regions)?;
        dict.set("SMask", Object::Reference(doc.add_object(smask)));
    }
    if let Ok(Object::Reference(m)) = dict.get(b"Mask") {
        let m = *m;
        let stencil = black_out_at(doc, m, regions, resources, depth + 1)?;
        dict.set("Mask", Object::Reference(doc.add_object(stencil)));
    }
    let mut out = Stream::new(dict, content);
    if out.dict.get(b"Filter").is_err() {
        let _ = out.compress();
    }
    Some(out)
}

/// A soft mask (gray alpha) with the regions made transparent.
fn black_out_mask(doc: &mut Document, id: ObjectId, regions: &[Rect]) -> Option<Stream> {
    let Object::Stream(src) = doc.get_object(id).ok()? else { return None };
    let mut copy = src.clone();
    // An alpha of 0 under the marks: gray "black", through its own /Decode.
    copy.dict.set("ColorSpace", Object::Name(b"DeviceGray".to_vec()));
    // A mask has no mask of its own (one naming itself would never end).
    for k in [b"SMask".as_slice(), b"Mask"] {
        copy.dict.remove(k);
    }
    let tmp = doc.add_object(copy);
    let out = black_out(doc, tmp, regions, &Dictionary::new());
    doc.objects.remove(&tmp);
    out
}

fn black_out_jpeg(data: &[u8], boxes: &[(usize, usize, usize, usize)]) -> Option<Vec<u8>> {
    let img = image::load_from_memory_with_format(data, image::ImageFormat::Jpeg).ok()?;
    let mut out = Vec::new();
    match img {
        image::DynamicImage::ImageLuma8(mut g) => {
            for &(x0, y0, x1, y1) in boxes {
                for y in y0..y1.min(g.height() as usize) {
                    for x in x0..x1.min(g.width() as usize) {
                        g.put_pixel(x as u32, y as u32, image::Luma([0]));
                    }
                }
            }
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut Cursor::new(&mut out), 92).encode_image(&g).ok()?;
        }
        image::DynamicImage::ImageRgb8(mut c) => {
            for &(x0, y0, x1, y1) in boxes {
                for y in y0..y1.min(c.height() as usize) {
                    for x in x0..x1.min(c.width() as usize) {
                        c.put_pixel(x as u32, y as u32, image::Rgb([0, 0, 0]));
                    }
                }
            }
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut Cursor::new(&mut out), 92).encode_image(&c).ok()?;
        }
        _ => return None,
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::dictionary;

    fn img(doc: &mut Document, d: Dictionary, data: Vec<u8>) -> ObjectId {
        doc.add_object(Stream::new(d, data))
    }

    fn samples(s: &Stream) -> Vec<u8> {
        if s.dict.has(b"Filter") { s.decompressed_content().unwrap() } else { s.content.clone() }
    }

    #[test]
    fn bilevel_masks_and_indexed_images_are_edited_in_their_own_samples() {
        let mut doc = Document::with_version("1.7");
        // 16 × 2 one-bit gray, all white (1): the left half of both rows goes black.
        let id = img(&mut doc, dictionary! { "Width" => 16, "Height" => 2, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 1 }, vec![0xFF; 4]);
        let out = black_out(&mut doc, id, &[Rect::new(0.0, 0.0, 0.5, 1.0)], &Dictionary::new()).unwrap();
        assert_eq!(samples(&out), vec![0x00, 0xFF, 0x00, 0xFF]);

        // A stencil mask: the region becomes "not painted".
        let id = img(&mut doc, dictionary! { "Width" => 8, "Height" => 1, "ImageMask" => true }, vec![0x00]);
        let out = black_out(&mut doc, id, &[Rect::new(0.5, 0.0, 1.0, 1.0)], &Dictionary::new()).unwrap();
        assert_eq!(samples(&out), vec![0x0F]);

        // Indexed: the darkest palette entry (index 2 here).
        let cs = Object::Array(vec!["Indexed".into(), "DeviceRGB".into(), 2.into(), Object::String(vec![255, 255, 255, 200, 0, 0, 10, 10, 10], lopdf::StringFormat::Hexadecimal)]);
        let id = img(&mut doc, dictionary! { "Width" => 2, "Height" => 1, "ColorSpace" => cs, "BitsPerComponent" => 8 }, vec![0, 1]);
        let out = black_out(&mut doc, id, &[Rect::new(0.0, 0.0, 0.5, 1.0)], &Dictionary::new()).unwrap();
        assert_eq!(samples(&out), vec![2, 1]);

        // CMYK: full black ink; with an inverted /Decode, written the other way.
        let id = img(&mut doc, dictionary! { "Width" => 1, "Height" => 1, "ColorSpace" => "DeviceCMYK", "BitsPerComponent" => 8, "Decode" => vec![1.into(), 0.into(), 1.into(), 0.into(), 1.into(), 0.into(), 1.into(), 0.into()] }, vec![255, 255, 255, 255]);
        let out = black_out(&mut doc, id, &[Rect::new(0.0, 0.0, 1.0, 1.0)], &Dictionary::new()).unwrap();
        assert_eq!(samples(&out), vec![255, 255, 255, 0]);
    }

    #[test]
    fn the_soft_mask_loses_the_same_pixels() {
        let mut doc = Document::with_version("1.7");
        let sm = img(&mut doc, dictionary! { "Width" => 2, "Height" => 1, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8 }, vec![255, 255]);
        let id = img(&mut doc, dictionary! { "Width" => 2, "Height" => 1, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8, "SMask" => sm }, vec![200, 200]);
        let out = black_out(&mut doc, id, &[Rect::new(0.0, 0.0, 0.5, 1.0)], &Dictionary::new()).unwrap();
        let new_sm = out.dict.get(b"SMask").unwrap().as_reference().unwrap();
        assert_ne!(new_sm, sm);
        assert_eq!(samples(doc.get_object(new_sm).unwrap().as_stream().unwrap()), vec![0, 255]);
    }

    #[test]
    fn what_cannot_be_edited_says_so() {
        let mut doc = Document::with_version("1.7");
        for filter in ["JPXDecode", "JBIG2Decode", "CCITTFaxDecode"] {
            let id = img(&mut doc, dictionary! { "Width" => 8, "Height" => 8, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8, "Filter" => filter }, vec![0; 8]);
            assert!(black_out(&mut doc, id, &[Rect::new(0.0, 0.0, 0.5, 0.5)], &Dictionary::new()).is_none(), "{filter}");
        }
        let id = img(&mut doc, dictionary! { "Width" => 1, "Height" => 1, "ColorSpace" => "Lab", "BitsPerComponent" => 8 }, vec![0; 3]);
        assert!(black_out(&mut doc, id, &[Rect::new(0.0, 0.0, 1.0, 1.0)], &Dictionary::new()).is_none());
    }
}
