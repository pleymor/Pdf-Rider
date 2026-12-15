//! OCR accuracy on synthetic scans, with Windows' own engine.
//!
//! Each fixture is drawn here, at 300 dpi, with a font of Windows (nothing is
//! committed: Arial, Times New Roman and Courier New ship with Windows), from a
//! known text; some are then "scanned": paper tone, uneven light, tilt, blur,
//! noise and dust. The character error rate (CER) of what the engine reads is
//! measured against the known text and must stay under each fixture's bound.
//!
//! Without an OCR language installed in Windows (some build servers), the
//! tests print why and pass, unless `PDF_RIDER_REQUIRE_OCR=1` is set.

use ab_glyph::{Font, FontVec, PxScale, ScaleFont};
use lopdf::dictionary;

use super::*;
use crate::pdf::ocr_text::{OcrPageText, OcrWord};

/// A gray page, 0 = black, 255 = white.
struct Page {
    w: u32,
    h: u32,
    px: Vec<u8>,
}

impl Page {
    fn new(w: u32, h: u32) -> Self {
        Page { w, h, px: vec![255; (w * h) as usize] }
    }

    /// Draws `text` with its baseline at `y`, from `x`, `size` pixels high (em).
    fn text(&mut self, font: &FontVec, size: f32, x: f32, y: f32, text: &str) {
        let scaled = font.as_scaled(PxScale::from(size));
        let mut caret = x;
        let mut prev = None;
        for c in text.chars() {
            let id = font.glyph_id(c);
            if let Some(p) = prev {
                caret += scaled.kern(p, id);
            }
            let glyph = id.with_scale_and_position(size, ab_glyph::point(caret, y));
            caret += scaled.h_advance(id);
            prev = Some(id);
            if let Some(g) = font.outline_glyph(glyph) {
                let b = g.px_bounds();
                g.draw(|gx, gy, cov| {
                    let px = b.min.x as i32 + gx as i32;
                    let py = b.min.y as i32 + gy as i32;
                    if px >= 0 && py >= 0 && (px as u32) < self.w && (py as u32) < self.h {
                        let i = (py as u32 * self.w + px as u32) as usize;
                        let v = self.px[i] as f32 * (1.0 - cov.min(1.0));
                        self.px[i] = v as u8;
                    }
                });
            }
        }
    }

    fn rect(&mut self, x0: u32, y0: u32, x1: u32, y1: u32, v: u8) {
        for y in y0..y1.min(self.h) {
            for x in x0..x1.min(self.w) {
                self.px[(y * self.w + x) as usize] = v;
            }
        }
    }
}

/// A small deterministic random generator (no dependency, same fixtures on every run).
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> f32 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((self.0 >> 33) as f32) / (1u64 << 31) as f32
    }
}

/// Turns a clean page into a scan: tilted by `angle` degrees, on yellowed
/// paper lit unevenly, slightly blurred, with grain and dust.
fn scan(page: &Page, angle: f32, seed: u64) -> Page {
    let (w, h) = (page.w, page.h);
    let mut out = Page::new(w, h);
    let (s, c) = angle.to_radians().sin_cos();
    let (cx, cy) = (w as f32 / 2.0, h as f32 / 2.0);
    // Rotate (bilinear), then paper and light.
    for y in 0..h {
        for x in 0..w {
            let (dx, dy) = (x as f32 - cx, y as f32 - cy);
            let sx = c * dx + s * dy + cx;
            let sy = -s * dx + c * dy + cy;
            let v = if sx >= 0.0 && sy >= 0.0 && sx < (w - 1) as f32 && sy < (h - 1) as f32 {
                let (x0, y0) = (sx as u32, sy as u32);
                let (fx, fy) = (sx - x0 as f32, sy - y0 as f32);
                let p = |xx: u32, yy: u32| page.px[(yy * w + xx) as usize] as f32;
                p(x0, y0) * (1.0 - fx) * (1.0 - fy) + p(x0 + 1, y0) * fx * (1.0 - fy)
                    + p(x0, y0 + 1) * (1.0 - fx) * fy + p(x0 + 1, y0 + 1) * fx * fy
            } else {
                255.0
            };
            let light = 0.86 + 0.10 * (x as f32 / w as f32) - 0.07 * (y as f32 / h as f32);
            out.px[(y * w + x) as usize] = (v * 0.90 * light).clamp(0.0, 255.0) as u8;
        }
    }
    // Blur (3×3 box).
    let src = out.px.clone();
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let mut sum = 0u32;
            for (ox, oy) in [(0, 0), (1, 0), (0, 1), (1, 1), (-1, 0), (0, -1), (-1, -1), (1, -1), (-1, 1)] {
                sum += src[((y as i32 + oy) as u32 * w + (x as i32 + ox) as u32) as usize] as u32;
            }
            out.px[(y * w + x) as usize] = (sum / 9) as u8;
        }
    }
    // Grain and dust.
    let mut rng = Rng(seed);
    for v in out.px.iter_mut() {
        let n = (rng.next() - 0.5) * 22.0;
        *v = (*v as f32 + n).clamp(0.0, 255.0) as u8;
    }
    for _ in 0..400 {
        let (x, y) = ((rng.next() * w as f32) as u32, (rng.next() * h as f32) as u32);
        let r = 1 + (rng.next() * 3.0) as u32;
        out.rect(x, y, x + r, y + r, 60);
    }
    out
}

