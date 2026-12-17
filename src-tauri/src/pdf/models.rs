use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub struct RgbColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl RgbColor {
    /// Normalize channel to 0.0–1.0 for PDF operators.
    pub fn r_f(&self) -> f64 { self.r as f64 / 255.0 }
    pub fn g_f(&self) -> f64 { self.g as f64 / 255.0 }
    pub fn b_f(&self) -> f64 { self.b as f64 / 255.0 }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub enum TextAlignment {
    Left,
    Center,
    Right,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct RectAnnotation {
    pub page: u32,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub color: RgbColor,
    pub stroke_width: f64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct CircleAnnotation {
    pub page: u32,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub color: RgbColor,
    pub stroke_width: f64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TextAnnotation {
    pub page: u32,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub content: String,
    pub color: RgbColor,
    pub font_size: f64,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub alignment: TextAlignment,
    /// See `SignatureAnnotation::rotation`; (x, y) is where the first line starts.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub rotation: i64,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SignatureAnnotation {
    pub page: u32,
    /// x, y, width, height: the box the signature fills, in PDF user space.
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// The page's rotation on screen (its /Rotate plus the view's) when the
    /// signature was placed, in degrees clockwise: it is drawn turned that
    /// much counter-clockwise in user space, so that it reads upright on the
    /// page shown at that rotation. 0 (absent in older files): upright in
    /// user space.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub rotation: i64,
    /// Base64-encoded PNG (no data: URI prefix): the image, or the preview of a vector signature.
    pub image_data: String,
    /// A drawn signature's vector geometry: written as paths instead of the image.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vector: Option<SignatureVector>,
}

/// Vector geometry of a drawn signature (see `SignatureVector` in
/// src/signature-ink.ts). Units: the signature box's width is 1, y grows
/// downwards from its top edge.
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SignatureVector {
    /// Smoothed strokes, sampled along the curve; a single point is a tap.
    pub paths: Vec<Vec<[f64; 2]>>,
    /// Half of the broad nib, as a vector.
    pub nib: [f64; 2],
    /// Hairline width.
    pub hairline: f64,
}

fn is_zero(v: &i64) -> bool { *v == 0 }

/// Cosine and sine of `deg` (counter-clockwise), exact for quarter turns.
pub fn rotation_cos_sin(deg: i64) -> (f64, f64) {
    match deg.rem_euclid(360) {
        0 => (1.0, 0.0),
        90 => (0.0, 1.0),
        180 => (-1.0, 0.0),
        270 => (0.0, -1.0),
        d => { let a = (d as f64).to_radians(); (a.cos(), a.sin()) }
    }
}

/// The kind of mark a text markup annotation puts on the text.
#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MarkupStyle {
    Highlight,
    Underline,
    Strikeout,
}

/// Highlight, underline or strike-through of text on the page. Saved as a
/// standard PDF text markup annotation (/Highlight, /Underline, /StrikeOut)
/// with its /QuadPoints, so other readers show it (see `pdf::markup`).
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MarkupAnnotation {
    pub page: u32,
    /// x, y, width, height: the box around all its quads, in PDF user space.
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub color: RgbColor,
    pub style: MarkupStyle,
    /// One quadrilateral per marked piece of a line, in PDF user space, in
    /// the order readers use for /QuadPoints: upper-left, upper-right,
    /// lower-left, lower-right corner (as the text reads).
    pub quads: Vec<[f64; 8]>,
}

/// A freehand drawing: strokes of a pen, mouse or finger. Saved as a
/// standard PDF /Ink annotation with its /InkList, so other readers show it
/// (see `pdf::ink`).
#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct InkAnnotation {
    pub page: u32,
    /// x, y, width, height: the box around all its points, in PDF user space.
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub color: RgbColor,
    /// Line width in points (at medium pressure, when the pen gave some).
    pub stroke_width: f64,
    /// One array per stroke: x0, y0, x1, y1… in PDF user space, as in /InkList.
    pub strokes: Vec<Vec<f64>>,
    /// The pen's pressure (0–1) at each point, one array per stroke; absent
    /// when the device gave none (mouse, finger).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pressures: Option<Vec<Vec<f64>>>,
    /// The pen's tip: absent for the round one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nib: Option<InkNib>,
}

/// A drawing's pen tip other than the round one.
#[derive(Debug, Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum InkNib {
    /// The signature's broad nib (see src/signature-ink.ts): thick across
    /// its edge, a hairline along it.
    Calligraphy,
}

/// A sticky note: a comment pinned to a spot on the page, shown as an icon
/// that opens to show it. Saved as a standard PDF /Text annotation, so other
/// readers show it; not printed (see `pdf::note`).
#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NoteAnnotation {
    pub page: u32,
    /// x, y, width, height: the icon's box (/Rect), in PDF user space.
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub color: RgbColor,
    /// The comment (/Contents).
    #[serde(default)]
    pub contents: String,
    /// Shown open (/Open).
    #[serde(default)]
    pub open: bool,
    /// A note another reader made: its object in the file, [number,
    /// generation]. Changed in place on save, taken off when deleted.
    #[serde(default, rename = "ref", skip_serializing_if = "Option::is_none")]
    pub source: Option<[u32; 2]>,
    /// Who wrote it (/T): read from other readers' notes, never written for
    /// PDF Rider's own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    /// When it last changed (/M), as an ISO 8601 date.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modified: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Annotation {
    Rect(RectAnnotation),
    Circle(CircleAnnotation),
    Text(TextAnnotation),
    Signature(SignatureAnnotation),
    Markup(MarkupAnnotation),
    Ink(InkAnnotation),
    Note(NoteAnnotation),
}

impl Annotation {
    pub fn page(&self) -> u32 {
        match self {
            Annotation::Rect(a) => a.page,
            Annotation::Circle(a) => a.page,
            Annotation::Text(a) => a.page,
            Annotation::Signature(a) => a.page,
            Annotation::Markup(a) => a.page,
            Annotation::Ink(a) => a.page,
            Annotation::Note(a) => a.page,
        }
    }

    pub fn set_page(&mut self, p: u32) {
        match self {
            Annotation::Rect(a) => a.page = p,
            Annotation::Circle(a) => a.page = p,
            Annotation::Text(a) => a.page = p,
            Annotation::Signature(a) => a.page = p,
            Annotation::Markup(a) => a.page = p,
            Annotation::Ink(a) => a.page = p,
            Annotation::Note(a) => a.page = p,
        }
    }
}
