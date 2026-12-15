//! Cleaning up a scanned page while keeping its layout: straightened
//! (deskew), paper made white (background and uneven light removed), ink
//! darkened, specks of dust removed, the scanner's dark edges removed.
//! Stamps, logos and signatures are ink like the text: they are kept, in
//! their colour in the colour mode.
//!
//! Every size below is for a page read at 300 dpi and scales with `dpi`.

use serde::{Deserialize, Serialize};

/// The colours kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CleanMode {
    /// White paper, the ink in its colours (the default).
    Color,
    /// White paper, gray ink.
    Gray,
    /// Black and white only (smallest file).
    Bw,
}

impl CleanMode {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "color" => Some(Self::Color),
            "gray" => Some(Self::Gray),
            "bw" => Some(Self::Bw),
            _ => None,
        }
    }
}

/// A cleaned page.
pub struct Cleaned {
    pub width: u32,
    pub height: u32,
    /// RGB (colour mode) or one byte a pixel (gray and black and white: 0 or 255).
    pub pixels: Vec<u8>,
    pub mode: CleanMode,
    /// What the OCR engine reads: the cleaned page in gray, paper white and
    /// specks out, the ink as it was (no levels: darkening the ink thins light
    /// strokes and cost the engine colons and thin letters on a Courier form).
    pub gray: Vec<u8>,
    /// The angle the page was turned by to straighten it, in degrees.
    pub angle: f64,
    /// The resolution it was cleaned at.
    pub dpi: f64,
}

/// Below this, the page is left as it is (turning it would only blur it).
const MIN_DESKEW_DEG: f64 = 0.15;
/// Skews searched, in degrees.
const MAX_DESKEW_DEG: f64 = 5.0;
/// Ink once the paper is white (luminance 0..1).
const INK: f32 = 0.62;
/// Anti-aliased edges kept around the ink.
const EDGE: f32 = 0.92;
/// Levels: paper and show-through from HI up become white, ink at LO and below black.
const LO: f32 = 0.30;
const HI: f32 = 0.90;

fn lum(r: u8, g: u8, b: u8) -> f32 {
    (0.299 * r as f32 + 0.587 * g as f32 + 0.114 * b as f32) / 255.0
}

/// Turns point (x, y) by `deg` around (cx, cy) (y down: a positive angle turns clockwise on screen).
fn turn(x: f64, y: f64, cx: f64, cy: f64, sin: f64, cos: f64) -> (f64, f64) {
    let (dx, dy) = (x - cx, y - cy);
    (cx + dx * cos - dy * sin, cy + dx * sin + dy * cos)
}

/// Box average by `k` (the last partial blocks are dropped).
fn shrink(src: &[f32], w: usize, h: usize, k: usize) -> (Vec<f32>, usize, usize) {
    let (sw, sh) = ((w / k).max(1), (h / k).max(1));
    let mut out = vec![0f32; sw * sh];
    for sy in 0..sh {
        for sx in 0..sw {
            let mut s = 0f32;
            let mut n = 0f32;
            for y in sy * k..((sy + 1) * k).min(h) {
                for x in sx * k..((sx + 1) * k).min(w) {
                    s += src[y * w + x];
                    n += 1.0;
                }
            }
            out[sy * sw + sx] = if n > 0.0 { s / n } else { 1.0 };
        }
    }
    (out, sw, sh)
}

/// The angle (degrees) that makes the lines of text horizontal: the one whose
/// row profile of dark pixels is the most contrasted.
pub fn estimate_skew(gray: &[f32], w: usize, h: usize, dpi: f64) -> f64 {
    let k = ((4.0 * dpi / 300.0).round() as usize).max(1);
    let (small, sw, sh) = shrink(gray, w, h, k);
    let mut hist = [0u32; 256];
    for &v in &small {
        hist[(v.clamp(0.0, 1.0) * 255.0) as usize] += 1;
    }
    let (mut acc, mut median) = (0u32, 255usize);
    for (i, &c) in hist.iter().enumerate() {
        acc += c;
        if acc * 2 >= small.len() as u32 {
            median = i;
            break;
        }
    }
    let cut = median as f32 / 255.0 - 0.18;
    let dark: Vec<(f64, f64)> = (0..sh)
        .flat_map(|y| (0..sw).map(move |x| (x, y)))
        .filter(|&(x, y)| small[y * sw + x] < cut)
        .map(|(x, y)| (x as f64, y as f64))
        .collect();
    if dark.len() < 50 {
        return 0.0;
    }
    let (cx, cy) = (sw as f64 / 2.0, sh as f64 / 2.0);
    let rows = sh + sw; // room for turned rows
    let score = |deg: f64| -> f64 {
        let (sin, cos) = deg.to_radians().sin_cos();
        let mut prof = vec![0f64; rows];
        for &(x, y) in &dark {
            let (_, ty) = turn(x, y, cx, cy, sin, cos);
            let r = (ty + sw as f64 / 2.0).round();
            if r >= 0.0 && (r as usize) < rows {
                prof[r as usize] += 1.0;
            }
        }
        let mean = prof.iter().sum::<f64>() / rows as f64;
        prof.iter().map(|v| (v - mean) * (v - mean)).sum::<f64>()
    };
    let search = |from: f64, to: f64, step: f64| -> f64 {
        let (mut best, mut best_deg) = (f64::MIN, 0.0f64);
        let n = ((to - from) / step).round() as i64;
        for i in 0..=n {
            let deg = from + i as f64 * step;
            let s = score(deg);
            // Ties go to the smaller turn
            if s > best + 1e-9 || ((s - best).abs() <= 1e-9 && deg.abs() < best_deg.abs()) {
                best = s;
                best_deg = deg;
            }
        }
        best_deg
    };
    let coarse = search(-MAX_DESKEW_DEG, MAX_DESKEW_DEG, 0.1);
    search(coarse - 0.1, coarse + 0.1, 0.02)
}