fn windows_font(file: &str) -> FontVec {
    let dir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into());
    let bytes = std::fs::read(format!(r"{dir}\Fonts\{file}")).expect("a font that ships with Windows");
    FontVec::try_from_vec(bytes).unwrap()
}

/// An A4 page at 300 dpi with `lines` from the top margin, `size` px high,
/// `gap` px apart. Returns the page and its text.
fn letter(font: &FontVec, size: f32, gap: f32, lines: &[&str]) -> (Page, String) {
    let mut page = Page::new(2480, 3508);
    for (i, l) in lines.iter().enumerate() {
        page.text(font, size, 236.0, 300.0 + i as f32 * gap, l);
    }
    (page, lines.join("\n"))
}

const LETTER: &[&str] = &[
    "Madame, Monsieur,",
    "Suite à notre entretien du 3 décembre, je vous confirme la réservation",
    "de la salle des fêtes pour le samedi 18 janvier 2027, de 14 h à 23 h.",
    "Le montant de la location s'élève à 450,00 € TTC, dont un acompte",
    "de 135,00 € à régler avant le 20 décembre par chèque ou virement.",
    "Les clés vous seront remises la veille, à l'accueil de la mairie.",
    "Veuillez agréer, Madame, Monsieur, l'expression de nos salutations.",
];

const INVOICE: &[&str] = &[
    "FACTURE N° 2026-0417 du 14/12/2026",
    "Atelier Bérard & Fils, 12 rue des Écoles, 69002 Lyon",
    "Client : Mme Hélène Garçon, 8 avenue Jean-Jaurès, 75019 Paris",
    "Rénovation façade (enduit à la chaux)        2 450,00 €",
    "Peinture des volets, deux couches              513,00 €",
    "Déplacement et évacuation des gravats          120,00 €",
    "Total HT : 3 083,00 €   TVA 20 % : 616,60 €",
    "Total TTC : 3 699,60 €   Échéance : 13/01/2027",
    "IBAN : FR76 3000 6000 0112 3456 7890 189",
];

/// A filled form: labels and values in separate fields (3 spaces apart), as
/// the engine reads them (a label and its value may come out as two lines).
const FORM: &[&str] = &[
    "DEMANDE D'INSCRIPTION — ANNÉE SCOLAIRE 2026-2027",
    "Nom de l'élève :   DUPONT          Prénom :   Léa",
    "Date de naissance :   07/05/2015   Classe :   CM2",
    "Responsable légal :   M. François Dupont",
    "Téléphone :   06 12 34 56 78   Courriel :   f.dupont@exemple.fr",
    "Régime :   demi-pensionnaire   Allergies :   aucune",
];

