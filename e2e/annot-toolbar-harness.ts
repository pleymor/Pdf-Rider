// End-to-end harness for "the annotation toolbar displays badly in a narrow
// window": mounts the real Toolbar (context bar) in the app's frame (title
// bar, tool rail, work area, app CSS) above the real PdfViewer showing a
// synthetic PDF, in annotate mode. The driver (annot-toolbar.e2e.mjs) puts it
// in each state the app shows (no style, shape styles, text styles), in a few
// languages, at several window widths and pixel ratios, and checks that every
// control can be seen and reached. Not part of the app build.
import { PdfViewer } from "../src/pdf-viewer";
import { Toolbar } from "../src/toolbar";
import { getTranslations } from "../src/i18n";
import { defaultToolState } from "../src/models";

function buildPdf(): Uint8Array<ArrayBuffer> {
  const objs: string[] = [];
  const add = (s: string) => { objs.push(s); return objs.length; };
  const catalog = add("");
  const pages = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids: number[] = [];
  for (let p = 1; p <= 3; p++) {
    const text = Array.from({ length: 20 }, (_, i) => `BT /F1 12 Tf 50 ${780 - i * 24} Td (Synthetic page ${p}, line ${i + 1}) Tj ET`).join("\n");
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

const toolbar = new Toolbar();
const viewer = new PdfViewer();
viewer.onResizeCb = () => viewer.reflow();
const url = URL.createObjectURL(new Blob([buildPdf()], { type: "application/pdf" }));
await (viewer as unknown as { _openDoc(u: string): Promise<void> })._openDoc(url);
toolbar.setLoaded(true);
toolbar.updatePageInfo(1, 3);
toolbar.setAnnotationMode(true);
toolbar.setDirty(true);
toolbar.setHistoryState(true, false);

type State = "select" | "shape" | "text" | "markup" | "ink";

/** Shows the controls the app shows for a tool (main.ts: tool-change, selection). */
function setState(state: State): void {
  const s = defaultToolState();
  toolbar.hideTextStyles();
  toolbar.hideShapeStyles();
  toolbar.hideMarkupStyles();
  toolbar.hideInkStyles();
  if (state === "shape") toolbar.showShapeStyles(s);
  if (state === "text") toolbar.showTextStyles(s);
  if (state === "markup") toolbar.showMarkupStyles("highlight", s.markupColors.highlight);
  if (state === "ink") toolbar.showInkStyles(s, "ink");
}

function setLang(lang: string): void {
  const t = getTranslations(lang);
  document.documentElement.lang = lang;
  toolbar.applyTranslations(t);
}

(window as unknown as { harness: unknown }).harness = { toolbar, viewer, setState, setLang, ready: true };
