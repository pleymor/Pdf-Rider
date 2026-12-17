// Conversions, the parts free of the DOM: which pages File › Export pages as
// images… saves, at what scale, under what names, with the resolution recorded
// in each file; and which files File › Create PDF from images… takes.

import { parseRanges } from "./split-modal";

export type ExportFormat = "png" | "jpeg";
export type ExportChoice = "all" | "current" | "range";

/** The longest side and the most pixels a page is drawn with (a canvas past that fails or runs out of memory). */
export const MAX_EXPORT_SIDE = 16384;
export const MAX_EXPORT_PIXELS = 50_000_000;

/** The image files a new PDF is made from (the backend's IMAGE_EXTENSIONS). */
const IMAGE_EXT = /\.(jpe?g|png|tiff?|bmp|gif|webp)$/i;

export function isImagePath(path: string): boolean {
  return IMAGE_EXT.test(path);
}

/** "report-03.png": the document's name and the page number, padded so the files sort in page order. */
export function exportFileName(stem: string, page: number, pageCount: number, format: ExportFormat): string {
  const n = String(page).padStart(String(pageCount).length, "0");
  return `${stem}-${n}.${format === "png" ? "png" : "jpg"}`;
}

/** The pages to save, in order and once each; null when the range is empty or wrong. */
export function exportPages(choice: ExportChoice, current: number, range: string, total: number): number[] | null {
  if (choice === "all") return Array.from({ length: total }, (_, i) => i + 1);
  if (choice === "current") return [current];
  const ranges = parseRanges(range, total);
  if (!ranges || ranges.length === 0) return null;
  const pages: number[] = [];
  for (const r of ranges) for (let p = r.start; p <= r.end; p++) if (!pages.includes(p)) pages.push(p);
  return pages;
}

/** Canvas pixels per point to draw a `w`×`h` pt page at `dpi`, within what a canvas can hold. */
export function exportScale(w: number, h: number, dpi: number): number {
  let s = dpi / 72;
  s = Math.min(s, MAX_EXPORT_SIDE / Math.max(w, h));
  s = Math.min(s, Math.sqrt(MAX_EXPORT_PIXELS / (w * h)));
  return s;
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}

/** The PNG with a pHYs chunk saying `dpi` (in place of any other). */
function pngWithDpi(png: Uint8Array, dpi: number): Uint8Array {
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const ppm = Math.round(dpi / 0.0254);
  const phys = new Uint8Array(21);
  const pv = new DataView(phys.buffer);
  pv.setUint32(0, 9);
  phys.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  pv.setUint32(8, ppm);
  pv.setUint32(12, ppm);
  phys[16] = 1; // per metre
  pv.setUint32(17, crc32(phys.subarray(4, 17)));
  const parts: Uint8Array[] = [png.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= png.length) {
    const len = dv.getUint32(i);
    const end = i + 12 + len;
    const type = String.fromCharCode(png[i + 4], png[i + 5], png[i + 6], png[i + 7]);
    if (type !== "pHYs") parts.push(png.subarray(i, end));
    if (type === "IHDR") parts.push(phys);
    i = end;
  }
  if (i < png.length) parts.push(png.subarray(i));
  return concat(parts);
}

/** The JPEG with its JFIF density set to `dpi` (a JFIF segment added if it has none). */
function jpegWithDpi(jpeg: Uint8Array, dpi: number): Uint8Array {
  const d = Math.max(1, Math.min(65535, Math.round(dpi)));
  const hasJfif = jpeg[2] === 0xff && jpeg[3] === 0xe0 && String.fromCharCode(...jpeg.subarray(6, 11)) === "JFIF\0";
  if (hasJfif) {
    const out = jpeg.slice();
    out[13] = 1;
    out[14] = d >> 8; out[15] = d & 0xff;
    out[16] = d >> 8; out[17] = d & 0xff;
    return out;
  }
  const app0 = Uint8Array.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x01, d >> 8, d & 0xff, d >> 8, d & 0xff, 0x00, 0x00]);
  return concat([jpeg.subarray(0, 2), app0, jpeg.subarray(2)]);
}

/** The image file with `dpi` recorded in it, so other apps show it at its real size. */
export function withDpi(bytes: Uint8Array, format: ExportFormat, dpi: number): Uint8Array {
  return format === "png" ? pngWithDpi(bytes, dpi) : jpegWithDpi(bytes, dpi);
}

/** The new PDF's suggested path: the first image's name, in its folder. */
export function defaultPdfNameForImages(paths: string[]): string {
  if (paths.length === 0) return "images.pdf";
  return paths[0].replace(/\.[^.\\/]+$/, "") + ".pdf";
}

/** The name exported images start with: the document's, without its extension ("scan.cbz" → "scan"). */
export function exportStem(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}
