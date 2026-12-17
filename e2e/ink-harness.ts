// End-to-end harness for freehand drawing (the Draw tool: pen and eraser):
// mounts the real PdfViewer, its overlays, the AnnotationStore and the undo
// history on a synthetic two-page PDF (page 2 turned a quarter by /Rotate),
// wired as main.ts wires them. Not part of the app build.
import { PdfViewer } from "../src/pdf-viewer";
import { AnnotationStore } from "../src/annotation-store";
import { AnnotationHistory } from "../src/annotation-history";
import { defaultToolState, type Annotation, type InkNib, type ToolKind } from "../src/models";

function buildPdf(): Uint8Array<ArrayBuffer> {
  const objs: string[] = [];
  const add = (s: string) => { objs.push(s); return objs.length; };
  const catalog = add("");
  const pages = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const kids: number[] = [];
  for (let p = 1; p <= 2; p++) {
    const text = `BT /F1 14 Tf 60 780 Td (Page ${p}: draw on me) Tj ET`;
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
toolState.color = { r: 0x1e, g: 0x3a, b: 0x8a };
const store = new AnnotationStore();
const history = new AnnotationHistory();
const viewer = new PdfViewer();
viewer.setup(toolState, store, new Map(), () => {});
viewer.onResizeCb = () => viewer.reflow();
let selected: Annotation | null = null;
const wired = new WeakSet<object>();
viewer.onLayoutChanged((views) => {
  for (const pv of views) {
    if (!wired.has(pv.overlay)) {
      wired.add(pv.overlay);
      // As main.ts (wirePageOverlay).
      pv.overlay.onAnnotationCreated((a) => { history.push(store.getAll()); store.add(a); });
      pv.overlay.onBeforeModify(() => history.push(store.getAll()));
      pv.overlay.onAnnotationRemoved((a) => store.removeRef(a));
      pv.overlay.onInkAnnotationSelected((a) => { selected = a; });
    }
    pv.overlay.setStyle(toolState);
  }
});

/** As main.ts on tool-change: the tool for every page. */
function setTool(tool: ToolKind): void {
  toolState.tool = tool;
  for (const pv of viewer.pageViews) { pv.overlay.setStyle(toolState); pv.overlay.setTool(tool); }
}

/** As main.ts on style-change: the pen's colour and width, or the selected drawing's. */
function setStyle(r: number, g: number, b: number, inkWidth: number, inkNib: InkNib = toolState.inkNib): void {
  Object.assign(toolState, { color: { r, g, b }, inkWidth, inkNib });
  for (const pv of viewer.pageViews) pv.overlay.setStyle(toolState);
  if (selected?.kind === "ink") viewer.pageViews[selected.page - 1].overlay.applyInkAnnotationStyle(selected, toolState.color, inkWidth, inkNib);
}

/** As main.ts (undo, syncAllPageOverlays). */
function undo(): void {
  const prev = history.undo(store.getAll());
  if (!prev) return;
  store.replaceAll(prev);
  for (const pv of viewer.pageViews) {
    if (pv.rendered && pv.viewport) pv.overlay.syncToPage(pv.pageNum, viewer.scale, pv.viewport.height / viewer.scale, store.getForPage(pv.pageNum), pv.viewport);
  }
}

// ?pdf=URL: open that file instead (a copy saved or flattened by the Rust
// writer: then nothing is in the store, pdf.js draws what the file holds).
const pdf = buildPdf();
const url = new URLSearchParams(location.search).get("pdf") ?? URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
await (viewer as unknown as { _openDoc(u: string): Promise<void> })._openDoc(url);
let bin = "";
for (const b of pdf) bin += String.fromCharCode(b);
(window as unknown as { harness: unknown }).harness = {
  viewer, store, history, setTool, setStyle, undo, pdfBase64: btoa(bin),
  get selected() { return selected; },
  ready: true,
};
