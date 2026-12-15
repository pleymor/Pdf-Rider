// "Clean up the scan", on the frontend side: which pages are scans, rendering
// a page for the cleaner (RGB), where the cleaned image goes on its page, and
// the run over a document (progress, cancel). The cleaning and the new file
// are Rust's (src-tauri/src/cleanup.rs, src-tauri/src/commands/cleanup.rs),
// reached through a `CleanEngine` function so tests can stand in for it.

import { AnnotationMode, OPS } from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from "pdfjs-dist";
import { OCR_MAX_SIDE, wordsToPdf, type OcrResult, type OcrWord } from "./ocr";

export type CleanMode = "color" | "gray" | "bw";

export interface CleanPageResult { angle: number; ocr: OcrResult | null; ocrError: string | null }

/** Cleans one page (RGB, row after row) into session `session`, and reads its text again. */
export type CleanEngine = (
  rgb: Uint8Array, width: number, height: number, dpi: number, mode: CleanMode,
  session: string, page: number, language: string, storeDpi: number,
) => Promise<CleanPageResult>;

/** Where a cleaned page goes and its words, for `write_cleaned_pdf`. */
export interface CleanedPlacement { page: number; matrix: number[]; words: OcrWord[] }

/** Pages are cleaned at a scan's resolution: the OCR reads them again at it. */
export const CLEAN_DPI = 300;
/** And at most this many pixels (RGB over IPC: 3 bytes each). */
export const CLEAN_MAX_PIXELS = 12_000_000;
/**
 * The cleaned page is stored at its scan's resolution, within these bounds:
 * a 150 dpi scan cleaned and stored at 300 dpi would be four times the size
 * for no detail.
 */
export const STORE_MIN_DPI = 150;
export const STORE_MAX_DPI = 300;

type Matrix = [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const mul = (m: Matrix, n: Matrix): Matrix => [
  n[0] * m[0] + n[1] * m[2], n[0] * m[1] + n[1] * m[3],
  n[2] * m[0] + n[3] * m[2], n[2] * m[1] + n[3] * m[3],
  n[4] * m[0] + n[5] * m[2] + m[4], n[4] * m[1] + n[5] * m[3] + m[5],
];

/**
 * The share of the page (0..1) covered by its largest image (a scan is a page
 * drawn as one image over most of it), and the finest resolution among the
 * images that large (a scanner may lay a sharper 1-bit text mask over a
 * coarser background), in dpi; null when it cannot be told.
 */
export async function scanImage(page: PDFPageProxy): Promise<{ coverage: number; dpi: number | null }> {
  const ops = await page.getOperatorList({ annotationMode: AnnotationMode.ENABLE_FORMS });
  const [x0, y0, x1, y1] = page.view;
  const area = Math.abs((x1 - x0) * (y1 - y0)) || 1;
  const stack: Matrix[] = [];
  let ctm: Matrix = IDENTITY;
  const images: { share: number; dpi: number | null }[] = [];
  ops.fnArray.forEach((fn, i) => {
    const args = ops.argsArray[i] as unknown[];
    switch (fn) {
      case OPS.save: stack.push(ctm); break;
      case OPS.restore: ctm = stack.pop() ?? IDENTITY; break;
      case OPS.transform: ctm = mul(ctm, args as Matrix); break;
      case OPS.paintFormXObjectBegin:
        stack.push(ctm);
        if (Array.isArray(args?.[0]) && (args[0] as number[]).length === 6) ctm = mul(ctm, args[0] as Matrix);
        break;
      case OPS.paintFormXObjectEnd: ctm = stack.pop() ?? IDENTITY; break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject: {
        const pts = Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]); // the image's area, in points²
        // pdf.js: [objId, width, height] for an XObject, [imgData] inline
        const a0 = args?.[0] as { width?: number; height?: number } | undefined;
        const w = fn === OPS.paintImageXObject ? Number(args?.[1]) : Number(a0?.width);
        const h = fn === OPS.paintImageXObject ? Number(args?.[2]) : Number(a0?.height);
        const dpi = w > 0 && h > 0 && pts > 0 ? Math.sqrt((w * h) / (pts / (72 * 72))) : null;
        images.push({ share: pts / area, dpi });
        break;
      }
    }
  });
  const coverage = Math.min(Math.max(0, ...images.map(i => i.share)), 1);
  const dpis = images.filter(i => i.share >= coverage * 0.9 && i.dpi).map(i => i.dpi!);
  return { coverage, dpi: dpis.length ? Math.max(...dpis) : null };
}

/** The share of the page (0..1) covered by its largest image. */
export async function imageCoverage(page: PDFPageProxy): Promise<number> {
  return (await scanImage(page)).coverage;
}

/** The resolution a cleaned page is stored at: its scan's, within the bounds. */
export function storeDpi(scanDpi: number | null): number {
  if (!scanDpi || !Number.isFinite(scanDpi)) return STORE_MAX_DPI;
  return Math.round(Math.min(STORE_MAX_DPI, Math.max(STORE_MIN_DPI, scanDpi)));
}

/** A scanned page: one image covers at least half of it. */
export async function isScannedPage(page: PDFPageProxy): Promise<boolean> {
  return (await imageCoverage(page)) >= 0.5;
}

/** The scanned pages of `doc` (1-based). */
export async function scannedPages(doc: PDFDocumentProxy): Promise<number[]> {
  const out: number[] = [];
  for (let n = 1; n <= doc.numPages; n++) if (await isScannedPage(await doc.getPage(n))) out.push(n);
  return out;
}

