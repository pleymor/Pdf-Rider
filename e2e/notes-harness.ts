// End-to-end harness for sticky notes (the Note tool): mounts the real
// PdfViewer, its overlays and note layers, the AnnotationStore and the undo
// history on a synthetic two-page PDF (page 2 turned a quarter by /Rotate),
// wired as main.ts wires them. Not part of the app build.
import { PdfViewer } from "../src/pdf-viewer";
import { AnnotationStore } from "../src/annotation-store";
import { AnnotationHistory } from "../src/annotation-history";
import { defaultToolState, type ToolKind } from "../src/models";
import { noteSpotInView } from "../src/notes";

function buildPdf(): Uint8Array<ArrayBuffer> {
  const objs: string[] = [];
  const add = (s: string) => { objs.push(s); return objs.length; };
  const catalog = add("");
  const pages = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const kids: number[] = [];
  for (let p = 1; p <= 2; p++) {
    const text = `BT /F1 14 Tf 60 780 Td (Page ${p}: pin a note on me) Tj ET`;
    const stream = add(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
    const rotate = p === 2 ? " /Rotate 90" : "";
    kids.push(add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 595 842]${rotate} /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${stream} 0 R >>`));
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
const history = new AnnotationHistory();
const viewer = new PdfViewer();
viewer.setup(toolState, store, new Map(), () => {});
viewer.onResizeCb = () => viewer.reflow();
const wired = new WeakSet<object>();
let dirty = 0;
viewer.onLayoutChanged((views) => {
  for (const pv of views) {
    if (!wired.has(pv.overlay)) {
      wired.add(pv.overlay);
      // As main.ts (wirePageOverlay): a note placed, the tool goes back to Select.
      pv.overlay.onAnnotationCreated((a) => { history.push(store.getAll()); store.add(a); dirty++; setTool("select"); });
      pv.overlay.onBeforeModify(() => history.push(store.getAll()));
      pv.overlay.onAnnotationMoved(() => { dirty++; });
      pv.overlay.onAnnotationRemoved((a) => { store.removeRef(a); dirty++; });
    }
    pv.overlay.setStyle(toolState);
  }
});

/** As main.ts on tool-change: the tool for every page. */
function setTool(tool: ToolKind): void {
  toolState.tool = tool;
  for (const pv of viewer.pageViews) { pv.overlay.setStyle(toolState); pv.overlay.setTool(tool); }
}

function sync(): void {
  for (const pv of viewer.pageViews) {
    if (pv.rendered && pv.viewport) pv.overlay.syncToPage(pv.pageNum, viewer.scale, pv.viewport.height / viewer.scale, store.getForPage(pv.pageNum), pv.viewport);
  }
}

/** As main.ts (undo, redo, syncAllPageOverlays). */
function undo(): void {
  const prev = history.undo(store.getAll());
  if (prev) { store.replaceAll(prev); sync(); }
}
function redo(): void {
  const next = history.redo(store.getAll());
  if (next) { store.replaceAll(next); sync(); }
}

/** As main.ts on "note-place" (the Note tool pressed from the keyboard). */
function placeInView(): void {
  setTool("note");
  const pv = viewer.pageViews.find((p) => p.pageNum === viewer.currentPage);
  const view = document.getElementById("viewer-scroll")!;
  const spot = pv?.rendered ? noteSpotInView(pv.wrapper.getBoundingClientRect(), view.getBoundingClientRect()) : null;
  if (pv && spot) pv.overlay.placeNote(...spot);
}

// ?pdf=URL: open that file instead (a copy saved or flattened by the Rust
// writer: then nothing is in the store, pdf.js reads what the file holds).
const pdf = buildPdf();
const url = new URLSearchParams(location.search).get("pdf") ?? URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
await (viewer as unknown as { _openDoc(u: string): Promise<void> })._openDoc(url);
let bin = "";
for (const b of pdf) bin += String.fromCharCode(b);

/** The annotations pdf.js reads on page `n` of the open file (as another reader sees them). */
async function fileAnnotations(n: number): Promise<unknown[]> {
  const doc = (viewer as unknown as { pdfDoc: { getPage(n: number): Promise<{ getAnnotations(o: object): Promise<unknown[]> }> } }).pdfDoc;
  const page = await doc.getPage(n);
  return JSON.parse(JSON.stringify(await page.getAnnotations({ intent: "display" })));
}

(window as unknown as { harness: unknown }).harness = {
  viewer, store, history, setTool, placeInView, undo, redo, fileAnnotations, pdfBase64: btoa(bin),
  get dirty() { return dirty; },
  ready: true,
};
