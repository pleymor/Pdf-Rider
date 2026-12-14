// One pdf.js worker for the whole window, started when the app loads (not
// when the first document opens) and shared by every document: each tab, the
// Merge/Split thumbnails, a reopened file. A document given its worker leaves
// it running when it is destroyed.
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

let shared: pdfjs.PDFWorker | null = null;

/** The shared worker (a new one if the previous one was destroyed); undefined where there are no workers (unit tests). */
export function pdfWorker(): pdfjs.PDFWorker | undefined {
  if (typeof Worker === "undefined") return undefined;
  if (!shared || shared.destroyed) shared = new pdfjs.PDFWorker();
  return shared;
}

// Start it now: it loads while the app starts up and reads its arguments.
pdfWorker();
