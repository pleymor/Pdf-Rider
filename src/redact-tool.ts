// Redact (File › Redact…, rail): the marks each document carries, the sheet
// that lists them, the layer that draws them on the pages, and "Apply
// redactions…", which writes a new file without what lies under them
// (src-tauri pdf/redact). The open document is never changed. A page whose
// marks cannot be cut out of its content is saved as a picture, and only
// after the user agreed: it is drawn here by pdf.js, the marks blacked out.

import { AnnotationMode, type PDFDocumentProxy } from "pdfjs-dist";
import { RedactMarks, findInPage, forBackend, textUnder, termsOf, type Measure, type PdfRect, type TextItemLike } from "./redact";
import { RedactLayer, type PageLike } from "./redact-layer";
import { RedactSheet } from "./redact-sheet";
import { fill, plural, type Translations } from "./i18n";
import { errorText } from "./print-errors";
import { samePath } from "./cleanup";
import { applyRedactions, redactionPlan, type Lock, type RedactRaster } from "./tauri-bridge";
import type { Annotation, FormFieldValue } from "./models";

/** What Redact needs of a tab (doc-tab.ts DocTab). */
export interface RedactTab {
  id: string;
  filePath: string;
  loadPath: string;
  lock: Lock | null;
  scrollEl: HTMLElement;
  formValues: Map<string, FormFieldValue["value"]>;
  store: { getAll(): Annotation[] };
  viewer: { document: PDFDocumentProxy | null; pageViews: PageLike[]; currentPage: number; isLoaded(): boolean };
  currentView(): { rotation: number };
}

export interface RedactDeps {
  tr(): Partial<Translations>;
  current(): RedactTab;
  /** The Save As dialog for a copy "name - <suffix>.pdf" (null: cancelled). */
  pickCopyTarget(tab: RedactTab, suffix: string): Promise<string | null>;
  /** Asks a yes/no question. */
  confirm(text: string, title: string): Promise<boolean>;
  toast(text: string, error: boolean, lead?: string): void;
  /** The copy was saved: says so, with a way to show it. */
  saved(template: string, out: string): void;
  /** Annotation mode ends while marking. */
  leaveAnnotate(): void;
}

/**
 * Letter widths in the generic family pdf.js gives a run's font (sans-serif,
 * serif or monospace): where a letter sits in a run of text.
 */
let measureCtx: CanvasRenderingContext2D | null = null;
const measurer = (styles: Record<string, { fontFamily?: string }>): Measure => (s, item) => {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  if (!measureCtx) return 0;
  const family = (item.fontName && styles[item.fontName]?.fontFamily) || "sans-serif";
  measureCtx.font = `100px ${/^(sans-serif|serif|monospace)$/.test(family) ? family : "sans-serif"}`;
  return measureCtx.measureText(s).width;
};

/** Pages saved as pictures are drawn at this resolution. */
const RASTER_DPI = 150;

interface DocMarks { path: string; marks: RedactMarks; layer: RedactLayer }

export class RedactTool {
  readonly sheet = new RedactSheet();
  private readonly docs = new Map<string, DocMarks>();
  private shownFor: DocMarks | null = null;
  private busy = false;

  constructor(private readonly deps: RedactDeps) {
    this.sheet.onModeChange(m => this.shownFor?.layer.show(m));
    this.sheet.onFind(q => void this.find(q));
    this.sheet.onMarkPage(() => void this.markPage());
    this.sheet.onRemove(id => this.shownFor?.marks.remove(id));
    this.sheet.onClear(() => this.shownFor?.marks.clear());
    this.sheet.onApply(() => void this.apply());
    this.sheet.onClose(() => this.hideLayer());
    document.addEventListener("pointerup", () => this.markSelection());
    document.addEventListener("keyup", e => { if (e.shiftKey || e.key === "Shift") this.markSelection(); });
  }

  setTranslations(t: Partial<Translations>): void { this.sheet.setTranslations(t); }