/// Turns an image (`ch` channels) by `deg`, the corners filled with white.
fn rotate(src: &[u8], w: usize, h: usize, ch: usize, deg: f64) -> Vec<u8> {
    let (sin, cos) = (-deg).to_radians().sin_cos();
    let (cx, cy) = (w as f64 / 2.0, h as f64 / 2.0);
    let mut out = vec![255u8; src.len()];
    for y in 0..h {
        for x in 0..w {
            let (sx, sy) = turn(x as f64 + 0.5, y as f64 + 0.5, cx, cy, sin, cos);
            let (fx, fy) = (sx - 0.5, sy - 0.5);
            if fx < -0.5 || fy < -0.5 || fx > w as f64 - 0.5 || fy > h as f64 - 0.5 {
                continue;
            }
            let x0 = fx.floor().clamp(0.0, (w - 1) as f64) as usize;
            let y0 = fy.floor().clamp(0.0, (h - 1) as f64) as usize;
            let x1 = (x0 + 1).min(w - 1);
            let y1 = (y0 + 1).min(h - 1);
            let (ax, ay) = ((fx - x0 as f64).clamp(0.0, 1.0), (fy - y0 as f64).clamp(0.0, 1.0));
            for c in 0..ch {
                let p = |xx: usize, yy: usize| src[(yy * w + xx) * ch + c] as f64;
                let v = p(x0, y0) * (1.0 - ax) * (1.0 - ay) + p(x1, y0) * ax * (1.0 - ay) + p(x0, y1) * (1.0 - ax) * ay + p(x1, y1) * ax * ay;
                out[(y * w + x) * ch + c] = v.round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    out
}

/// Separable max filter (window `kx` × `ky`, odd).
fn max_filter(src: &[f32], w: usize, h: usize, kx: usize, ky: usize) -> Vec<f32> {
    let (rx, ry) = (kx / 2, ky / 2);
    let mut tmp = vec![0f32; src.len()];
    for y in 0..h {
        for x in 0..w {
            let mut m = f32::MIN;
            for xx in x.saturating_sub(rx)..=(x + rx).min(w - 1) {
                m = m.max(src[y * w + xx]);
            }
            tmp[y * w + x] = m;
        }
    }
    let mut out = vec![0f32; src.len()];
    for y in 0..h {
        for x in 0..w {
            let mut m = f32::MIN;
            for yy in y.saturating_sub(ry)..=(y + ry).min(h - 1) {
                m = m.max(tmp[yy * w + x]);
            }
            out[y * w + x] = m;
        }
    }
    out
}

fn gaussian(src: &[f32], w: usize, h: usize, sigma: f32) -> Vec<f32> {
    let r = (sigma * 3.0).ceil() as i64;
    let k: Vec<f32> = (-r..=r).map(|i| (-(i * i) as f32 / (2.0 * sigma * sigma)).exp()).collect();
    let pass = |src: &[f32], horizontal: bool| -> Vec<f32> {
        let mut out = vec![0f32; src.len()];
        for y in 0..h {
            for x in 0..w {
                let (mut s, mut n) = (0f32, 0f32);
                for (i, kv) in k.iter().enumerate() {
                    let d = i as i64 - r;
                    let (xx, yy) = if horizontal { (x as i64 + d, y as i64) } else { (x as i64, y as i64 + d) };
                    if xx >= 0 && yy >= 0 && (xx as usize) < w && (yy as usize) < h {
                        s += kv * src[yy as usize * w + xx as usize];
                        n += kv;
                    }
                }
                out[y * w + x] = s / n;
            }
        }
        out
    };
    let h1 = pass(src, true);
    pass(&h1, false)
}

/// The paper's colour at each pixel (one channel): the brightest values
/// around, smoothed, at a 16th of the resolution.
fn background(ch: &[f32], w: usize, h: usize, dpi: f64) -> Vec<f32> {
    let k = ((16.0 * dpi / 300.0).round() as usize).max(2);
    let (small, sw, sh) = shrink(ch, w, h, k);
    let mut small = gaussian(&max_filter(&small, sw, sh, 5, 5), sw, sh, 2.0);
    // A large area of ink (a filled logo, a stamp) is darker than any paper:
    // the background never goes below 70 % of the page's usual paper colour,
    // so such an area stays ink instead of turning white.
    let mut sorted = small.clone();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let floor = 0.7 * sorted[sorted.len() / 2];
    for v in &mut small {
        *v = v.max(floor);
    }
    // Back to full size, bilinear (block centres)
    let mut out = vec![0f32; w * h];
    for y in 0..h {
        let fy = ((y as f32 + 0.5) / k as f32 - 0.5).clamp(0.0, (sh - 1) as f32);
        let y0 = fy.floor() as usize;
        let y1 = (y0 + 1).min(sh - 1);
        let ay = fy - y0 as f32;
        for x in 0..w {
            let fx = ((x as f32 + 0.5) / k as f32 - 0.5).clamp(0.0, (sw - 1) as f32);
            let x0 = fx.floor() as usize;
            let x1 = (x0 + 1).min(sw - 1);
            let ax = fx - x0 as f32;
            let p = |xx: usize, yy: usize| small[yy * sw + xx];
            out[y * w + x] = p(x0, y0) * (1.0 - ax) * (1.0 - ay) + p(x1, y0) * ax * (1.0 - ay) + p(x0, y1) * (1.0 - ax) * ay + p(x1, y1) * ax * ay;
        }
    }
    out
}

fn levels(v: f32) -> f32 {
    ((v - LO) / (HI - LO)).clamp(0.0, 1.0)
}

/// Labels the connected dark pixels (4-neighbours). Returns the label of
/// each pixel (0: not ink) and, per label, its size and bounding box.
struct Components {
    labels: Vec<u32>,
    size: Vec<u32>,
    bbox: Vec<[usize; 4]>, // x0, y0, x1 (inclusive), y1
}

fn components(ink: &[bool], w: usize, h: usize) -> Components {
    let mut labels = vec![0u32; w * h];
    let mut size = vec![0u32];
    let mut bbox = vec![[0usize; 4]];
    let mut stack = Vec::new();
    for start in 0..w * h {
        if !ink[start] || labels[start] != 0 {
            continue;
        }
        let id = size.len() as u32;
        let mut n = 0u32;
        let mut b = [usize::MAX, usize::MAX, 0, 0];
        labels[start] = id;
        stack.push(start);
        while let Some(i) = stack.pop() {
            n += 1;
            let (x, y) = (i % w, i / w);
            b = [b[0].min(x), b[1].min(y), b[2].max(x), b[3].max(y)];
            let mut visit = |j: usize| {
                if ink[j] && labels[j] == 0 {
                    labels[j] = id;
                    stack.push(j);
                }
            };
            if x > 0 { visit(i - 1); }
            if x + 1 < w { visit(i + 1); }
            if y > 0 { visit(i - w); }
            if y + 1 < h { visit(i + w); }
        }
        size.push(n);
        bbox.push(b);
    }
    Components { labels, size, bbox }
}

/// Which ink stays: small specks far from any text go, and so do large dark
/// shapes touching the edge of the page (the scanner's lid, a shadow).
fn kept_ink(nl: &[f32], w: usize, h: usize, dpi: f64) -> Vec<bool> {
    let s = dpi / 300.0;
    let speck = ((80.0 * s * s).round() as u32).max(2);
    let edge_blob = (2000.0 * s * s).round() as u32;
    let margin = ((2.0 * s).round() as usize).max(1);
    let ink: Vec<bool> = nl.iter().map(|&v| v < INK).collect();
    let c = components(&ink, w, h);

    // Where large components are, at half resolution, widened by a box of
    // about 42 × 82 px (a line's height, two letters' width) at 300 dpi.
    let (hw, hh) = (w.div_ceil(2), h.div_ceil(2));
    let mut big = vec![0f32; hw * hh];
    for y in (0..h).step_by(2) {
        for x in (0..w).step_by(2) {
            let l = c.labels[y * w + x] as usize;
            if l != 0 && c.size[l] >= speck {
                big[(y / 2) * hw + x / 2] = 1.0;
            }
        }
    }
    let odd = |v: f64| ((v.round() as usize) | 1).max(3);
    let near = max_filter(&big, hw, hh, odd(41.0 * s), odd(21.0 * s));

    let n = c.size.len();
    let mut keep = vec![true; n];
    keep[0] = false;
    for (l, k) in keep.iter_mut().enumerate().skip(1) {
        let [x0, y0, x1, y1] = c.bbox[l];
        if c.size[l] < speck {
            let (cx, cy) = ((x0 + x1) / 4, (y0 + y1) / 4);
            if near[cy.min(hh - 1) * hw + cx.min(hw - 1)] == 0.0 {
                *k = false;
            }
        }
        let touches = x0 <= margin || y0 <= margin || x1 + margin >= w - 1 || y1 + margin >= h - 1;
        if touches && c.size[l] > edge_blob {
            *k = false;
        }
    }
    let mut kept: Vec<bool> = c.labels.iter().map(|&l| keep[l as usize]).collect();
    // Widen by 2 px (4-neighbours, twice) to keep the anti-aliased edges of the ink
    for _ in 0..((2.0 * s).round() as usize).max(1) {
        let prev = kept.clone();
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                if prev[i] { continue; }
                if (x > 0 && prev[i - 1]) || (x + 1 < w && prev[i + 1]) || (y > 0 && prev[i - w]) || (y + 1 < h && prev[i + w]) {
                    kept[i] = true;
                }
            }
        }
    }
    for (k, &v) in kept.iter_mut().zip(nl) {
        *k = *k && v < EDGE;
    }
    kept
}

/// Cleans an RGB page image (`width` × `height`, read at `dpi`).
pub fn clean(rgb: &[u8], width: u32, height: u32, dpi: f64, mode: CleanMode) -> Result<Cleaned, String> {
    let (w, h) = (width as usize, height as usize);
    if w < 16 || h < 16 || rgb.len() != w * h * 3 {
        return Err(format!("Expected a {width} × {height} RGB image, got {} bytes", rgb.len()));
    }
    // 1. Straighten
    let gray: Vec<f32> = (0..w * h).map(|i| lum(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2])).collect();
    let skew = estimate_skew(&gray, w, h, dpi);
    let (angle, img) = if skew.abs() >= MIN_DESKEW_DEG {
        (skew, rotate(rgb, w, h, 3, skew))
    } else {
        (0.0, rgb.to_vec())
    };

    // 2. Paper to white: each channel divided by its background
    let mut norm = vec![0f32; w * h * 3];
    for c in 0..3 {
        let ch: Vec<f32> = img.iter().skip(c).step_by(3).map(|&v| v as f32 / 255.0).collect();
        let bg = background(&ch, w, h, dpi);
        for i in 0..w * h {
            norm[i * 3 + c] = (ch[i] / bg[i].max(0.05)).clamp(0.0, 1.0);
        }
    }
    let nl: Vec<f32> = (0..w * h).map(|i| 0.299 * norm[i * 3] + 0.587 * norm[i * 3 + 1] + 0.114 * norm[i * 3 + 2]).collect();

    // 3. Specks and dark edges out
    let kept = kept_ink(&nl, w, h, dpi);

    // 4. The result, in the mode asked for
    let to8 = |v: f32| (v * 255.0).round() as u8;
    let pixels: Vec<u8> = match mode {
        CleanMode::Color => {
            let mut px = vec![255u8; w * h * 3];
            for i in (0..w * h).filter(|&i| kept[i]) {
                for c in 0..3 {
                    px[i * 3 + c] = to8(levels(norm[i * 3 + c]));
                }
            }
            px
        }
        CleanMode::Gray => (0..w * h).map(|i| if kept[i] { to8(levels(nl[i])) } else { 255 }).collect(),
        CleanMode::Bw => (0..w * h).map(|i| if kept[i] && nl[i] < INK { 0 } else { 255 }).collect(),
    };
    let gray = (0..w * h).map(|i| if kept[i] { to8(nl[i]) } else { 255 }).collect();
    Ok(Cleaned { width, height, pixels, mode, gray, angle, dpi })
}

