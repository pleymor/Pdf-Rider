//! Text recognition (OCR) with the engine built into Windows 10 and 11
//! (`Windows.Media.Ocr`). It runs on the PC, offline, in the languages
//! installed in Windows (Settings › Time & language › Language: a language
//! pack brings its OCR). Nothing is added to the app and nothing leaves the PC.
//!
//! The page arrives as an 8-bit grayscale image (rendered by pdf.js in the
//! window); the words come back with their boxes in the image's pixels.

use serde::Serialize;

/// A recognition language installed in Windows.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrLanguage {
    /// BCP-47 tag, e.g. "fr-FR".
    pub tag: String,
    /// The language's name in that language, e.g. "français".
    pub name: String,
}

/// A word and its box, in pixels of the image (origin top-left).
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrWordBox {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

/// A line of words, in reading order.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrLine {
    pub words: Vec<OcrWordBox>,
}

/// What the engine read on one image.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrResult {
    /// The language used (BCP-47 tag).
    pub language: String,
    pub lines: Vec<OcrLine>,
    /// The angle of the text, in degrees, when the engine measured one.
    pub angle: Option<f64>,
}

/// The engine refuses larger images (`OcrEngine.MaxImageDimension`).
pub const MAX_IMAGE_DIMENSION: u32 = 10_000;

/// Error text the frontend recognizes: no OCR language is installed in Windows.
pub const NO_LANGUAGE: &str = "OCR_NO_LANGUAGE";
/// Error text the frontend recognizes: OCR is not available (not Windows).
pub const UNAVAILABLE: &str = "OCR_UNAVAILABLE";

/// Checks an image before it reaches the engine.
pub fn check_image(len: usize, width: u32, height: u32) -> Result<(), String> {
    if width == 0 || height == 0 {
        return Err("The page image is empty.".into());
    }
    if width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION {
        return Err(format!("The page image is too large to read ({width} × {height} pixels, at most {MAX_IMAGE_DIMENSION})."));
    }
    if len != width as usize * height as usize {
        return Err(format!("The page image has {len} bytes, {width} × {height} expected."));
    }
    Ok(())
}

#[cfg(windows)]
mod engine {
    use super::*;
    use windows::core::HSTRING;
    use windows::Globalization::Language;
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Security::Cryptography::CryptographicBuffer;

    fn err(e: windows::core::Error) -> String {
        e.message().to_string()
    }

    /// Keeps the multithreaded apartment alive for the rest of the process.
    /// The engine's objects live in the implicit MTA, which lasts only while
    /// some thread is in it: when the last one leaves (the print driver
    /// enters and leaves COM on its own thread), it is torn down under them,
    /// an access violation.
    fn keep_mta() {
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| {
            // The cookie is never released: the apartment stays until exit.
            let _ = unsafe { windows::Win32::System::Com::CoIncrementMTAUsage() };
        });
    }

    pub fn languages() -> Result<Vec<OcrLanguage>, String> {
        keep_mta();
        let list = OcrEngine::AvailableRecognizerLanguages().map_err(err)?;
        let mut out = Vec::new();
        for lang in list {
            let tag = lang.LanguageTag().map_err(err)?.to_string();
            let name = lang
                .NativeName()
                .or_else(|_| lang.DisplayName())
                .map(|n| n.to_string())
                .unwrap_or_else(|_| tag.clone());
            out.push(OcrLanguage { tag, name });
        }
        Ok(out)
    }

    fn engine_for(language: Option<&str>) -> Result<OcrEngine, String> {
        if let Some(tag) = language.filter(|t| !t.is_empty()) {
            let lang = Language::CreateLanguage(&HSTRING::from(tag)).map_err(err)?;
            if OcrEngine::IsLanguageSupported(&lang).unwrap_or(false) {
                if let Ok(e) = OcrEngine::TryCreateFromLanguage(&lang) {
                    return Ok(e);
                }
            }
        }
        // The user's Windows languages, else the first one installed.
        if let Ok(e) = OcrEngine::TryCreateFromUserProfileLanguages() {
            return Ok(e);
        }
        let first = OcrEngine::AvailableRecognizerLanguages()
            .ok()
            .and_then(|l| l.into_iter().next())
            .ok_or_else(|| NO_LANGUAGE.to_string())?;
        OcrEngine::TryCreateFromLanguage(&first).map_err(|_| NO_LANGUAGE.to_string())
    }

    pub fn recognize(gray: &[u8], width: u32, height: u32, language: Option<&str>) -> Result<OcrResult, String> {
        check_image(gray.len(), width, height)?;
        keep_mta();
        let engine = engine_for(language)?;
        let buffer = CryptographicBuffer::CreateFromByteArray(gray).map_err(err)?;
        let bitmap = SoftwareBitmap::CreateCopyFromBuffer(&buffer, BitmapPixelFormat::Gray8, width as i32, height as i32)
            .map_err(err)?;
        let result = engine.RecognizeAsync(&bitmap).map_err(err)?.get().map_err(err)?;
        let mut lines = Vec::new();
        for line in result.Lines().map_err(err)? {
            let mut words = Vec::new();
            for word in line.Words().map_err(err)? {
                let r = word.BoundingRect().map_err(err)?;
                words.push(OcrWordBox { text: word.Text().map_err(err)?.to_string(), x: r.X, y: r.Y, w: r.Width, h: r.Height });
            }
            if !words.is_empty() {
                lines.push(OcrLine { words });
            }
        }
        let angle = result.TextAngle().ok().and_then(|a| a.Value().ok());
        let language = engine.RecognizerLanguage().and_then(|l| l.LanguageTag()).map(|t| t.to_string()).unwrap_or_default();
        Ok(OcrResult { language, lines, angle })
    }
}

#[cfg(not(windows))]
mod engine {
    use super::*;

    pub fn languages() -> Result<Vec<OcrLanguage>, String> {
        Ok(Vec::new())
    }

    pub fn recognize(gray: &[u8], width: u32, height: u32, _language: Option<&str>) -> Result<OcrResult, String> {
        check_image(gray.len(), width, height)?;
        Err(UNAVAILABLE.into())
    }
}

pub use engine::{languages, recognize};

#[cfg(all(test, windows))]
#[path = "ocr_accuracy_tests.rs"]
mod accuracy_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn images_the_engine_would_refuse_are_refused_first() {
        assert!(check_image(0, 0, 10).is_err());
        assert!(check_image(10_001 * 2, 10_001, 2).is_err());
        assert!(check_image(99, 10, 10).is_err());
        assert!(check_image(100, 10, 10).is_ok());
    }
}
