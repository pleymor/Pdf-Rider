import type { SignatureVector } from "./signature-ink";
// PDF points are 1/72 inch; CSS pixels are 1/96 inch.
// Multiplying the pdf.js scale by this factor makes "100%" match actual size.
export const CSS_UNITS = 96 / 72;

// ── Colour ────────────────────────────────────────────────────────────────────

export interface RgbColor {
  r: number; // 0–255
  g: number;
  b: number;
}

export function hexToRgb(hex: string): RgbColor {
  const n = parseInt(hex.replace("#", ""), 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

export function rgbToHex(c: RgbColor): string {
  return (
    "#" +
    [c.r, c.g, c.b]
      .map((v) => v.toString(16).padStart(2, "0"))
      .join("")
  );
}

export function rgbToCss(c: RgbColor): string {
  return `rgb(${c.r},${c.g},${c.b})`;
}

// ── Annotations ───────────────────────────────────────────────────────────────

interface BaseAnnotation {
  /** 1-indexed page number */
  page: number;
  /** Left edge in PDF points (bottom-left origin) */
  x: number;
  /** Bottom edge in PDF points */
  y: number;
}

export interface RectAnnotation extends BaseAnnotation {
  kind: "rect";
  width: number;
  height: number;
  color: RgbColor;
  strokeWidth: number;
}

export interface CircleAnnotation extends BaseAnnotation {
  kind: "circle";
  width: number;
  height: number;
  color: RgbColor;
  strokeWidth: number;
}

export type TextAlignmentValue = "left" | "center" | "right";

export interface TextAnnotation extends BaseAnnotation {
  kind: "text";
  /** Bounding box width in PDF points (used for alignment and word-wrap) */
  width: number;
  content: string;
  color: RgbColor;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  alignment: TextAlignmentValue;
  /** See SignatureAnnotation.rotation; (x, y) is where the first line starts. */
  rotation?: number;
}

export interface SignatureAnnotation extends BaseAnnotation {
  kind: "signature";
  /** x, y, width, height: the box the signature fills, in PDF user space (turned with it). */
  width: number;
  height: number;
  /**
   * The page's rotation on screen (its /Rotate plus the view's) when it was
   * placed, in degrees clockwise: the signature reads upright when the page
   * is shown at that rotation, and turns with the page otherwise. 0 (or
   * absent): upright in user space.
   */
  rotation?: number;
  /** Base64-encoded PNG (no data: URI prefix): the image, or the preview of a vector signature. */
  imageData: string;
  /** A drawn signature's vector geometry: drawn (and saved into the PDF) as paths, sharp at any size. */
  vector?: SignatureVector;
}

/** The mark a text markup annotation puts on the text. */
export type MarkupStyle = "highlight" | "underline" | "strikeout";

/**
 * One marked piece of a line, in PDF user space, in the order of PDF
 * /QuadPoints: upper-left, upper-right, lower-left, lower-right corner (x, y
 * each), as the text reads.
 */
export type Quad = [number, number, number, number, number, number, number, number];

/**
 * Highlight, underline or strike-through of the page's own text. Saved as a
 * standard PDF text markup annotation, so other readers show it.
 */
export interface MarkupAnnotation extends BaseAnnotation {
  kind: "markup";
  style: MarkupStyle;
  /** x, y, width, height: the box around all the quads. */
  width: number;
  height: number;
  color: RgbColor;
  quads: Quad[];
}

/**
 * A freehand drawing: the strokes of a pen, a mouse or a finger. Saved as a
 * standard PDF /Ink annotation, so other readers show it.
 */
export interface InkAnnotation extends BaseAnnotation {
  kind: "ink";
  /** x, y, width, height: the box around all its points. */
  width: number;
  height: number;
  color: RgbColor;
  /** Line width in points (at medium pressure, when the pen gave some). */
  strokeWidth: number;
  /** One array per stroke: x0, y0, x1, y1… in PDF user space, as PDF /InkList. */
  strokes: number[][];
  /**
   * The pen's pressure (0–1) at each point, one array per stroke; absent
   * when no stroke had any (mouse, finger). A stroke without is 0.5 all along.
   */
  pressures?: number[][];
  /** The pen's tip: absent for the round one. */
  nib?: "calligraphy";
}

/**
 * A sticky note: a comment pinned to a spot on the page, shown as a small
 * icon that opens to show it. Saved as a standard PDF /Text annotation, so
 * other readers show it; not printed.
 */
export interface NoteAnnotation extends BaseAnnotation {
  kind: "note";
  /** x, y, width, height: the icon's box (its /Rect), in PDF user space. */
  width: number;
  height: number;
  color: RgbColor;
  /** The comment. */
  contents: string;
  /** Shown open on the page (PDF /Open). */
  open: boolean;
  /** Who wrote it (PDF /T): read from other readers' notes, never written for one's own. */
  author?: string;
  /** When it last changed (PDF /M), as an ISO 8601 date. */
  modified?: string;
  /**
   * A note another reader made: its object in the file, [number,
   * generation]. It is changed in place on save (its author, date and
   * replies stay), and taken off the page when deleted here.
   */
  ref?: [number, number];
}

/**
 * An edit of the text already on the page (#66), not saved yet: one run of
 * the page's content (see src-tauri/src/pdf/text_edit.rs) and its new text.
 * Until saved, the old line is covered and the new text drawn over it; on
 * save the page content itself is rewritten. Never stored as an annotation.
 * (x, y, width, height): the box covering the old line, in PDF user space.
 */
export interface TextEditAnnotation extends BaseAnnotation {
  kind: "textEdit";
  width: number;
  height: number;
  /** The run (its id on the page) and its text when it was edited. */
  run: number;
  original: string;
  content: string;
  /** Where its baseline is, and its font size, in PDF user space. */
  baseline: number;
  size: number;
  color: RgbColor;
  /** The page colour around the line (sampled), to cover the old text. */
  background: RgbColor;
  family: "sans" | "serif" | "mono";
  /** The installed font the line is written in when the document's lacks a character (drawn in until saved). */
  similar?: string;
  bold: boolean;
  italic: boolean;
  /** Written in a similar standard font: the document's lacks a character. */
  fallback: boolean;
  /** Invisible text (an OCR layer): only the searchable text changes. */
  invisible: boolean;
}

export type Annotation =
  | RectAnnotation
  | CircleAnnotation
  | TextAnnotation
  | SignatureAnnotation
  | MarkupAnnotation
  | InkAnnotation
  | NoteAnnotation
  | TextEditAnnotation;

// ── Form fields ───────────────────────────────────────────────────────────────

export interface FormFieldValue {
  /** Full PDF field name (dotted path for nested fields). */
  name: string;
  /** Text value, or "true"/"false" for checkboxes, or export value for radios. */
  value: string;
}

// ── Tool state ────────────────────────────────────────────────────────────────

/** The Draw tool: its pen, or its eraser. */
export type InkTool = "ink" | "eraser";

/** The Draw tool's pen tip: round, or the signature's calligraphy nib. */
export type InkNib = "round" | "calligraphy";

export type ToolKind = "select" | "rect" | "circle" | "text" | "signature" | "note" | MarkupStyle | InkTool | "editText";

export interface ActiveToolState {
  tool: ToolKind;
  color: RgbColor;
  fontSize: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  alignment: TextAlignmentValue;
  strokeWidth: number;
  /** Colour of each text markup tool (a highlighter is not a pen). */
  markupColors: Record<MarkupStyle, RgbColor>;
  /** Line width of the Draw tool's pen, in points (shapes keep theirs). */
  inkWidth: number;
  /** Tip of the Draw tool's pen. */
  inkNib: InkNib;
}

export function defaultToolState(): ActiveToolState {
  return {
    tool: "select",
    color: { r: 0, g: 0, b: 0 },
    fontSize: 14,
    bold: false,
    italic: false,
    underline: false,
    alignment: "left",
    strokeWidth: 1.5,
    markupColors: {
      highlight: { r: 0xf2, g: 0xc2, b: 0x00 }, // yellow preset
      underline: { r: 0x1e, g: 0x8a, b: 0x4c }, // green preset
      strikeout: { r: 0xb3, g: 0x13, b: 0x3d }, // crimson preset
    },
    inkWidth: 2,
    inkNib: "round",
  };
}

// ── Document state ────────────────────────────────────────────────────────────

export interface DocumentState {
  filePath: string | null;
  outputPath: string | null;
  pageCount: number;
  currentPage: number;
  zoomLevel: number;
  isDirty: boolean;
}

// ── Coordinate conversion ─────────────────────────────────────────────────────

/**
 * Convert canvas pixel coordinates (top-left origin, Y down) to PDF user-space
 * points (bottom-left origin, Y up).
 */
export function canvasToPdf(
  canvasX: number,
  canvasY: number,
  scale: number,
  pageHeightPt: number
): { x: number; y: number } {
  return {
    x: canvasX / scale,
    y: pageHeightPt - canvasY / scale,
  };
}

/**
 * Convert PDF user-space points to canvas pixel coordinates.
 */
export function pdfToCanvas(
  pdfX: number,
  pdfY: number,
  scale: number,
  pageHeightPt: number
): { x: number; y: number } {
  return {
    x: pdfX * scale,
    y: (pageHeightPt - pdfY) * scale,
  };
}