/// How a cleaned page is stored, as a scanner does it ("mixed raster"): the
/// dark ink (text, lines, barcodes) as a 1-bit mask painted black, compressed
/// with CCITT G4 at the resolution the page was cleaned at, over a small JPEG
/// of what is not black ink (stamps, logos, coloured signatures, gray
/// shading), with the ink taken out of it. White paper is not stored. A JPEG
/// of a whole page of text is several times larger: every sharp letter edge
/// costs it dearly.
pub struct Layers {
    /// The ink mask (`width` × `height`, G4, black = ink), if there is ink.
    pub mask: Option<Vec<u8>>,
    pub width: u32,
    pub height: u32,
    /// What is not black ink, if anything.
    pub background: Option<Background>,
}

pub struct Background {
    /// JPEG.
    pub data: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub color: bool,
}

/// JPEG quality of the background (smooth once the text is out of it).
const JPEG_QUALITY: u8 = 75;
/// The background is stored no finer than this: it holds no text.
const BACKGROUND_MAX_DPI: f64 = 150.0;
/// Ink for the mask: luminance below this once cleaned (0..1).
const MASK_INK: f32 = 0.5;
/// Background left blank when its marks cover less than this share of it.
const BACKGROUND_SHARE: f64 = 0.0002;

/// A page whose coloured pixels are fewer than this share is stored in gray
/// even in colour mode: nothing would be lost, and the file is smaller. A
/// stamp, a logo or a signature in blue ink is well above it.
const COLOR_SHARE: f64 = 0.0002;
/// A pixel is coloured when its channels differ by more than this (0..255).
const CHROMA: u8 = 48;

