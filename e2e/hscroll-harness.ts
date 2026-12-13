// End-to-end harness for the horizontal scrollbar bug: mounts the real
// PdfViewer (app CSS, lazy rendering, ResizeObserver wired like main.ts does
// at the default zoom) on a synthetic invoice-like PDF whose later pages carry
// text items that run past the right edge of the page, as some generated
// invoices do (long runs of spaces, trailing columns). Not part of the app build.
import { PdfViewer } from "../src/pdf-viewer";

type Run = [number, number, number, string];

/** A minimal A4 PDF; each page is a list of [x, y, size, text] runs in Helvetica, plus raw operators. */
function buildPdf(pages: Array<{ runs: Run[]; raw?: string }>): Uint8Array<ArrayBuffer> {
  const objs: string[] = [];
  const add = (s: string) => { objs.push(s); return objs.length; };
  const catalog = add("");
  const pagesObj = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids: number[] = [];
  for (const { runs, raw } of pages) {
    const esc = (t: string) => t.replace(/[\\()]/g, (c) => "\\" + c);
    const content = runs.map(([x, y, s, t]) => `BT /F1 ${s} Tf ${x} ${y} Td (${esc(t)}) Tj ET`).concat(raw ? [raw] : []).join("\n");
    const stream = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${stream} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

function body(lines: number): Run[] {
  return Array.from({ length: lines }, (_, i) => [50, 780 - i * 22, 11, `Line ${i + 1} of the synthetic invoice`] as Run);
}

// A label and its value 200 pt apart on one line, drawn under a 0.1 scale
// (some invoice generators work in tenths of a point). pdf.js reports the gap
// as a single " " text item whose width is not scaled back: 2000 pt wide, far
// past the 595 pt page, and the text layer stretches its span to that width.
const wideGap = "q 0.1 0 0 0.1 0 0 cm BT /F1 90 Tf 1000 3000 Td (Label) Tj 2000 0 Td (Value) Tj ET Q";

const pdf = buildPdf([
  { runs: body(30) },                  // page 1: nothing past the page edge
  { runs: body(20), raw: wideGap },    // pages 2-3: one wide whitespace item each
  { runs: body(10), raw: wideGap },
]);

const viewer = new PdfViewer();
// Same wiring as main.ts at the default zoom (fitMode "none").
viewer.onResizeCb = () => viewer.reflow();

// ?pdf=URL opens another document instead (the driver's PDF=path option).
const url = new URLSearchParams(location.search).get("pdf")
  ?? URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
// Count page renders, to check that a resize which changes no page size
// (e.g. a scrollbar showing up) does not re-render the pages.
let renders = 0;
const v = viewer as unknown as { _renderPage(p: unknown): Promise<void> };
const renderPage = v._renderPage.bind(viewer);
v._renderPage = (p) => { renders++; return renderPage(p); };
Object.defineProperty(window, "renders", { get: () => renders });

// load() goes through Tauri's asset protocol; the harness opens the blob directly.
await (viewer as unknown as { _openDoc(u: string): Promise<void> })._openDoc(url);
(window as unknown as { harness: unknown }).harness = { viewer, ready: true };