fn normalize(s: &str) -> String {
    let s = s.replace('œ', "oe").replace('Œ', "OE").replace(['’', '‘'], "'").replace(['—', '–'], "-");
    s.lines().map(|l| l.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n")
}

/// Edit distance from `needle` to its best match anywhere in `hay`
/// (semi-global alignment: what surrounds the match in `hay` costs nothing).
fn best_match(needle: &str, hay: &str) -> usize {
    let h: Vec<char> = hay.chars().collect();
    let mut prev = vec![0usize; h.len() + 1];
    for (i, cn) in needle.chars().enumerate() {
        let mut cur = vec![i + 1];
        for (j, ch) in h.iter().enumerate() {
            cur.push((prev[j + 1] + 1).min(cur[j] + 1).min(prev[j] + usize::from(cn != *ch)));
        }
        prev = cur;
    }
    prev.into_iter().min().unwrap_or(0)
}

/// Character error rate of `read` against `expected`, in percent. The engine
/// may read the columns of a page in another order than the known text (a
/// label and its value as two lines): each run of the known text (a line, or
/// a column of it, where 2 spaces or more separate them) is matched to where
/// it is best read, and the errors there are counted.
fn cer(expected: &str, read: &str) -> f64 {
    let read = normalize(read);
    let (mut errors, mut total) = (0, 0);
    for line in expected.lines() {
        for run in line.split("  ").map(str::trim).filter(|r| !r.is_empty()) {
            let run = normalize(run);
            total += run.chars().count();
            errors += read.lines().map(|l| best_match(&run, l)).min().unwrap_or(run.chars().count());
        }
    }
    100.0 * errors as f64 / total.max(1) as f64
}

fn text_of(result: &OcrResult) -> String {
    result
        .lines
        .iter()
        .map(|l| l.words.iter().map(|w| w.text.as_str()).collect::<Vec<_>>().join(" "))
        .collect::<Vec<_>>()
        .join("\n")
}

/// The French engine, or None (and why) when it cannot run here.
fn french() -> Option<&'static str> {
    let langs = languages().unwrap_or_default();
    println!("OCR languages installed: {:?}", langs.iter().map(|l| &l.tag).collect::<Vec<_>>());
    if langs.iter().any(|l| l.tag.starts_with("fr")) {
        return Some("fr-FR");
    }
    let why = "no French OCR language installed in Windows (Settings › Time & language › Language)";
    if std::env::var("PDF_RIDER_REQUIRE_OCR").as_deref() == Ok("1") {
        panic!("{why}");
    }
    println!("skipped: {why}");
    None
}

fn measure(name: &str, page: &Page, expected: &str, max_cer: f64) -> OcrResult {
    let t = std::time::Instant::now();
    let result = recognize(&page.px, page.w, page.h, Some("fr-FR")).unwrap();
    let rate = cer(expected, &text_of(&result));
    println!("{name}: CER {rate:.2} % in {} ms\n{}\n", t.elapsed().as_millis(), text_of(&result));
    assert!(rate <= max_cer, "{name}: CER {rate:.2} % > {max_cer} %");
    result
}

#[test]
fn the_error_rate_counts_characters_not_reading_order() {
    assert_eq!(cer("Nom : Léa  Classe : CM2", "Classe : CM2\nNom : Léa"), 0.0);
    assert!((cer("abcd", "abXd") - 25.0).abs() < 1e-9);
    assert_eq!(cer("abcd", ""), 100.0);
}

#[test]
fn a_typed_letter_is_read_almost_perfectly() {
    if french().is_none() { return; }
    let (page, text) = letter(&windows_font("times.ttf"), 50.0, 75.0, LETTER);
    measure("letter (clean, Times 12 pt)", &page, &text, 1.0);
}

#[test]
fn a_scanned_invoice_is_read_with_few_errors() {
    if french().is_none() { return; }
    let (page, text) = letter(&windows_font("arial.ttf"), 42.0, 70.0, INVOICE);
    measure("invoice (scanned, Arial 10 pt, tilted 1.2°)", &scan(&page, 1.2, 7), &text, 4.0);
}

#[test]
fn a_scanned_form_is_read_with_few_errors() {
    if french().is_none() { return; }
    let (mut page, text) = letter(&windows_font("cour.ttf"), 46.0, 80.0, FORM);
    // Boxes around the fields, as on a printed form.
    for i in 1..FORM.len() as u32 {
        let y = 300 + i * 80 + 18;
        page.rect(236, y, 2250, y + 3, 90);
    }
    measure("form (scanned, Courier 11 pt, tilted -0.8°)", &scan(&page, -0.8, 11), &text, 12.0);
}

#[test]
fn the_words_read_become_searchable_text_in_the_pdf() {
    if french().is_none() { return; }
    let (page, _) = letter(&windows_font("arial.ttf"), 42.0, 70.0, INVOICE);
    let result = recognize(&page.px, page.w, page.h, Some("fr-FR")).unwrap();
    // Pixels at 300 dpi → points, origin bottom-left (what the frontend does with pdf.js).
    let k = 72.0 / 300.0;
    let words: Vec<OcrWord> = result
        .lines
        .iter()
        .flat_map(|l| l.words.iter())
        .map(|w| {
            let (x, y, ww, hh) = (w.x as f64 * k, w.y as f64 * k, w.w as f64 * k, w.h as f64 * k);
            let bottom = 842.0 - (y + hh);
            OcrWord { text: format!("{} ", w.text), x0: x, y0: bottom, x1: x + ww, y1: bottom, x2: x, y2: bottom + hh }
        })
        .collect();

    let mut doc = lopdf::Document::with_version("1.7");
    let pages_id = doc.new_object_id();
    let content = doc.add_object(lopdf::Stream::new(dictionary! {}, Vec::new()));
    let page_id = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages_id, "Contents" => content,
        "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
    });
    doc.objects.insert(pages_id, lopdf::Object::Dictionary(dictionary! { "Type" => "Pages", "Count" => 1, "Kids" => vec![page_id.into()] }));
    let cat = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", cat);
    let mut bytes = Vec::new();
    doc.save_to(&mut bytes).unwrap();
    let mut inc = lopdf::IncrementalDocument::create_from(bytes.clone(), lopdf::Document::load_mem(&bytes).unwrap());
    crate::pdf::ocr_text::add_text_layers(&mut inc, &[OcrPageText { page: 1, words }]).unwrap();
    let mut out = Vec::new();
    inc.save_to(&mut out).unwrap();
    let text = lopdf::Document::load_mem(&out).unwrap().extract_text(&[1]).unwrap();
    for needle in ["2026-0417", "Garçon", "3 699,60", "FR76"] {
        assert!(text.contains(needle), "{needle:?} not in {text:?}");
    }
}