fn chroma(r: u8, g: u8, b: u8) -> u8 {
    r.max(g).max(b) - r.min(g).min(b)
}

/// Whether a cleaned RGB page has colour worth keeping (more than scan noise).
pub fn has_colour(rgb: &[u8]) -> bool {
    let n = rgb.len() / 3;
    let coloured = (0..n).filter(|&i| chroma(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]) > CHROMA).count();
    coloured as f64 > n as f64 * COLOR_SHARE
}

/// The page split in layers at full size: the ink mask, and the background
/// (RGB or gray, the ink and its anti-aliased edge made white), if any.
struct Split {
    ink: Vec<bool>,
    background: Option<(Vec<u8>, bool)>,
}

fn split(c: &Cleaned) -> Split {
    let (w, h) = (c.width as usize, c.height as usize);
    let n = w * h;
    let px = &c.pixels;
    let rgb = c.mode == CleanMode::Color;
    let at = |i: usize| if rgb { (px[i * 3], px[i * 3 + 1], px[i * 3 + 2]) } else { (px[i], px[i], px[i]) };
    let ink: Vec<bool> = (0..n)
        .map(|i| {
            let (r, g, b) = at(i);
            // Coloured ink (a blue signature, a red stamp) stays in colour, in the background.
            lum(r, g, b) < MASK_INK && chroma(r, g, b) <= CHROMA
        })
        .collect();
    if c.mode == CleanMode::Bw {
        return Split { ink, background: None };
    }
    // The ink's soft edge goes white with it: left in the background, it
    // would draw a halo around every letter (and cost the JPEG what it saves).
    let r = ((c.dpi / 300.0).round() as usize).max(1);
    let near = dilate(&ink, w, h, r);
    let mut marks = 0usize;
    let mut bg = vec![255u8; if rgb { n * 3 } else { n }];
    for i in (0..n).filter(|&i| !near[i]) {
        let (r, g, b) = at(i);
        if lum(r, g, b) < 0.92 || chroma(r, g, b) > CHROMA {
            marks += 1;
        }
        if rgb {
            bg[i * 3..i * 3 + 3].copy_from_slice(&[r, g, b]);
        } else {
            bg[i] = r;
        }
    }
    if (marks as f64) <= n as f64 * BACKGROUND_SHARE {
        return Split { ink, background: None };
    }
    let color = rgb && has_colour(&bg);
    let bg = if rgb && !color { (0..n).map(|i| (lum(bg[i * 3], bg[i * 3 + 1], bg[i * 3 + 2]) * 255.0).round() as u8).collect() } else { bg };
    Split { ink, background: Some((bg, color)) }
}