  open(): void {
    const tab = this.deps.current();
    if (!tab.viewer.isLoaded() || !tab.viewer.document) return;
    this.deps.leaveAnnotate();
    this.sheet.open();
    this.follow(tab);
  }

  isOpen(): boolean { return this.sheet.isOpen(); }

  /** The active tab changed: the sheet works on its marks. */
  follow(tab: RedactTab): void {
    if (!this.sheet.isOpen()) return;
    const doc = this.docOf(tab);
    if (this.shownFor !== doc) this.hideLayer();
    this.shownFor = doc;
    doc.layer.show(this.sheet.mode());
    this.sheet.setMarks(doc.marks.all());
  }

  /** The tab closed: its marks go. */
  forget(tabId: string): void {
    const d = this.docs.get(tabId);
    if (d && d === this.shownFor) this.hideLayer();
    this.docs.delete(tabId);
  }

  private docOf(tab: RedactTab): DocMarks {
    let d = this.docs.get(tab.id);
    // Another document in the tab (reopened, reloaded): its marks start over.
    if (d && d.path !== tab.loadPath) { d.layer.hide(); d = undefined; }
    if (!d) {
      const marks = new RedactMarks();
      const layer = new RedactLayer(() => tab.viewer.pageViews, marks);
      layer.onArea((page, rect) => void this.mark(tab, page, [rect]));
      d = { path: tab.loadPath, marks, layer };
      const doc = d;
      marks.onChange(() => { if (this.shownFor === doc) this.sheet.setMarks(marks.all()); });
      tab.scrollEl.addEventListener("page-rendered", () => doc.layer.refresh());
      this.docs.set(tab.id, d);
    }
    return d;
  }

  private hideLayer(): void {
    this.shownFor?.layer.hide();
    this.shownFor = null;
  }

  private async pageText(tab: RedactTab, page: number): Promise<{ items: TextItemLike[]; view: number[]; measure: Measure }> {
    const p = await tab.viewer.document!.getPage(page);
    const content = await p.getTextContent();
    return { items: content.items.filter(i => "str" in i) as unknown as TextItemLike[], view: p.view, measure: measurer(content.styles) };
  }

  /** Marks `rects` on `page`, with the text each covers. */
  private async mark(tab: RedactTab, page: number, rects: PdfRect[]): Promise<void> {
    const d = this.docOf(tab);
    if (this.busy) return;
    let text: { items: TextItemLike[]; measure?: Measure } = { items: [] };
    try { text = await this.pageText(tab, page); } catch { /* no text: an area only */ }
    if (this.busy) return; // applying meanwhile: the marks are taken as they were
    for (const r of rects) d.marks.add({ page, ...r, text: textUnder(text.items, r, text.measure) });
  }

