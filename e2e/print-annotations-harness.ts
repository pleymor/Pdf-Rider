// End-to-end harness for "annotations missing from the print preview and the
// printout": mounts the real PdfViewer on a synthetic PDF that carries every
// kind of annotation the app deals with, wired like main.ts does:
//   - annotations written by other tools, in the PDF itself: a highlight and
//     an ink drawing (each with an appearance stream and the Print flag);
//   - form fields: a text field and a checkbox, empty in the file, filled in
//     the app (formValues, as the form layer records them);
//   - PDF Rider annotations, held by the AnnotationStore and drawn by the
//     overlay (on opening a file, the saved ones are read into the store and
//     their burned copy is stripped from the displayed PDF, so saved and
//     unsaved ones go the same way): rectangle, circle, text, an image
//     signature and a drawn (vector) signature.
// The driver (print-annotations.e2e.mjs) renders the page as the print
// preview and as the printer gets it and looks for each annotation's ink.
// Not part of the app build.
import { PdfViewer } from "../src/pdf-viewer";
import { AnnotationStore } from "../src/annotation-store";
import { defaultToolState, type Annotation } from "../src/models";
import { signatureVector } from "../src/signature-ink";

const enc = new TextEncoder();

/** A one-page A4 PDF with third-party annotations and two empty form fields. */
function buildPdf(): Uint8Array<ArrayBuffer> {
  const objs: string[] = [];
  const add = (s: string) => { objs.push(s); return objs.length; };
  const stream = (dict: string, body: string) => `<< ${dict} /Length ${body.length} >>\nstream\n${body}\nendstream`;
  const catalog = add("");
  const pages = add("");
  const page = add("");
  const helv = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const content = add(stream("", "BT /F1 12 Tf 50 800 Td (Synthetic print test) Tj ET"));
  // Highlight (yellow) over [50 700 250 720], ink (green) over [300 700 500 720]
  const hlAp = add(stream("/Type /XObject /Subtype /Form /BBox [0 0 200 20]", "1 1 0 rg 0 0 200 20 re f"));
  const hl = add(`<< /Type /Annot /Subtype /Highlight /F 4 /Rect [50 700 250 720] /C [1 1 0] /QuadPoints [50 720 250 720 50 700 250 700] /AP << /N ${hlAp} 0 R >> >>`);
  const inkAp = add(stream("/Type /XObject /Subtype /Form /BBox [0 0 200 20]", "0 0.6 0 RG 6 w 3 10 m 197 10 l S"));
  const ink = add(`<< /Type /Annot /Subtype /Ink /F 4 /Rect [300 700 500 720] /C [0 0.6 0] /InkList [[303 710 497 710]] /AP << /N ${inkAp} 0 R >> >>`);
  // Text field "name" [50 600 250 630] and checkbox "agree" [300 600 320 620], both empty
  const tx = add(`<< /Type /Annot /Subtype /Widget /F 4 /FT /Tx /T (name) /Rect [50 600 250 630] /DA (/Helv 18 Tf 0 g) /P ${page} 0 R >>`);
  const on = add(stream("/Type /XObject /Subtype /Form /BBox [0 0 20 20]", "0 g 2 2 16 16 re f"));
  const off = add(stream("/Type /XObject /Subtype /Form /BBox [0 0 20 20]", ""));
  const cb = add(`<< /Type /Annot /Subtype /Widget /F 4 /FT /Btn /T (agree) /Rect [300 600 320 620] /V /Off /AS /Off /MK << >> /AP << /N << /Yes ${on} 0 R /Off ${off} 0 R >> >> /P ${page} 0 R >>`);
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R /AcroForm << /Fields [${tx} 0 R ${cb} 0 R] /DA (/Helv 0 Tf 0 g) /DR << /Font << /Helv ${helv} 0 R >> >> >> >>`;
  objs[pages - 1] = `<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`;
  objs[page - 1] = `<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${helv} 0 R >> >> /Contents ${content} 0 R /Annots [${hl} 0 R ${ink} 0 R ${tx} 0 R ${cb} 0 R] >>`;
  let out = "%PDF-1.7\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return enc.encode(out);
}

/** A solid dark blue PNG (base64, no data: prefix), as an image signature. */
function solidPng(): string {
  const c = document.createElement("canvas");
  c.width = 60; c.height = 20;
  const g = c.getContext("2d")!;
  g.fillStyle = "rgb(20, 40, 160)";
  g.fillRect(0, 0, 60, 20);
  return c.toDataURL("image/png").split(",")[1];
}

/** PDF Rider annotations on page 1, each in its own colour and place (PDF points). */
const annotations: Annotation[] = [
  { kind: "rect", page: 1, x: 50, y: 400, width: 150, height: 80, color: { r: 220, g: 0, b: 0 }, strokeWidth: 4 },
  { kind: "circle", page: 1, x: 300, y: 400, width: 150, height: 80, color: { r: 0, g: 0, b: 220 }, strokeWidth: 4 },
  { kind: "text", page: 1, x: 50, y: 330, width: 300, content: "MMMMMMMM", color: { r: 200, g: 0, b: 200 },
    fontSize: 28, bold: true, italic: false, underline: false, alignment: "left" },
  { kind: "signature", page: 1, x: 50, y: 150, width: 150, height: 50, imageData: solidPng() },
  { kind: "signature", page: 1, x: 300, y: 150, width: 150, height: 50, imageData: "",
    // A thick zigzag drawn on a 300 px pad
    vector: signatureVector([Array.from({ length: 31 }, (_, i) => [10 + i * 9, i % 2 ? 20 : 80] as [number, number])], 300) },
];

const store = new AnnotationStore();
for (const a of annotations) store.add(a);
// Filled in the app, not yet saved (what the form layer records)
const formValues = new Map<string, string>([["name", "HELLO WORLD"], ["agree", "true"]]);

const viewer = new PdfViewer();
viewer.setup(defaultToolState(), store, formValues, (n, v) => formValues.set(n, v));
const url = URL.createObjectURL(new Blob([buildPdf()], { type: "application/pdf" }));
// load() goes through Tauri's asset protocol; the harness opens the blob directly.
await (viewer as unknown as { _openDoc(u: string): Promise<void> })._openDoc(url);
(window as unknown as { harness: unknown }).harness = { viewer, ready: true };