/// `mask` widened by `r` pixels (square).
fn dilate(mask: &[bool], w: usize, h: usize, r: usize) -> Vec<bool> {
    let mut rows = vec![false; w * h];
    for y in 0..h {
        for x in (0..w).filter(|&x| mask[y * w + x]) {
            for xx in x.saturating_sub(r)..(x + r + 1).min(w) {
                rows[y * w + xx] = true;
            }
        }
    }
    let mut out = vec![false; w * h];
    for y in 0..h {
        for x in (0..w).filter(|&x| rows[y * w + x]) {
            for yy in y.saturating_sub(r)..(y + r + 1).min(h) {
                out[yy * w + x] = true;
            }
        }
    }
    out
}

/// A 1-bit mask (true = ink) compressed with CCITT G4 (black = ink).
pub fn g4(ink: &[bool], width: u32, height: u32) -> Vec<u8> {
    let w = width as usize;
    let mut enc = fax::encoder::Encoder::new(fax::VecWriter::new());
    for y in 0..height as usize {
        let line = ink[y * w..(y + 1) * w].iter().map(|&k| if k { fax::Color::Black } else { fax::Color::White });
        let _ = enc.encode_line(line, width as u16);
    }
    match enc.finish() {
        Ok(wr) => wr.finish(),
        Err(e) => match e {},
    }
}