/** The scale a page of `width` × `height` points is cleaned at: `dpi`, within the limits. */
export function cleanScale(width: number, height: number, dpi = CLEAN_DPI): number {
  let scale = dpi / 72;
  const side = Math.max(width, height) * scale;
  if (side > OCR_MAX_SIDE - 1) scale *= (OCR_MAX_SIDE - 1) / side;
  const pixels = width * height * scale * scale;
  if (pixels > CLEAN_MAX_PIXELS) scale *= Math.sqrt(CLEAN_MAX_PIXELS / pixels);
  return scale;
}

/** RGBA → RGB (white where transparent: the page's paper). */
export function toRgb(rgba: Uint8ClampedArray | Uint8Array): Uint8Array {
  const out = new Uint8Array((rgba.length / 4) * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    const a = rgba[i + 3] / 255;
    out[j] = Math.round(rgba[i] * a + 255 * (1 - a));
    out[j + 1] = Math.round(rgba[i + 1] * a + 255 * (1 - a));
    out[j + 2] = Math.round(rgba[i + 2] * a + 255 * (1 - a));
  }
  return out;
}

type ToPdf = (x: number, y: number) => [number, number];

/**
 * The `cm` matrix that draws an image of `width` × `height` pixels where the
 * page was rendered: the image's unit square onto the rendering's frame, in
 * user space (so a page's /Rotate and crop box are respected).
 */
export function imageMatrix(width: number, height: number, toPdf: ToPdf): number[] {
  const [ex, ey] = toPdf(0, height);  // the image's bottom-left corner
  const [rx, ry] = toPdf(width, height);
  const [tx, ty] = toPdf(0, 0);
  return [rx - ex, ry - ey, tx - ex, ty - ey, ex, ey];
}

export interface PageRgb { rgb: Uint8Array; width: number; height: number; dpi: number; toPdf: ToPdf }

/** Renders page `page` (without its annotations, which stay annotations) in RGB at `dpi`. */
export async function renderRgb(page: PDFPageProxy, dpi = CLEAN_DPI): Promise<PageRgb> {
  const base = page.getViewport({ scale: 1 });
  const scale = cleanScale(base.width, base.height, dpi);
  const viewport: PageViewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  try {
    await page.render({ canvasContext: ctx, viewport, annotationMode: AnnotationMode.DISABLE }).promise;
    return {
      rgb: toRgb(ctx.getImageData(0, 0, canvas.width, canvas.height).data),
      width: canvas.width,
      height: canvas.height,
      dpi: scale * 72,
      toPdf: (x, y) => viewport.convertToPdfPoint(x, y) as [number, number],
    };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** An RGB image as a JPEG data URL (the "before" of the preview). */
export function rgbToDataUrl(rgb: Uint8Array, width: number, height: number): string {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const data = new ImageData(width, height);
  for (let i = 0, j = 0; j < rgb.length; i += 4, j += 3) {
    data.data[i] = rgb[j];
    data.data[i + 1] = rgb[j + 1];
    data.data[i + 2] = rgb[j + 2];
    data.data[i + 3] = 255;
  }
  canvas.getContext("2d")!.putImageData(data, 0, 0);
  const url = canvas.toDataURL("image/jpeg", 0.85);
  canvas.width = 0;
  canvas.height = 0;
  return url;
}

/** The preview is made at this resolution: enough to judge, quick to clean. */
export const PREVIEW_DPI = 150;

/** Whether two paths name the same file (Windows: case and slashes don't matter). */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\//g, "\\").toLowerCase();
  return norm(a) === norm(b);
}

export interface CleanProgress { done: number; total: number; page: number }

export interface CleanOptions {
  engine: CleanEngine;
  mode: CleanMode;
  language: string;
  session: string;
  pages: number[];
  signal?: AbortSignal;
  onProgress?: (p: CleanProgress) => void;
}

export interface CleanOutcome {
  placements: CleanedPlacement[];
  /** Pages straightened (turned by at least a little). */
  straightened: number;
  /** Words read again in all. */
  words: number;
  /** The first OCR error (no language…): the pages are cleaned without text. */
  ocrError: string | null;
  cancelled: boolean;
}

/** Cleans `pages` of `doc` one by one: render, clean (Rust), place the cleaned image and its words. */
export async function cleanDocument(doc: PDFDocumentProxy, opts: CleanOptions): Promise<CleanOutcome> {
  const out: CleanOutcome = { placements: [], straightened: 0, words: 0, ocrError: null, cancelled: false };
  for (let i = 0; i < opts.pages.length; i++) {
    if (opts.signal?.aborted) return { ...out, cancelled: true };
    const n = opts.pages[i];
    opts.onProgress?.({ done: i, total: opts.pages.length, page: n });
    const pdfPage = await doc.getPage(n);
    const store = storeDpi((await scanImage(pdfPage)).dpi);
    const img = await renderRgb(pdfPage);
    if (opts.signal?.aborted) return { ...out, cancelled: true };
    const r = await opts.engine(img.rgb, img.width, img.height, img.dpi, opts.mode, opts.session, n, opts.language, Math.min(store, img.dpi));
    const words = r.ocr ? wordsToPdf(r.ocr, img.toPdf) : [];
    if (r.angle !== 0) out.straightened++;
    if (r.ocrError && !out.ocrError) out.ocrError = r.ocrError;
    out.words += words.length;
    out.placements.push({ page: n, matrix: imageMatrix(img.width, img.height, img.toPdf), words });
  }
  opts.onProgress?.({ done: opts.pages.length, total: opts.pages.length, page: opts.pages[opts.pages.length - 1] ?? 0 });
  return out;
}

/** "scan.pdf" → "scan (cleaned).pdf", the suffix in the app's language. */
export function cleanedCopyPath(originalPath: string, suffix: string): string {
  return originalPath.replace(/\.pdf$/i, "") + ` (${suffix}).pdf`;
}