// ── Cleaning up the scan ("Nettoyer le scan") ─────────────────────────────────

/// The page cleaned (straightened, white paper, specks out), in gray, and
/// what the app reads on it: the better of the cleaned and the straightened
/// page's readings (`best_reading`).
fn cleaned(page: &Page) -> (Page, f64, String) {
    let rgb: Vec<u8> = page.px.iter().flat_map(|&v| [v, v, v]).collect();
    let t = std::time::Instant::now();
    let c = crate::cleanup::clean(&rgb, page.w, page.h, 300.0, crate::cleanup::CleanMode::Gray).unwrap();
    println!("cleaned {}×{} in {} ms, turned {:.2}°", page.w, page.h, t.elapsed().as_millis(), c.angle);
    let a = read(&c.gray, page.w, page.h);
    (Page { w: page.w, h: page.h, px: c.gray }, c.angle, a)
}

fn read(px: &[u8], w: u32, h: u32) -> String {
    text_of(&recognize(px, w, h, Some("fr-FR")).unwrap())
}

fn rate(page: &Page, expected: &str) -> f64 {
    cer(expected, &read(&page.px, page.w, page.h))
}

/// The paper of a cleaned page is white: the share of pixels that are pure white.
fn white_share(page: &Page) -> f64 {
    page.px.iter().filter(|&&v| v == 255).count() as f64 / page.px.len() as f64
}

#[test]
fn a_cleaned_scan_is_read_at_least_as_well() {
    if french().is_none() { return; }
    let arial = windows_font("arial.ttf");
    let (invoice, invoice_text) = letter(&arial, 42.0, 70.0, INVOICE);
    let (mut form, form_text) = letter(&windows_font("cour.ttf"), 46.0, 80.0, FORM);
    for i in 1..FORM.len() as u32 {
        let y = 300 + i * 80 + 18;
        form.rect(236, y, 2250, y + 3, 90);
    }
    for (name, page, text, angle) in [("invoice", &invoice, &invoice_text, 1.2f32), ("form", &form, &form_text, -0.8)] {
        let scanned = scan(page, angle, 7);
        let before = rate(&scanned, text);
        let (clean, turned, best) = cleaned(&scanned);
        let after = cer(text, &best);
        if let Ok(dir) = std::env::var("PDF_RIDER_DUMP") {
            for (tag, p) in [("scanned", &scanned), ("cleaned", &clean)] {
                image::save_buffer(format!(r"{dir}\{name}-{tag}.png"), &p.px, p.w, p.h, image::ExtendedColorType::L8).unwrap();
            }
        }
        println!("{name}: CER {before:.2} % scanned, {after:.2} % cleaned; white paper {:.1} % → {:.1} %", 100.0 * white_share(&scanned), 100.0 * white_share(&clean));
        assert!(after <= before + 0.5, "{name}: cleaning made the OCR worse ({before:.2} % → {after:.2} %)");
        assert!((turned + angle as f64).abs() < 0.3, "{name}: tilted {angle}°, turned back {turned:.2}°");
        assert!(white_share(&clean) > 0.85, "{name}: the paper is white");
    }
}

#[test]
fn a_badly_tilted_scan_reads_better_once_straightened() {
    if french().is_none() { return; }
    let (page, text) = letter(&windows_font("arial.ttf"), 42.0, 70.0, INVOICE);
    let scanned = scan(&page, 3.5, 3);
    let before = rate(&scanned, &text);
    let (_, turned, best) = cleaned(&scanned);
    let after = cer(&text, &best);
    println!("tilted 3.5°: CER {before:.2} % scanned, {after:.2} % cleaned (turned {turned:.2}°)");
    assert!(after <= 4.0 && after <= before, "CER {before:.2} % → {after:.2} %");
}