/// The cleaned page in layers for the PDF. The background is stored at
/// `scale` (≤ 1) of the size the page was cleaned at, and no finer than
/// `BACKGROUND_MAX_DPI`; the ink mask at full size (G4 makes that cheap, and
/// keeps the text sharp).
pub fn encode(c: &Cleaned, scale: f64) -> Result<Layers, String> {
    if c.width > u16::MAX as u32 || c.height > u16::MAX as u32 {
        return Err("Page too large".into());
    }
    let Split { ink, background } = split(c);
    let mask = ink.iter().any(|&k| k).then(|| g4(&ink, c.width, c.height));
    let background = match background {
        None => None,
        Some((px, color)) => {
            let scale = scale.min(BACKGROUND_MAX_DPI / c.dpi).clamp(0.05, 1.0);
            let (w, h) = (((c.width as f64 * scale).round() as u32).max(1), ((c.height as f64 * scale).round() as u32).max(1));
            let px = if (w, h) == (c.width, c.height) {
                px
            } else if color {
                let img = image::RgbImage::from_raw(c.width, c.height, px).ok_or("bad image size")?;
                image::imageops::resize(&img, w, h, image::imageops::FilterType::Triangle).into_raw()
            } else {
                let img = image::GrayImage::from_raw(c.width, c.height, px).ok_or("bad image size")?;
                image::imageops::resize(&img, w, h, image::imageops::FilterType::Triangle).into_raw()
            };
            let mut data = Vec::new();
            let ty = if color { image::ExtendedColorType::Rgb8 } else { image::ExtendedColorType::L8 };
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut data, JPEG_QUALITY)
                .encode(&px, w, h, ty)
                .map_err(|e| e.to_string())?;
            Some(Background { data, width: w, height: h, color })
        }
    };
    Ok(Layers { mask, width: c.width, height: c.height, background })
}

