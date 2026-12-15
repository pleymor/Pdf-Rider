// End-to-end harness for "a signature placed upright ends up turned by 90°"
// on pages that carry a /Rotate (scans shown upright by a rotation, often a
// landscape MediaBox with /Rotate 270, the rotation sometimes written as an
// indirect object or inherited from the page tree, sometimes a box whose
// origin is not 0,0).
//
// Builds synthetic one-page PDFs of those structures, shows the page as the
// viewer does (pdf.js viewport with the page's rotation plus the view's),
// mounts the real CanvasOverlay on it and places what the app places there:
// an image signature, a drawn (vector) signature and a typed text (the
// driver types it with the real mouse and keyboard). Each one is shaped so
// that its orientation can be read from its ink:
//   - the signatures are an "L": a bar down the left side and one along the
//     bottom, so a quarter turn, a half turn or a mirror shows;
//   - the text is a line of capitals, underlined: wider than tall, with its
//     underline at the bottom.
// The driver (rotation.e2e.mjs) has the Rust writer save (and flatten) the
// placed annotations, then this harness looks at them again where the user
// sees them: the saved file in another viewer (pdf.js on the burned layer),
// the file reopened in the app (the overlay, from the saved metadata), its
// print rendering, and the flattened copy.
// Not part of the app build.
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFPageProxy } from "pdfjs-dist";
import { CanvasOverlay } from "../src/canvas-overlay";
import { drawAnnotations } from "../src/annotation-draw";
import { defaultToolState, type Annotation } from "../src/models";
import { signatureVector } from "../src/signature-ink";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const SCALE = 1.5;

// ── Fixtures ─────────────────────────────────────────────────────────────────

interface Fixture {
  media: number[];
  crop?: number[];
  rotate: number;
  /** Where /Rotate is written: on the page, as an indirect object, or on the /Pages node. */
  rotateOn: "leaf" | "indirect" | "pages";
  /** Unsaved rotation of the view (the toolbar's Rotate), applied on save. */
  viewRotation: number;
}

export const CASES: Record<string, Fixture> = {
  // A plain portrait page (the form that signs fine).
  "r0": { media: [0, 0, 595, 842], rotate: 0, rotateOn: "leaf", viewRotation: 0 },
  "r90": { media: [0, 0, 595, 842], rotate: 90, rotateOn: "leaf", viewRotation: 0 },
  "r180": { media: [0, 0, 595, 842], rotate: 180, rotateOn: "leaf", viewRotation: 0 },
  // The reported file's structure: a landscape scan shown upright by
  // /Rotate 270, the rotation an indirect object.
  "r270-landscape-indirect": { media: [0, 0, 842, 596], rotate: 270, rotateOn: "indirect", viewRotation: 0 },
  "r90-inherited": { media: [0, 0, 842, 596], rotate: 90, rotateOn: "pages", viewRotation: 0 },
  "r270-offset-boxes": { media: [100, 50, 942, 646], crop: [120, 60, 900, 640], rotate: 270, rotateOn: "leaf", viewRotation: 0 },
  // An upright page turned in the viewer, then signed and saved.
  "r0-view90": { media: [0, 0, 595, 842], rotate: 0, rotateOn: "leaf", viewRotation: 90 },
};

const enc = new TextEncoder();

function buildPdf(f: Fixture): Uint8Array<ArrayBuffer> {
  const objs: string[] = [];
  const add = (s: string) => { objs.push(s); return objs.length; };
  const catalog = add("");
  const pages = add("");
  const page = add("");
  const content = add("<< /Length 3 >>\nstream\nq Q\nendstream");
  const rotObj = f.rotateOn === "indirect" ? add(String(f.rotate)) : 0;
  const arr = (a: number[]) => `[${a.join(" ")}]`;
  const rotLeaf = f.rotateOn === "leaf" ? ` /Rotate ${f.rotate}` : f.rotateOn === "indirect" ? ` /Rotate ${rotObj} 0 R` : "";
  const rotPages = f.rotateOn === "pages" ? ` /Rotate ${f.rotate}` : "";
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
  objs[pages - 1] = `<< /Type /Pages /Kids [${page} 0 R] /Count 1${rotPages} >>`;
  objs[page - 1] = `<< /Type /Page /Parent ${pages} 0 R /MediaBox ${arr(f.media)}${f.crop ? ` /CropBox ${arr(f.crop)}` : ""}${rotLeaf} /Resources << >> /Contents ${content} 0 R >>`;
  let out = "%PDF-1.7\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return enc.encode(out);
}

