// Text recognition (OCR) of scanned pages, on the frontend side: which pages
// need it, rendering a page for the engine, placing the words the engine read
// back on the page (PDF coordinates), and the text of a document for export.
// The engine itself is Windows' own (src-tauri/src/ocr.rs), reached through
// an `OcrEngine` function so that tests can stand in for it.

import { AnnotationMode, OPS } from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from "pdfjs-dist";

/** A word and its box, in pixels of the image the engine read. */
export interface OcrWordBox { text: string; x: number; y: number; w: number; h: number }
export interface OcrLine { words: OcrWordBox[] }
export interface OcrResult { language: string; lines: OcrLine[]; angle: number | null }

/** Reads an 8-bit grayscale image (row after row). `language`: BCP-47 tag, "" for Windows' languages. */
export type OcrEngine = (gray: Uint8Array, width: number, height: number, language: string) => Promise<OcrResult>;

/** A word in PDF user space: p0 bottom-left, p1 bottom-right, p2 top-left of its box. */
export interface OcrWord { text: string; x0: number; y0: number; x1: number; y1: number; x2: number; y2: number }
export interface OcrPageText { page: number; words: OcrWord[] }

/** Error texts from Rust the app explains to the user. */
export const OCR_NO_LANGUAGE = "OCR_NO_LANGUAGE";
export const OCR_UNAVAILABLE = "OCR_UNAVAILABLE";

/** Pages are read at this resolution (a typical scan's). */
export const OCR_DPI = 300;
/** The Windows engine refuses images larger than this on a side. */
export const OCR_MAX_SIDE = 10_000;
/** And this many pixels keeps the image (and its copy to Rust) reasonable. */
export const OCR_MAX_PIXELS = 40_000_000;

const IMAGE_OPS = new Set<number>([
  OPS.paintImageXObject,
  OPS.paintInlineImageXObject,
  OPS.paintInlineImageXObjectGroup,
  OPS.paintImageXObjectRepeat,
]);

/** The page has readable text (pdf.js finds characters other than spaces). */
export async function pageHasText(page: PDFPageProxy): Promise<boolean> {
  const content = await page.getTextContent();
  return content.items.some(item => "str" in item && item.str.trim().length > 0);
}

/** The page draws an image (its operator list paints one). */
export async function pageHasImage(page: PDFPageProxy): Promise<boolean> {
  const ops = await page.getOperatorList({ annotationMode: AnnotationMode.ENABLE_FORMS });
  return ops.fnArray.some(fn => IMAGE_OPS.has(fn));
}

/** A scanned page: an image, and no text to select. */
export async function pageNeedsOcr(page: PDFPageProxy): Promise<boolean> {
  return !(await pageHasText(page)) && (await pageHasImage(page));
}

/**
 * The document looks scanned: one of its first `sample` pages is an image
 * without text. Cheap enough to run on every document opened (pdf.js keeps
 * the operator lists of the pages it has drawn).
 */
export async function looksScanned(doc: PDFDocumentProxy, sample = 3): Promise<boolean> {
  for (let n = 1; n <= Math.min(sample, doc.numPages); n++) {
    if (await pageNeedsOcr(await doc.getPage(n))) return true;
  }
  return false;
}

/** The scale (pdf.js units: 1 = 72 dpi) a page of `width` × `height` points is read at. */
export function ocrScale(width: number, height: number): number {
  let scale = OCR_DPI / 72;
  const side = Math.max(width, height) * scale;
  if (side > OCR_MAX_SIDE - 1) scale *= (OCR_MAX_SIDE - 1) / side;
  const pixels = width * height * scale * scale;
  if (pixels > OCR_MAX_PIXELS) scale *= Math.sqrt(OCR_MAX_PIXELS / pixels);
  return scale;
}

/** RGBA → 8-bit luminance (white where transparent: the page's paper). */
export function toGray(rgba: Uint8ClampedArray | Uint8Array): Uint8Array {
  const out = new Uint8Array(rgba.length / 4);
  for (let i = 0, j = 0; j < out.length; i += 4, j++) {
    const a = rgba[i + 3] / 255;
    const l = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    out[j] = Math.round(l * a + 255 * (1 - a));
  }
  return out;
}

/** Maps a point of the image (viewport pixels) to PDF user space. */
type ToPdf = (x: number, y: number) => [number, number];

/**
 * The words of `result` in PDF user space. Each word but the last of its line
 * carries a trailing space and stretches to the next word, so that copied
 * text keeps its spaces and a selection runs across the gap.
 */