/// A JPEG of the cleaned page as it will look in the file (the ink black over
/// the background), for the before / after preview.
pub fn preview_jpeg(c: &Cleaned) -> Result<Vec<u8>, String> {
    let Split { ink, background } = split(c);
    let n = (c.width * c.height) as usize;
    let mut rgb = vec![255u8; n * 3];
    if let Some((px, color)) = background {
        for i in 0..n {
            let p = if color { [px[i * 3], px[i * 3 + 1], px[i * 3 + 2]] } else { [px[i]; 3] };
            rgb[i * 3..i * 3 + 3].copy_from_slice(&p);
        }
    }
    for i in (0..n).filter(|&i| ink[i]) {
        rgb[i * 3..i * 3 + 3].copy_from_slice(&[0, 0, 0]);
    }
    let mut data = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut data, 85)
        .encode(&rgb, c.width, c.height, image::ExtendedColorType::Rgb8)
        .map_err(|e| e.to_string())?;
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A page at 100 dpi (827 × 1169): paper `paper`, lines of "text" (dark
    /// bars with gaps, like words), turned by `deg`, plus extras drawn by `more`.
    fn page(paper: impl Fn(usize, usize) -> [u8; 3], deg: f64, more: impl Fn(&mut Vec<u8>, usize, usize)) -> (Vec<u8>, usize, usize) {
        let (w, h) = (827usize, 1169usize);
        let mut img = vec![0u8; w * h * 3];
        for y in 0..h {
            for x in 0..w {
                img[(y * w + x) * 3..(y * w + x) * 3 + 3].copy_from_slice(&paper(x, y));
            }
        }
        for line in 0..20 {
            let y = 150 + line * 40;
            let mut x = 80;
            while x < 700 {
                let word = 30 + (line * 7 + x) % 50;
                for yy in y..y + 12 {
                    for xx in x..(x + word).min(740) {
                        img[(yy * w + xx) * 3..(yy * w + xx) * 3 + 3].copy_from_slice(&[25, 25, 30]);
                    }
                }
                x += word + 12;
            }
        }
        more(&mut img, w, h);
        let img = if deg != 0.0 { rotate(&img, w, h, 3, deg) } else { img };
        (img, w, h)
    }

    fn fill(img: &mut [u8], w: usize, x0: usize, y0: usize, x1: usize, y1: usize, c: [u8; 3]) {
        for y in y0..y1 {
            for x in x0..x1 {
                img[(y * w + x) * 3..(y * w + x) * 3 + 3].copy_from_slice(&c);
            }
        }
    }

    const PAPER: [u8; 3] = [236, 228, 205];

    #[test]
    fn a_turned_page_is_straightened() {
        for deg in [1.5, -2.2] {
            let (img, w, h) = page(|_, _| PAPER, deg, |_, _, _| {});
            let gray: Vec<f32> = img.chunks_exact(3).map(|p| lum(p[0], p[1], p[2])).collect();
            let est = estimate_skew(&gray, w, h, 100.0);
            assert!((est + deg).abs() < 0.15, "turned {deg}°, estimated {est}°");
            let c = clean(&img, w as u32, h as u32, 100.0, CleanMode::Gray).unwrap();
            let g: Vec<f32> = c.gray.iter().map(|&v| v as f32 / 255.0).collect();
            let after = estimate_skew(&g, w, h, 100.0);
            assert!(after.abs() < 0.15, "after cleaning: {after}°");
        }
    }

    #[test]
    fn a_straight_page_is_not_turned() {
        let (img, w, h) = page(|_, _| PAPER, 0.0, |_, _, _| {});
        let c = clean(&img, w as u32, h as u32, 100.0, CleanMode::Color).unwrap();
        assert_eq!(c.angle, 0.0);
    }

    #[test]
    fn the_paper_becomes_white_even_with_uneven_light_and_the_ink_stays_dark() {
        // Yellowed paper, darker towards the bottom right (a scanner's uneven light)
        let (img, w, h) = page(|x, y| {
            let d = ((x + y) as f32 / 2000.0 * 60.0) as u8;
            [236 - d, 228 - d, 205 - d]
        }, 0.0, |_, _, _| {});
        let c = clean(&img, w as u32, h as u32, 100.0, CleanMode::Color).unwrap();
        let (mut paper, mut white, mut ink, mut dark) = (0, 0, 0, 0);
        for i in 0..w * h {
            let src = lum(img[i * 3], img[i * 3 + 1], img[i * 3 + 2]);
            if src > 0.5 {
                paper += 1;
                if c.pixels[i * 3..i * 3 + 3] == [255, 255, 255] { white += 1; }
            } else {
                ink += 1;
                if c.gray[i] < 40 { dark += 1; }
            }
        }
        assert!(white as f64 / paper as f64 > 0.995, "white paper: {white}/{paper}");
        assert!(dark as f64 / ink as f64 > 0.95, "dark ink: {dark}/{ink}");
    }

    #[test]
    fn specks_go_but_punctuation_and_stamps_stay_in_their_colour() {
        let (img, w, h) = page(|_, _| PAPER, 0.0, |img, w, _| {
            // Dust far from the text, in the bottom margin
            for (x, y) in [(100, 1050), (400, 1100), (700, 1080), (300, 1130)] {
                fill(img, w, x, y, x + 2, y + 2, [40, 40, 40]);
            }
            // A full stop right after a word
            fill(img, w, 80 + 40, 150 + 9, 80 + 43, 150 + 12, [25, 25, 30]);
            // A red stamp, filled
            fill(img, w, 500, 980, 640, 1060, [200, 30, 40]);
            // A black logo, filled
            fill(img, w, 680, 980, 760, 1060, [20, 20, 20]);
        });
        let c = clean(&img, w as u32, h as u32, 100.0, CleanMode::Color).unwrap();
        let px = |x: usize, y: usize| &c.pixels[(y * w + x) * 3..(y * w + x) * 3 + 3];
        for (x, y) in [(100, 1050), (400, 1100), (700, 1080), (300, 1130)] {
            assert_eq!(px(x, y), [255, 255, 255], "speck at {x},{y}");
        }
        assert!(px(121, 160)[0] < 60, "the full stop is kept: {:?}", px(121, 160));
        let red = px(570, 1020);
        assert!(red[0] > 150 && red[1] < 40 && red[2] < 60, "the stamp stays red, filled: {red:?}");
        assert!(px(720, 1020)[0] < 40, "the logo stays black, filled: {:?}", px(720, 1020));

        let g = clean(&img, w as u32, h as u32, 100.0, CleanMode::Gray).unwrap();
        let v = g.pixels[1020 * w + 570];
        assert!(v < 200 && v > 0, "gray mode: the stamp is gray ({v})");
        let b = clean(&img, w as u32, h as u32, 100.0, CleanMode::Bw).unwrap();
        assert!(b.pixels.iter().all(|&v| v == 0 || v == 255));
    }

    #[test]
    fn the_scanners_dark_edge_goes() {
        let (img, w, h) = page(|_, _| PAPER, 0.0, |img, w, h| {
            fill(img, w, 0, 0, 25, h, [30, 30, 30]); // the lid's shadow along the left edge
        });
        let c = clean(&img, w as u32, h as u32, 100.0, CleanMode::Gray).unwrap();
        let dark = (0..h).filter(|&y| c.pixels[y * w + 10] < 128).count();
        assert_eq!(dark, 0, "dark pixels left in the edge");
        // The text next to it is still there
        assert!(c.pixels[155 * w + 90] < 60);
    }

    #[test]
    fn the_layout_is_kept() {
        let (img, w, h) = page(|_, _| PAPER, 0.0, |_, _, _| {});
        let c = clean(&img, w as u32, h as u32, 100.0, CleanMode::Bw).unwrap();
        let mut differ = 0;
        for i in 0..w * h {
            let src = lum(img[i * 3], img[i * 3 + 1], img[i * 3 + 2]) < 0.5;
            let out = c.pixels[i] == 0;
            if src != out { differ += 1; }
        }
        assert!(differ < w * h / 1000, "{differ} pixels moved");
    }

    fn unpack(data: &[u8], w: u32, h: u32) -> Vec<bool> {
        let mut out = Vec::new();
        fax::decoder::decode_g4(data.iter().copied(), w as u16, Some(h as u16), |tr| {
            out.extend(fax::decoder::pels(tr, w as u16).map(|c| c == fax::Color::Black));
        });
        out
    }

    #[test]
    fn the_ink_mask_reads_back_as_it_was() {
        let (w, h) = (37u32, 5u32);
        let ink: Vec<bool> = (0..w * h).map(|i| (i * 7 + i / 3) % 5 == 0).collect();
        assert_eq!(unpack(&g4(&ink, w, h), w, h), ink);
        let c = Cleaned { width: 10, height: 2, pixels: vec![255, 0, 255, 255, 255, 255, 255, 255, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255], mode: CleanMode::Bw, gray: vec![], angle: 0.0, dpi: 300.0 };
        let l = encode(&c, 1.0).unwrap();
        assert!(l.background.is_none(), "black and white: the mask only");
        let back = unpack(&l.mask.unwrap(), 10, 2);
        assert_eq!(back, c.pixels.iter().map(|&v| v == 0).collect::<Vec<_>>());
    }

    #[test]
    fn a_page_of_black_text_is_only_its_mask_in_every_mode() {
        let (img, w, h) = page(|_, _| PAPER, 0.0, |_, _, _| {});
        for mode in [CleanMode::Color, CleanMode::Gray, CleanMode::Bw] {
            let c = clean(&img, w as u32, h as u32, 100.0, mode).unwrap();
            let l = encode(&c, 1.0).unwrap();
            assert!(l.mask.is_some() && l.background.is_none(), "{mode:?}: paper is not stored");
            let ink = unpack(l.mask.as_ref().unwrap(), l.width, l.height);
            // The first word of the first line is ink, the margin is not
            assert!(ink[155 * w + 90] && !ink[50 * w + 50]);
        }
    }

    #[test]
    fn a_red_stamp_and_gray_shading_stay_in_the_background_not_in_the_mask() {
        let (img, w, h) = page(|_, _| PAPER, 0.0, |img, w, _| {
            for y in 1000..1060 { for x in 500..620 { img[(y * w + x) * 3..(y * w + x) * 3 + 3].copy_from_slice(&[200, 30, 40]); } }
            for y in 1000..1060 { for x in 100..300 { img[(y * w + x) * 3..(y * w + x) * 3 + 3].copy_from_slice(&[190, 190, 190]); } }
        });
        let c = clean(&img, w as u32, h as u32, 100.0, CleanMode::Color).unwrap();
        let l = encode(&c, 1.0).unwrap();
        let bg = l.background.as_ref().expect("a background");
        assert!(bg.color, "the stamp keeps the page's background in colour");
        let ink = unpack(l.mask.as_ref().unwrap(), l.width, l.height);
        assert!(!ink[1030 * w + 560], "the red stamp is not painted black");
        assert!(!ink[1030 * w + 200], "the gray shading is not painted black");
        assert!(ink[155 * w + 90], "the text is in the mask");
        let gray = clean(&img, w as u32, h as u32, 100.0, CleanMode::Gray).unwrap();
        let gl = encode(&gray, 1.0).unwrap();
        assert!(!matches!(&gl.background, Some(b) if b.color), "gray mode stores no colour");
        let gink = unpack(gl.mask.as_ref().unwrap(), gl.width, gl.height);
        assert!(gink[1030 * w + 560] || gl.background.is_some(), "in gray the stamp is kept, dark");
    }

    #[test]
    fn the_background_is_stored_coarser_and_the_mask_at_full_size() {
        let (img, w, h) = page(|_, _| PAPER, 0.0, |img, w, _| {
            for y in 1000..1060 { for x in 500..620 { img[(y * w + x) * 3..(y * w + x) * 3 + 3].copy_from_slice(&[200, 30, 40]); } }
        });
        // Cleaned at 300 dpi (the page is drawn at 100: fine for sizes)
        let c = clean(&img, w as u32, h as u32, 300.0, CleanMode::Color).unwrap();
        let l = encode(&c, 1.0).unwrap();
        let bg = l.background.unwrap();
        assert_eq!((l.width, l.height), (w as u32, h as u32));
        assert_eq!((bg.width, bg.height), ((w as f64 / 2.0).round() as u32, (h as f64 / 2.0).round() as u32), "150 dpi at most");
    }

    #[test]
    fn layers_are_several_times_smaller_than_a_jpeg_of_the_page() {
        let (img, w, h) = page(|x, y| [236 - ((x * 7 + y * 13) % 9) as u8, 230, 214], 0.0, |img, w, _| {
            for y in 1000..1060 { for x in 500..620 { img[(y * w + x) * 3..(y * w + x) * 3 + 3].copy_from_slice(&[200, 30, 40]); } }
        });
        let c = clean(&img, w as u32, h as u32, 100.0, CleanMode::Color).unwrap();
        let l = encode(&c, 1.0).unwrap();
        let layers = l.mask.as_ref().map_or(0, Vec::len) + l.background.as_ref().map_or(0, |b| b.data.len());
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 80)
            .encode(&c.pixels, c.width, c.height, image::ExtendedColorType::Rgb8)
            .unwrap();
        println!("layers {layers} bytes, one JPEG {} bytes", jpeg.len());
        assert!(layers * 3 < jpeg.len(), "layers {layers} vs JPEG {}", jpeg.len());
    }

    #[test]
    fn a_wrong_buffer_is_refused() {
        assert!(clean(&[0; 10], 10, 10, 300.0, CleanMode::Color).is_err());
    }
}
