// The pdf.js worker of the app: pdf.js's own worker, with the browser's JPEG
// decoder guarded (jpeg-decoder-guard.ts). pdf.js reaches ImageDecoder only
// when it decodes an image, after this module has run.
import { installJpegDecoderGuard } from "./jpeg-decoder-guard";
import "pdfjs-dist/build/pdf.worker.min.mjs";

installJpegDecoderGuard(globalThis as never);
