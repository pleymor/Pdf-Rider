// JPEG decoder comparison harness (e2e/perf/jpeg-decoder.e2e.mjs): renders
// page 1 of a PDF with pdf.js's own JPEG decoder, with the browser's
// (ImageDecoder) as is, and with the app's worker (src/pdf-jpeg-worker.ts:
// the browser's decoder, guarded), and compares the pixels with the first.
// The browser-decoder workers count the ImageDecoder calls that get through,
// to tell which images really went through the browser's decoder. Not part of
// the app build.
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

let decodes = 0;
/** A pdf.js worker (`entry`) whose ImageDecoder reports each decode. */
function spyWorker(entry: string): pdfjs.PDFWorker {
  const src = new URL(entry, location.href).href;
  const code = `
    const D = globalThis.ImageDecoder;
    if (D) globalThis.ImageDecoder = class extends D {
      constructor(o) { super(o); postMessage({ __spy: "decode", type: o.type }); }
    };
    import(${JSON.stringify(src)});`;
  const w = new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })), { type: "module" });
  w.addEventListener("message", (e) => { if (e.data?.__spy === "decode") decodes++; });
  return new pdfjs.PDFWorker({ port: w as unknown as null });
}

async function render(url: string, imageDecoder: boolean, worker: pdfjs.PDFWorker, scale: number) {
  const doc = await pdfjs.getDocument({ url, worker, isImageDecoderSupported: imageDecoder }).promise;
  const page = await doc.getPage(1);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const t = performance.now();
  await page.render({ canvasContext: ctx, viewport }).promise;
  const ms = performance.now() - t;
  await doc.destroy();
  return { canvas, ms };
}

const jsWorker = new pdfjs.PDFWorker();
const rawWorker = spyWorker(workerUrl);
const appWorker = spyWorker("/src/pdf-jpeg-worker.ts");

function diff(a: HTMLCanvasElement, b: HTMLCanvasElement) {
  const pa = a.getContext("2d")!.getImageData(0, 0, a.width, a.height).data;
  const pb = b.getContext("2d")!.getImageData(0, 0, b.width, b.height).data;
  const hist = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < pa.length; i += 4) {
    const d = Math.max(Math.abs(pa[i] - pb[i]), Math.abs(pa[i + 1] - pb[i + 1]), Math.abs(pa[i + 2] - pb[i + 2]));
    hist[d]++;
    sum += d;
  }
  const n = pa.length / 4;
  const pct = (p: number) => { let c = 0; for (let d = 0; d < 256; d++) { c += hist[d]; if (c >= n * p) return d; } return 255; };
  let max = 255;
  while (max > 0 && hist[max] === 0) max--;
  return {
    sameSize: a.width === b.width && a.height === b.height,
    meanDiff: sum / n, p99: pct(0.99), p999: pct(0.999), maxDiff: max,
    over16Pct: (100 * hist.slice(17).reduce((x, y) => x + y, 0)) / n,
  };
}

(window as unknown as Record<string, unknown>).compare = async (url: string, scale = 1) => {
  const a = await render(url, false, jsWorker, scale);
  let before = decodes;
  const raw = await render(url, true, rawWorker, scale);
  const rawDecoded = decodes - before;
  before = decodes;
  const app = await render(url, true, appWorker, scale);
  const appDecoded = decodes - before;
  return {
    raw: { ...diff(a.canvas, raw.canvas), usedImageDecoder: rawDecoded },
    app: { ...diff(a.canvas, app.canvas), usedImageDecoder: appDecoded },
    jsMs: a.ms, rawMs: raw.ms, appMs: app.ms,
    jsPng: a.canvas.toDataURL("image/png"), rawPng: raw.canvas.toDataURL("image/png"), appPng: app.canvas.toDataURL("image/png"),
  };
};
(window as unknown as { ready: boolean }).ready = true;
