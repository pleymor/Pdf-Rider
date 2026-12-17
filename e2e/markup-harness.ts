// End-to-end harness for text markup (highlight, underline, strike through):
// mounts the real PdfViewer, its overlays and the AnnotationStore on a
// synthetic two-page PDF of known lines, and marks text selections as the app
// does (main.ts: the tool in hand, mouseup, or text selected before picking
// the tool). Not part of the app build.
import { PdfViewer } from "../src/pdf-viewer";
import { AnnotationStore } from "../src/annotation-store";
import { defaultToolState, type Annotation, type ToolKind } from "../src/models";
import { isMarkupTool, markSelection } from "../src/text-markup";

/** Lines of 14 pt Helvetica at x 60, baselines 780, 756, 732… (24 pt apart). */
export const LINE = { x: 60, size: 14, top: 780, step: 24, count: 8 };
const TEXT = (p: number, i: number) => `Page ${p} line ${i + 1}: the quick brown fox jumps over the lazy dog`;

function buildPdf(): Uint8Array<ArrayBuffer> {
  const objs: string[] = [];
  const add = (s: string) => { objs.push(s); return objs.length; };
  const catalog = add("");
  const pages = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const kids: number[] = [];
  for (let p = 1; p <= 3; p++) {
    // Page 3 is a "scan" after text recognition: a grey picture of lines and,
    // under it, the recognized words as invisible text (3 Tr, one Tm per
    // word), as src-tauri/src/pdf/ocr_text.rs writes them.
    const text = p < 3
      ? Array.from({ length: LINE.count }, (_, i) =>
        `BT /F1 ${LINE.size} Tf ${LINE.x} ${LINE.top - i * LINE.step} Td (${TEXT(p, i)}) Tj ET`).join("\n")
      : "0.55 g " + Array.from({ length: LINE.count }, (_, i) => `${LINE.x} ${LINE.top - i * LINE.step} 380 10 re`).join(" ") + " f\nBT 3 Tr\n" +
        Array.from({ length: LINE.count }, (_, i) => TEXT(p, i).split(" ").map((w, k) =>
          `/F1 1 Tf ${LINE.size} 0 0 ${LINE.size} ${LINE.x + k * 48} ${LINE.top - i * LINE.step} Tm (${w}) Tj`).join("\n")).join("\n") + "\nET";
    const stream = add(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${stream} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pages} 0 R >>`;
  objs[pages - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

const toolState = defaultToolState();
const store = new AnnotationStore();
const viewer = new PdfViewer();
viewer.setup(toolState, store, new Map(), () => {});
viewer.onResizeCb = () => viewer.reflow();
let selected: Annotation | null = null;
const wired = new WeakSet<object>();
viewer.onLayoutChanged((views) => {
  for (const pv of views) {
    if (!wired.has(pv.overlay)) {
      wired.add(pv.overlay);
      pv.overlay.onAnnotationCreated((a) => store.add(a));
      pv.overlay.onAnnotationRemoved((a) => store.removeRef(a));
      pv.overlay.onMarkupAnnotationSelected((a) => { selected = a; });
    }
    pv.overlay.setStyle(toolState);
  }
});

const scroller = document.getElementById("viewer-scroll")!;
const markNow = () => {
  const t = toolState.tool;
  if (isMarkupTool(t)) markSelection(getSelection(), scroller, viewer.pageViews, t, toolState.markupColors[t]);
};
document.addEventListener("mouseup", () => { if (isMarkupTool(toolState.tool)) setTimeout(markNow, 0); });

/** As main.ts on tool-change: the tool for every page, and a selection made before is marked. */
function setTool(tool: ToolKind): void {
  toolState.tool = tool;
  for (const pv of viewer.pageViews) { pv.overlay.setStyle(toolState); pv.overlay.setTool(tool); }
  markNow();
}

function recolor(r: number, g: number, b: number): void {
  if (selected?.kind !== "markup") return;
  const pv = viewer.pageViews[selected.page - 1];
  pv.overlay.applyMarkupAnnotationColor(selected, { r, g, b });
}

// ?pdf=URL: open that file instead (a copy saved or flattened by the Rust
// writer: then nothing is in the store, pdf.js draws what the file holds).
const pdf = buildPdf();
const url = new URLSearchParams(location.search).get("pdf") ?? URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
await (viewer as unknown as { _openDoc(u: string): Promise<void> })._openDoc(url);
let bin = "";
for (const b of pdf) bin += String.fromCharCode(b);
(window as unknown as { harness: unknown }).harness = {
  viewer, store, setTool, recolor, line: LINE, text: TEXT, pdfBase64: btoa(bin),
  get selected() { return selected; },
  ready: true,
};
