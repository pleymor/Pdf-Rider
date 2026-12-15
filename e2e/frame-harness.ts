// End-to-end harness for small windows: the app's real markup (index.html's
// body, without main.ts, which needs Tauri), with the real title bar, tool
// rail, context bar and viewer mounted on it as main.ts mounts them, on a
// synthetic PDF. The driver (small-window.e2e.mjs) resizes it down to the
// minimum window size and checks that every part stays usable.
// Not part of the app build.
import { DocTab } from "../src/doc-tab";
import { TabStrip } from "../src/tab-strip";
import { Toolbar } from "../src/toolbar";
import { TitleBar, type WindowControls } from "../src/titlebar";
import { ToolRail } from "../src/rail";
import { getTranslations, applyTranslationsToDOM } from "../src/i18n";
import { defaultToolState } from "../src/models";
import { SettingsModal } from "../src/settings";
import { PageManagerModal } from "../src/page-manager";

const html = await (await fetch("/index.html")).text();
const doc = new DOMParser().parseFromString(html, "text/html");
doc.querySelectorAll("script").forEach((s) => s.remove());
document.body.replaceChildren(...Array.from(doc.body.childNodes).map((n) => document.importNode(n, true)));

function buildPdf(): Uint8Array<ArrayBuffer> {
  const objs: string[] = [];
  const add = (s: string) => { objs.push(s); return objs.length; };
  const catalog = add(""), pages = add("");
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

const fakeWindow: WindowControls = {
  minimize: async () => {}, toggleMaximize: async () => {}, close: async () => {},
  isMaximized: async () => false, onResized: async () => () => {}, setTitle: async () => {},
};
const toolbar = new Toolbar();
const titleBar = new TitleBar(fakeWindow);
const rail = new ToolRail(document.getElementById("rail")!);
// One document in its tab, as main.ts shows it: its scroller in #panes, and a
// second tab in the title bar's tab strip.
const tab = new DocTab("harness-1", "C:\\Docs\\Synthetic report.pdf");
document.getElementById("panes")!.prepend(tab.scrollEl);
tab.scrollEl.hidden = false;
const viewer = tab.viewer;
const noop = () => {};
new TabStrip(document.getElementById("tabstrip")!, {
  activate: noop, close: noop, add: noop, move: noop, splitRight: noop, detach: noop, closeOthers: noop, showInFolder: noop,
}).render([
  { id: "harness-1", path: tab.filePath, dirty: true, active: true, shown: true },
  { id: "harness-2", path: "C:\\Docs\\Another synthetic file.pdf", dirty: false, active: false, shown: false },
]);
viewer.onResizeCb = () => viewer.reflow();
const settings = new SettingsModal();
const pages = new PageManagerModal();

/** Document open, as main.ts shows it (showDocumentChrome). */
async function openDocument(): Promise<void> {
  const url = URL.createObjectURL(new Blob([buildPdf()], { type: "application/pdf" }));
  await (viewer as unknown as { _openDoc(u: string): Promise<void> })._openDoc(url);
  document.getElementById("welcome-screen")?.classList.add("hidden");
  document.getElementById("app")!.classList.remove("no-rail");
  toolbar.setLoaded(true);
  toolbar.updatePageInfo(1, 3);
  toolbar.setDirty(true);
  toolbar.setHistoryState(true, true);
  titleBar.setDocument("C:\\Users\\someone\\Documents\\synthetic.pdf");
}

function setLang(lang: string): void {
  const t = getTranslations(lang);
  toolbar.applyTranslations(t);
  titleBar.applyTranslations(t);
  rail.applyTranslations(t);
}

type Mode = "read" | "select" | "shape" | "text";
function setMode(mode: Mode): void {
  toolbar.setAnnotationMode(mode !== "read");
  toolbar.hideTextStyles();
  toolbar.hideShapeStyles();
  if (mode === "shape") toolbar.showShapeStyles(defaultToolState());
  if (mode === "text") toolbar.showTextStyles(defaultToolState());
}

/** Shows one side sheet (as sheet.ts does) or none. */
function showSheet(id: string | null): void {
  document.querySelectorAll<HTMLElement>(".sheet").forEach((s) => s.classList.toggle("hidden", s.id !== id));
}

type View = "welcome" | "read" | "annotate" | "settings" | "pages" | `sheet:${string}`;
/** Puts the window in one of the app's views, the way main.ts gets there. */
async function showView(view: View): Promise<void> {
  showSheet(null);
  if (settings.isOpen()) settings.close(false);
  if (pages.isOpen()) pages.close();
  const welcome = view === "welcome";
  document.getElementById("welcome-screen")!.classList.toggle("hidden", !welcome);
  document.getElementById("app")!.classList.toggle("no-rail", welcome);
  toolbar.setLoaded(!welcome);
  setMode(view === "annotate" ? "text" : "read");
  if (view === "settings") settings.open();
  if (view === "pages") await pages.open(viewer.document!, viewer.pageCount);
  if (view.startsWith("sheet:")) showSheet(view.slice(6));
}

/** The interface language as Settings sets it: the language list, then every translated label. */
function setAppLang(lang: string): void {
  const sel = document.getElementById("settings-lang") as HTMLSelectElement;
  sel.value = lang;
  sel.dispatchEvent(new Event("change"));
  setLang(lang);
  applyTranslationsToDOM(getTranslations(lang));
}

/** The theme in effect, as theme.ts sets it. */
function setTheme(theme: "light" | "dark"): void {
  document.documentElement.dataset["theme"] = theme;
}

(window as unknown as { harness: unknown }).harness = { toolbar, titleBar, rail, viewer, openDocument, setLang, setAppLang, setTheme, setMode, showSheet, showView, ready: true };