export function wordsToPdf(result: OcrResult, toPdf: ToPdf): OcrWord[] {
  const out: OcrWord[] = [];
  for (const line of result.lines) {
    const words = line.words.filter(w => w.text.trim() && w.w > 0 && w.h > 0);
    words.forEach((w, i) => {
      const next = words[i + 1];
      const last = !next || next.x <= w.x;
      const right = last ? w.x + w.w : next.x;
      const text = last ? w.text : `${w.text} `;
      const [x0, y0] = toPdf(w.x, w.y + w.h);
      const [x1, y1] = toPdf(right, w.y + w.h);
      const [x2, y2] = toPdf(w.x, w.y);
      out.push({ text, x0, y0, x1, y1, x2, y2 });
    });
  }
  return out;
}

/** A page rendered for the engine: grayscale pixels and how they map to the page. */
export interface PageImage { gray: Uint8Array; width: number; height: number; toPdf: ToPdf }

/** Renders page `page` without its form fields, in gray, at `ocrScale`. */
export async function renderForOcr(page: PDFPageProxy): Promise<PageImage> {
  const base = page.getViewport({ scale: 1 });
  const viewport: PageViewport = page.getViewport({ scale: ocrScale(base.width, base.height) });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  try {
    await page.render({ canvasContext: ctx, viewport, annotationMode: AnnotationMode.DISABLE }).promise;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    return {
      gray: toGray(data),
      width: canvas.width,
      height: canvas.height,
      toPdf: (x, y) => viewport.convertToPdfPoint(x, y) as [number, number],
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export interface OcrProgress { done: number; total: number; page: number }

export interface RecognizeOptions {
  engine: OcrEngine;
  language: string;
  signal?: AbortSignal;
  onProgress?: (p: OcrProgress) => void;
  /** Pages to consider (1-based); all by default. Those with text are skipped. */
  pages?: number[];
}

export interface RecognizeOutcome {
  /** The words read, per page (pages where nothing was read are left out). */
  pages: OcrPageText[];
  /** Pages that were read (no text before). */
  scanned: number;
  /** Pages skipped because they already have text. */
  withText: number;
  /** Words read in all. */
  words: number;
  cancelled: boolean;
}

/**
 * Reads every page of `doc` that has no text: renders it, hands it to the
 * engine, places the words on the page. Checks `signal` between pages.
 */
export async function recognizeDocument(doc: PDFDocumentProxy, opts: RecognizeOptions): Promise<RecognizeOutcome> {
  const all = opts.pages ?? Array.from({ length: doc.numPages }, (_, i) => i + 1);
  const outcome: RecognizeOutcome = { pages: [], scanned: 0, withText: 0, words: 0, cancelled: false };
  // Which pages need it first, so that the progress counts only those.
  const todo: number[] = [];
  for (const n of all) {
    if (opts.signal?.aborted) return { ...outcome, cancelled: true };
    if (await pageHasText(await doc.getPage(n))) outcome.withText++;
    else todo.push(n);
  }
  for (let i = 0; i < todo.length; i++) {
    if (opts.signal?.aborted) return { ...outcome, cancelled: true };
    const n = todo[i];
    opts.onProgress?.({ done: i, total: todo.length, page: n });
    const image = await renderForOcr(await doc.getPage(n));
    if (opts.signal?.aborted) return { ...outcome, cancelled: true };
    const result = await opts.engine(image.gray, image.width, image.height, opts.language);
    const words = wordsToPdf(result, image.toPdf);
    outcome.scanned++;
    if (words.length > 0) {
      outcome.pages.push({ page: n, words });
      outcome.words += words.length;
    }
  }
  opts.onProgress?.({ done: todo.length, total: todo.length, page: todo[todo.length - 1] ?? 0 });
  return outcome;
}

/** The text of one page, line by line, as pdf.js reads it. */
export async function pageText(page: PDFPageProxy): Promise<string> {
  const content = await page.getTextContent();
  let text = "";
  for (const item of content.items) {
    if (!("str" in item)) continue;
    text += item.str;
    if (item.hasEOL) text += "\n";
  }
  return text.replace(/[ \t]+\n/g, "\n").trimEnd();
}

/** The whole document's text, pages separated by a form feed line. Empty when it has none. */
export async function documentText(doc: PDFDocumentProxy): Promise<string> {
  const pages: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) pages.push(await pageText(await doc.getPage(n)));
  if (pages.every(p => !p.trim())) return "";
  return pages.join("\n\f\n") + "\n";
}