const b64 = (bytes: Uint8Array) => { let s = ""; for (const c of bytes) s += String.fromCharCode(c); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// ── What gets placed ─────────────────────────────────────────────────────────

/** Image signature: a blue "L" on a transparent 300 × 100 PNG. */
function lPng(): string {
  const c = document.createElement("canvas");
  c.width = 300; c.height = 100;
  const g = c.getContext("2d")!;
  g.fillStyle = "rgb(20, 40, 160)";
  g.fillRect(0, 0, 36, 100);
  g.fillRect(0, 70, 300, 30);
  return c.toDataURL("image/png").split(",")[1];
}
/** Drawn signature: the same "L", one stroke on a 300 px wide pad. */
const lVector = () => signatureVector([[[12, 8], [12, 88], [290, 88]]], 300);

const SIG_PT = { width: 150, height: 50 };
export const TEXT = "MMMMMMMM";

// ── Measuring ────────────────────────────────────────────────────────────────

type Pred = (r: number, g: number, b: number, a: number) => boolean;
const IS = {
  imageSig: ((r, g, b, a) => a > 128 && b > 110 && r < 90 && g < 110 && b - r > 60) as Pred,
  vectorSig: ((r, g, b, a) => a > 128 && r < 70 && g < 70 && b < 90) as Pred,
  text: ((r, g, b, a) => a > 128 && r > 120 && b > 120 && g < 90) as Pred,
};

interface Seen { found: boolean; w: number; h: number; upright: boolean; detail: string }

function inkOf(c: HTMLCanvasElement, is: Pred) {
  const { data, width, height } = c.getContext("2d")!.getImageData(0, 0, c.width, c.height);
  const raw = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4;
    if (is(data[i], data[i + 1], data[i + 2], data[i + 3])) raw[y * width + x] = 1;
  }
  // Isolated pixels (a speck of a page's own content) are not ink.
  const ink = new Uint8Array(width * height);
  let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    if (!raw[y * width + x]) continue;
    let n = 0;
    for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) n += raw[(y + v) * width + x + u];
    if (n < 2) continue;
    ink[y * width + x] = 1;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  const count = (xa: number, xb: number, ya: number, yb: number) => {
    let n = 0;
    for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) n += ink[y * width + x];
    return n / Math.max(1, (xb - xa + 1) * (yb - ya + 1));
  };
  return { x0, y0, x1, y1, found: x1 >= 0, count };
}

/** An "L" is upright when it is wider than tall, heavier on its left and bottom edges. */
function seeL(c: HTMLCanvasElement, is: Pred): Seen {
  const k = inkOf(c, is);
  if (!k.found) return { found: false, w: 0, h: 0, upright: false, detail: "no ink" };
  const w = k.x1 - k.x0 + 1, h = k.y1 - k.y0 + 1;
  const sx = Math.max(1, Math.round(w * 0.06)), sy = Math.max(1, Math.round(h * 0.15));
  const left = k.count(k.x0, k.x0 + sx, k.y0, k.y1), right = k.count(k.x1 - sx, k.x1, k.y0, k.y1);
  const top = k.count(k.x0, k.x1, k.y0, k.y0 + sy), bottom = k.count(k.x0, k.x1, k.y1 - sy, k.y1);
  const upright = w > h * 1.5 && left > right * 1.5 && bottom > top * 1.5;
  return { found: true, w, h, upright, detail: `${w}×${h} px, edges left ${left.toFixed(2)} right ${right.toFixed(2)} top ${top.toFixed(2)} bottom ${bottom.toFixed(2)}` };
}

