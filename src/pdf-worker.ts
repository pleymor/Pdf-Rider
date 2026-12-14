// pdf.js workers, started before they are needed. Each document has its own
// worker, as pdf.js does by default (a long image decode in one tab does not
// hold up another tab), but that worker is already running when the document
// opens: one is started when the app loads, and when it is taken the next one
// is started once the window is idle. pdf.js leaves a worker it was given
// running when the document is destroyed: whoever takes one destroys it.
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

let spare: pdfjs.PDFWorker | null = null;

function startSpare(): void {
  if (typeof Worker === "undefined" || (spare && !spare.destroyed)) return;
  spare = new pdfjs.PDFWorker();
}

/** Starts the next spare worker after the document that took one has started to draw. */
function startSpareLater(): void {
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  setTimeout(() => (ric ? ric(startSpare, { timeout: 2000 }) : startSpare()), 1000);
}

/** A running pdf.js worker for one document, to destroy after it; undefined where there are no workers (unit tests). */
export function takePdfWorker(): pdfjs.PDFWorker | undefined {
  if (typeof Worker === "undefined") return undefined;
  const worker = spare && !spare.destroyed ? spare : new pdfjs.PDFWorker();
  spare = null;
  startSpareLater();
  return worker;
}

/** Opens a PDF on `worker` (from takePdfWorker). */
export function openPdf(src: { url: string; password?: string }, worker: pdfjs.PDFWorker | undefined): pdfjs.PDFDocumentLoadingTask {
  return pdfjs.getDocument({ ...src, worker });
}

// The first one loads while the app starts up and reads its arguments.
startSpare();