  /** Marking text: the selection made on the pages becomes marks. */
  private markSelection(): void {
    const d = this.shownFor;
    if (!d || this.busy || this.sheet.mode() !== "text") return;
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || this.sheet.isOpen() && document.getElementById("redact-modal")!.contains(sel.anchorNode)) return;
    const areas = d.layer.fromSelection(sel);
    if (!areas.length) return;
    sel.removeAllRanges();
    const tab = this.deps.current();
    const byPage = new Map<number, PdfRect[]>();
    for (const a of areas) byPage.set(a.page, [...(byPage.get(a.page) ?? []), a.rect]);
    for (const [page, rects] of byPage) void this.mark(tab, page, rects);
  }

  private async find(query: string): Promise<void> {
    const tab = this.deps.current();
    const doc = tab.viewer.document;
    if (!doc || this.busy) return;
    const d = this.docOf(tab);
    const t = this.deps.tr();
    let n = 0;
    for (let page = 1; page <= doc.numPages; page++) {
      let text: { items: TextItemLike[]; measure: Measure };
      try { text = await this.pageText(tab, page); } catch { continue; }
      for (const hit of findInPage(text.items, query, text.measure)) {
        for (const r of hit.rects) d.marks.add({ page, ...r, text: hit.text });
        n++;
      }
    }
    this.sheet.announce(n ? plural(t, "redactFoundOne", "redactFoundOther", n) : (t.redactNotFound ?? "Not found in this document."));
  }

  private async markPage(): Promise<void> {
    const tab = this.deps.current();
    if (!tab.viewer.document || this.busy) return;
    const page = tab.viewer.currentPage;
    const { view } = await this.pageText(tab, page);
    const [x0, y0, x1, y1] = view;
    await this.mark(tab, page, [{ x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0) }]);
  }

  private async apply(): Promise<void> {
    const tab = this.deps.current();
    const d = this.docs.get(tab.id);
    const t = this.deps.tr();
    if (this.busy) return;
    if (!d || !d.marks.size) { this.sheet.announce(t.redactNothing ?? "Mark something to redact first."); return; }
    const out = await this.deps.pickCopyTarget(tab, t.redactSuffix ?? "redacted");
    if (!out) return;
    if (samePath(out, tab.filePath)) {
      this.deps.toast(t.redactSameFile ?? "Save the redacted copy as a new file: the open document is not replaced.", true);
      return;
    }
    // Everything is taken from these marks, whatever happens on the pages meanwhile.
    const all = d.marks.all();
    const marks = forBackend(all);
    this.setBusy(true);
    this.sheet.announce(t.redactWorking ?? "Applying redactions…");
    try {
      const needs = [...new Set((await redactionPlan(tab.loadPath, marks)).map(n => n.page))].sort((a, b) => a - b);
      if (needs.length) {
        const ask = fill(t.redactRasterAsk ?? "On pages {pages}, what lies under the marks cannot be cut out of the page content. Those pages will be saved as pictures: their text can no longer be selected or searched. Continue?", { pages: needs.join(", ") });
        if (!(await this.deps.confirm(ask, t.redactRasterTitle ?? "Save pages as pictures"))) {
          this.sheet.announce("");
          return;
        }
      }
      const raster: RedactRaster[] = [];
      for (const page of needs) raster.push(await this.rasterize(tab.viewer.document!, page, all.filter(m => m.page === page)));
      const fv: FormFieldValue[] = [...tab.formValues.entries()].map(([name, value]) => ({ name, value }));
      await applyRedactions(tab.loadPath, out, marks, tab.store.getAll(), tab.currentView().rotation, fv, raster, termsOf(all), tab.lock);
      this.sheet.announce("");
      this.deps.saved(t.redactDone ?? "Redacted copy saved: {name}", out);
    } catch (err) {
      const msg = errorText(err);
      this.sheet.announce("");
      this.deps.toast(msg.includes("REDACT_UNSAFE") ? (t.redactUnsafe ?? msg) : msg, true, t.redactFailed ?? "Could not apply the redactions.");
    } finally {
      this.setBusy(false);
    }
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.sheet.setBusy(busy);
    this.shownFor?.layer.setLocked(busy);
  }

  /** The page as a picture, unrotated, the marks blacked out. */
  private async rasterize(doc: PDFDocumentProxy, page: number, marks: PdfRect[]): Promise<RedactRaster> {
    const p = await doc.getPage(page);
    const viewport = p.getViewport({ scale: RASTER_DPI / 72, rotation: 0 });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await p.render({ canvasContext: ctx, viewport, annotationMode: AnnotationMode.ENABLE }).promise;
    ctx.fillStyle = "#000";
    for (const m of marks) {
      const [a, b, c, e] = viewport.convertToViewportRectangle([m.x, m.y, m.x + m.width, m.y + m.height]);
      ctx.fillRect(Math.floor(Math.min(a, c)), Math.floor(Math.min(b, e)), Math.ceil(Math.abs(c - a)) + 1, Math.ceil(Math.abs(e - b)) + 1);
    }
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error("Could not draw the page."))), "image/jpeg", 0.9));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const [x0, y0, x1, y1] = p.view;
    canvas.width = canvas.height = 0;
    return { page, jpeg: btoa(bin), width: Math.round(viewport.width), height: Math.round(viewport.height), bbox: [x0, y0, x1, y1] };
  }
}