/** A line of underlined text is upright when it is wider than tall, its fullest row near the bottom. */
function seeText(c: HTMLCanvasElement): Seen {
  const k = inkOf(c, IS.text);
  if (!k.found) return { found: false, w: 0, h: 0, upright: false, detail: "no ink" };
  const w = k.x1 - k.x0 + 1, h = k.y1 - k.y0 + 1;
  let best = -1, bestY = 0;
  for (let y = k.y0; y <= k.y1; y++) { const v = k.count(k.x0, k.x1, y, y); if (v > best) { best = v; bestY = y; } }
  const at = (bestY - k.y0) / Math.max(1, h - 1);
  const upright = w > h * 2 && at > 0.7;
  return { found: true, w, h, upright, detail: `${w}×${h} px, underline at ${(at * 100).toFixed(0)} % of the height` };
}

function see(c: HTMLCanvasElement) {
  return { imageSig: seeL(c, IS.imageSig), vectorSig: seeL(c, IS.vectorSig), text: seeText(c) };
}

// ── Showing a page ───────────────────────────────────────────────────────────

let pageEl = document.getElementById("page")!;
let annCanvas = document.getElementById("ann") as HTMLCanvasElement;
let overlay: CanvasOverlay | null = null;
let placed: Annotation[] = [];

async function firstPage(bytes: Uint8Array): Promise<PDFPageProxy> {
  // A copy: pdf.js takes the buffer it is given over to its worker.
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  return doc.getPage(1);
}

/** The page shown as the viewer shows it, with an overlay holding `anns`. */
async function show(bytes: Uint8Array, viewRotation: number, anns: Annotation[]) {
  const page = await firstPage(bytes);
  const viewport = page.getViewport({ scale: SCALE, rotation: (page.rotate + viewRotation) % 360 });
  // A fresh page (the previous overlay keeps listening to its own elements).
  const fresh = pageEl.cloneNode(true) as HTMLElement;
  pageEl.replaceWith(fresh);
  pageEl = fresh;
  annCanvas = fresh.querySelector("canvas")!;
  pageEl.style.width = `${viewport.width}px`;
  pageEl.style.height = `${viewport.height}px`;
  annCanvas.width = Math.floor(viewport.width);
  annCanvas.height = Math.floor(viewport.height);
  annCanvas.style.width = `${viewport.width}px`;
  annCanvas.style.height = `${viewport.height}px`;
  overlay = new CanvasOverlay(annCanvas, pageEl, defaultToolState());
  overlay.syncToPage(1, SCALE, viewport.height / SCALE, anns, viewport);
  return { page, viewport };
}

/** Image signatures are drawn once decoded: wait for the image signature's ink (5 s at most). */
async function settle(): Promise<void> {
  for (let t = 0; t < 100 && !inkOf(annCanvas, IS.imageSig).found; t++) await new Promise((ok) => setTimeout(ok, 50));
  await new Promise((ok) => setTimeout(ok, 50));
}

function snapshot(src: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = src.width; c.height = src.height;
  c.getContext("2d")!.drawImage(src, 0, 0);
  return c;
}

async function renderPdf(bytes: Uint8Array): Promise<HTMLCanvasElement> {
  const page = await firstPage(bytes);
  const viewport = page.getViewport({ scale: SCALE, rotation: page.rotate });
  const c = document.createElement("canvas");
  c.width = Math.ceil(viewport.width); c.height = Math.ceil(viewport.height);
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: g, viewport }).promise;
  return c;
}

/** What PdfViewer.renderPageAsPrinted draws for PDF Rider's annotations. */
async function renderPrint(bytes: Uint8Array, anns: Annotation[]): Promise<HTMLCanvasElement> {
  const page = await firstPage(bytes);
  const viewport = page.getViewport({ scale: SCALE, rotation: page.rotate });
  const c = document.createElement("canvas");
  c.width = Math.ceil(viewport.width); c.height = Math.ceil(viewport.height);
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
  await drawAnnotations(g, anns, {
    toCanvas: (x, y) => viewport.convertToViewportPoint(x, y) as [number, number],
    scale: SCALE, rotation: viewport.rotation, lineScale: SCALE,
  });
  return c;
}

