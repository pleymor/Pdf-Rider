// pdf.js workers, started before they are needed. Each document has its own
// worker, as pdf.js does by default (a long image decode in one tab does not
// hold up another tab), but that worker is already running when the document
// opens: one is started when the app loads, and when it is taken the next one
// is started once the window is idle. pdf.js leaves a worker it was given
// running when the document is destroyed: whoever takes one destroys it.
//
// The workers decode JPEGs with the browser's decoder, several times faster
// than pdf.js's own (scans, photos), except where it would draw them
// differently (pdf-jpeg-worker.ts, jpeg-decoder-guard.ts).
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

let spare: pdfjs.PDFWorker | null = null;
/** Workers running pdf-jpeg-worker.ts, the only ones allowed the browser's JPEG decoder. */
const guarded = new WeakSet<pdfjs.PDFWorker>();
/** pdf-jpeg-worker.ts failed to load once: pdf.js's plain worker from then on. */
let guardFailed = false;

function newWorker(): pdfjs.PDFWorker {
  if (!guardFailed) try {
    const port = new Worker(new URL("./pdf-jpeg-worker.ts", import.meta.url), { type: "module" });
    const worker = new pdfjs.PDFWorker({ port: port as unknown as null });
    // An error before pdf.js said it was ready: the module could not load.
    // A document already on this worker fails to open like any worker error;
    // the next ones get pdf.js's plain worker.
    let ready = false;
    const onMessage = (e: MessageEvent) => {
      if ((e.data as { action?: string } | null)?.action !== "ready") return;
      ready = true;
      port.removeEventListener("message", onMessage);
    };
    port.addEventListener("message", onMessage);
    port.addEventListener("error", () => {
      if (ready) return;
      guardFailed = true;
      guarded.delete(worker);
      if (spare === worker) spare = null;
      worker.destroy();
    });
    guarded.add(worker);
    return worker;
  } catch {
    guardFailed = true;
  }
  return new pdfjs.PDFWorker();
}

function startSpare(): void {
  if (typeof Worker === "undefined" || (spare && !spare.destroyed)) return;
  spare = newWorker();
}

/** Starts the next spare worker after the document that took one has started to draw. */
function startSpareLater(): void {
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  setTimeout(() => (ric ? ric(startSpare, { timeout: 2000 }) : startSpare()), 1000);
}

/** A running pdf.js worker for one document, to destroy after it; undefined where there are no workers (unit tests). */
export function takePdfWorker(): pdfjs.PDFWorker | undefined {
  if (typeof Worker === "undefined") return undefined;
  const worker = spare && !spare.destroyed ? spare : newWorker();
  spare = null;
  startSpareLater();
  return worker;
}

/** Opens a PDF on `worker` (from takePdfWorker). */
export function openPdf(src: { url: string; password?: string }, worker: pdfjs.PDFWorker | undefined): pdfjs.PDFDocumentLoadingTask {
  // pdf.js keeps the browser's JPEG decoder off under Chromium (WebView2)
  // unless told otherwise; only a guarded worker may use it.
  return pdfjs.getDocument({ ...src, worker, isImageDecoderSupported: worker !== undefined && guarded.has(worker) });
}

// The first one loads while the app starts up and reads its arguments.
startSpare();