const pngOf = (c: HTMLCanvasElement) => c.toDataURL("image/png");

/** `c` with every pixel that `base` already shows (nearly) the same turned white. */
function onlyChanges(c: HTMLCanvasElement, base: HTMLCanvasElement): HTMLCanvasElement {
  const g = c.getContext("2d")!;
  const img = g.getImageData(0, 0, c.width, c.height);
  const b = base.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (Math.abs(d[i] - b[i]) + Math.abs(d[i + 1] - b[i + 1]) + Math.abs(d[i + 2] - b[i + 2]) < 60) d[i] = d[i + 1] = d[i + 2] = 255;
  }
  g.putImageData(img, 0, 0);
  return c;
}

declare global { interface Window { rotHarness: unknown } }

window.rotHarness = {
  ready: true,
  cases: Object.keys(CASES),
  text: TEXT,

  /**
   * Show case `name` (or, with `pdfB64`, that file's first page as it is),
   * place both signatures; returns the PDF and where to click for the text.
   */
  async place(name: string, pdfB64?: string) {
    const f = CASES[name] ?? { viewRotation: 0 };
    const bytes = pdfB64 ? unb64(pdfB64) : buildPdf(f as Fixture);
    const { viewport } = await show(bytes, f.viewRotation, []);
    const ov = overlay!;
    placed = [];
    ov.onAnnotationCreated((a) => placed.push(a));
    const W = viewport.width, H = viewport.height;
    placed.push(ov.placeSignature(W * 0.5, H * 0.3, lPng(), SIG_PT.width, SIG_PT.height));
    placed.push(ov.placeSignature(W * 0.5, H * 0.55, "", SIG_PT.width, SIG_PT.height, lVector()));
    ov.setStyle({ ...defaultToolState(), tool: "text", color: { r: 200, g: 0, b: 200 }, underline: true, fontSize: 16 });
    // "Away": off the page, or the Text tool would start another text there.
    return { pdf: b64(bytes), viewRotation: f.viewRotation, textAt: [W * 0.2, H * 0.8], away: [W + 20, 20] };
  },

  /** Whether the typed text was committed. */
  hasText: () => placed.some((a) => a.kind === "text"),

  /** The overlay as the user sees it right after placing; annotations to save. */
  async screen() {
    overlay!.setTool("select");
    await settle();
    const c = snapshot(annCanvas);
    return { seen: see(c), png: pngOf(c), annotations: placed };
  },

  /**
   * After the save: the saved file in another viewer, reopened in the app
   * (overlay from the saved metadata), printed, and the flattened copy.
   */
  async after(savedB64: string, flatB64: string, reloaded: Annotation[], originalB64?: string) {
    const saved = unb64(savedB64), flat = unb64(flatB64);
    // On a page with content of its own, only what saving added is measured.
    const base = originalB64 ? await renderPdf(unb64(originalB64)) : null;
    const added = (c: HTMLCanvasElement) => (base ? onlyChanges(c, base) : c);
    const out: Record<string, { seen: ReturnType<typeof see>; png: string }> = {};
    const viewer = added(await renderPdf(saved));
    out["saved, other viewer"] = { seen: see(viewer), png: pngOf(viewer) };
    await show(saved, 0, reloaded);
    await settle();
    const reopened = snapshot(annCanvas);
    out["reopened in the app"] = { seen: see(reopened), png: pngOf(reopened) };
    const printed = await renderPrint(saved, reloaded);
    out["print"] = { seen: see(printed), png: pngOf(printed) };
    const flattened = added(await renderPdf(flat));
    out["flattened"] = { seen: see(flattened), png: pngOf(flattened) };
    return out;
  },
};
