import * as pdfjs from "pdfjs-dist";
import { AnnotationMode } from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy, PageViewport, RenderTask } from "pdfjs-dist";
import { convertFileSrc } from "@tauri-apps/api/core";
import { openPdf, takePdfWorker } from "./pdf-worker";
import { CanvasOverlay } from "./canvas-overlay";
import { AnnotationStore } from "./annotation-store";
import { defaultToolState, type ActiveToolState, type RgbColor, CSS_UNITS } from "./models";
import { openUrl } from "./tauri-bridge";
import { drawAnnotations } from "./annotation-draw";
import { formStorageEntries, type WidgetData } from "./print-form-values";

// ── Pure layout functions (exported for unit tests) ───────────────────────────

const MAX_COLUMNS = 3;
const PAGE_GAP = 12; // px between columns
/** Pages rendered at once (pdf.js has one worker: more only queue up there). */
const MAX_RENDERS = 2;
/** Documents up to this many pages read every page size before showing; longer ones read them in the background. */
const EAGER_SIZES = 50;
/** Page sizes read in one background batch. */
const SIZE_BATCH = 100;

/**
 * Calculate how many pages fit side-by-side in the viewer, capped at MAX_COLUMNS.
 */
export function calculateColumnCount(
  containerWidth: number,
  refPageWidthPx: number,
  gap: number
): number {
  return Math.min(MAX_COLUMNS, Math.max(1, Math.floor((containerWidth + gap) / (refPageWidthPx + gap))));
}

/**
 * Group 1-indexed page numbers into rows of `columnCount`.
 */
export function buildRows(pageCount: number, columnCount: number): number[][] {
  const rows: number[][] = [];
  for (let i = 0; i < pageCount; i += columnCount) {
    const row: number[] = [];
    for (let j = i; j < Math.min(i + columnCount, pageCount); j++) {
      row.push(j + 1);
    }
    rows.push(row);
  }
  return rows;
}

/** Runs `fn` once the next frame has been painted. */
function afterPaint(fn: () => void): void {
  requestAnimationFrame(() => setTimeout(fn, 0));
}

/** Runs `fn` when the main thread is idle, or after 300 ms at the latest. */
function whenIdle(fn: () => void): void {
  const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
  if (ric) ric(fn, { timeout: 300 });
  else setTimeout(fn, 50);
}

// ── PdfPageView ───────────────────────────────────────────────────────────────

export class PdfPageView {
  readonly pageNum: number;
  readonly wrapper: HTMLElement;
  readonly overlay: CanvasOverlay;
  rendered = false;
  rendering = false;
  /** Scale, rotation and device pixel ratio of the last completed render (NaN before any). */
  renderedScale = NaN;
  renderedRotation = NaN;
  renderedDpr = NaN;

  private canvas: HTMLCanvasElement;
  private textLayer: HTMLElement;
  private linkLayer: HTMLElement;
  private formLayer: HTMLElement;
  private annotationCanvas: HTMLCanvasElement;
  /** Text markup (highlights…), under the text layer; sized only while the page has some. */
  private markupCanvas: HTMLCanvasElement;
  private _viewport: PageViewport | null = null;
  /** Bumped by clear(): a render started before stops at its next step. */
  private gen = 0;
  /** Bumped by each render: only the latest one builds the text/link/form layers. */
  private layerToken = 0;
  private renderTask: RenderTask | null = null;
  /** Something was drawn, or is being drawn, since the last clear(). */
  private dirty = false;
  /**
   * Set by the viewer: runs a change of the page's size so that the page the
   * reader is looking at stays where it is on screen.
   */
  keepInPlace: (resize: () => void) => void = (resize) => resize();
  /** Called once the page and its annotations are drawn (Edit text builds its layer then). */
  onRendered: (() => void) | null = null;

  constructor(pageNum: number, toolState: ActiveToolState) {
    this.pageNum = pageNum;

    this.wrapper = document.createElement("div");
    this.wrapper.className = "page-wrapper";
    this.wrapper.dataset.page = String(pageNum);

    this.canvas = document.createElement("canvas");
    this.canvas.className = "page-canvas";

    this.markupCanvas = document.createElement("canvas");
    this.markupCanvas.className = "page-markup-canvas";
    this.markupCanvas.setAttribute("aria-hidden", "true");

    this.textLayer = document.createElement("div");
    this.textLayer.className = "page-text-layer";

    this.linkLayer = document.createElement("div");
    this.linkLayer.className = "page-link-layer";

    this.formLayer = document.createElement("div");
    this.formLayer.className = "page-form-layer";

    this.annotationCanvas = document.createElement("canvas");
    this.annotationCanvas.className = "page-annotation-canvas";

    // No memory until the page is drawn (a new canvas is 300×150 by default).
    this.canvas.width = this.canvas.height = 0;
    this.annotationCanvas.width = this.annotationCanvas.height = 0;
    this.markupCanvas.width = this.markupCanvas.height = 0;

    this.wrapper.append(
      this.canvas,
      this.markupCanvas,
      this.textLayer,
      this.linkLayer,
      this.formLayer,
      this.annotationCanvas
    );
    this.overlay = new CanvasOverlay(this.annotationCanvas, this.wrapper, toolState, this.markupCanvas);
  }

  get viewport(): PageViewport | null { return this._viewport; }

  /**
   * The page's colour around a box (CSS pixels of the page as drawn): the
   * lightest of a few pixels just outside it, so text inside does not count.
   * White when the page is not drawn.
   */
  colorAround(left: number, top: number, right: number, bottom: number): RgbColor {
    const ctx = this.canvas.width > 0 ? this.canvas.getContext("2d", { willReadFrequently: true }) : null;
    if (!ctx) return { r: 255, g: 255, b: 255 };
    const k = this.canvas.width / (parseFloat(this.canvas.style.width) || this.canvas.width);
    const my = (top + bottom) / 2;
    const points: [number, number][] = [[left - 3, my], [right + 3, my], [left, top - 3], [right, bottom + 3], [left - 3, top - 3]];
    let best: RgbColor | null = null;
    for (const [x, y] of points) {
      const px = Math.round(x * k), py = Math.round(y * k);
      if (px < 0 || py < 0 || px >= this.canvas.width || py >= this.canvas.height) continue;
      const [r, g, b] = ctx.getImageData(px, py, 1, 1).data;
      if (!best || r + g + b > best.r + best.g + best.b) best = { r, g, b };
    }
    return best ?? { r: 255, g: 255, b: 255 };
  }
  /** Unrotated size of the page in points, known once it has been rendered. */
  pageSize: { width: number; height: number } | null = null;

  setPlaceholderSize(width: number, height: number): void {
    this.wrapper.style.width  = `${Math.round(width)}px`;
    this.wrapper.style.height = `${Math.round(height)}px`;
  }

  async render(
    pdfDoc: PDFDocumentProxy,
    scale: number,
    rotation: number,
    store: AnnotationStore,
    formValues: Map<string, string>,
    onFormChange: (name: string, val: string) => void
  ): Promise<void> {
    if (this.rendering) return;
    this.rendering = true;
    this.dirty = true;
    // clear() during this render (the page went far off-screen, the tab was
    // hidden, the layout was rebuilt) cancels it: nothing more is drawn.
    const gen = this.gen;
    const current = () => gen === this.gen;
    try {
      const page = await pdfDoc.getPage(this.pageNum);
      if (!current()) return;
      const viewport = page.getViewport({ scale, rotation: (page.rotate + rotation) % 360 });
      this._viewport = viewport;
      const base = page.getViewport({ scale: 1.0 });
      this.pageSize = { width: base.width, height: base.height };

      // Render PDF content into an off-screen buffer first so the visible
      // canvas is never blank — old content stays until the new frame is ready.
      const dpr = window.devicePixelRatio || 1;
      const buf = document.createElement("canvas");
      buf.width  = Math.floor(viewport.width  * dpr);
      buf.height = Math.floor(viewport.height * dpr);
      const bufCtx = buf.getContext("2d")!;
      const transform = dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined;
      const task = page.render({ canvasContext: bufCtx, viewport, transform, annotationMode: AnnotationMode.ENABLE_FORMS });
      this.renderTask = task;
      try {
        await task.promise;
      } catch (e) {
        if (current()) throw e;
      } finally {
        if (this.renderTask === task) this.renderTask = null;
      }
      // Cleared meanwhile, or hidden (another tab shown): keep nothing, it
      // draws again when it comes back.
      if (!current() || this.wrapper.offsetParent === null) { buf.width = 0; buf.height = 0; return; }

      // Atomic swap: resize + blit in one synchronous block.
      this.canvas.width  = buf.width;
      this.canvas.height = buf.height;
      this.canvas.style.width  = `${viewport.width}px`;
      this.canvas.style.height = `${viewport.height}px`;
      this.canvas.getContext("2d")!.drawImage(buf, 0, 0);

      // Size annotation canvas (no content to preserve here).
      this.annotationCanvas.width  = Math.floor(viewport.width  * dpr);
      this.annotationCanvas.height = Math.floor(viewport.height * dpr);
      this.annotationCanvas.style.width  = `${viewport.width}px`;
      this.annotationCanvas.style.height = `${viewport.height}px`;

      // Snap wrapper to actual rendered size (a long document is laid out
      // before every page size is known: keep the reader's page in place).
      const resize = () => this.setPlaceholderSize(viewport.width, viewport.height);
      if (this.wrapper.style.width !== `${Math.round(viewport.width)}px` ||
          this.wrapper.style.height !== `${Math.round(viewport.height)}px`) this.keepInPlace(resize);
      else resize();

      this.renderedScale    = scale;
      this.renderedRotation = rotation;
      this.renderedDpr      = dpr;
      this.rendered = true;
      // Layers drawn over the page in its viewport (redaction marks) follow.
      this.wrapper.dispatchEvent(new CustomEvent("page-rendered", { bubbles: true }));

      // The page shows first. PDF Rider's annotations follow on the next
      // frame; text (selection), links and form fields once the main thread
      // and the pdf.js worker are free, so that the next pages' images come
      // first while scrolling. A newer render or clear() drops both.
      const token = ++this.layerToken;
      const stillWanted = () => current() && token === this.layerToken;
      afterPaint(() => {
        if (!stillWanted()) return;
        this.overlay.syncToPage(
          this.pageNum,
          scale,
          viewport.height / scale,
          store.getForPage(this.pageNum),
          viewport
        );
        this.onRendered?.();
        whenIdle(() => {
          if (!stillWanted()) return;
          void this.buildLayers(page, viewport, formValues, onFormChange, stillWanted)
            .catch((e) => { if (stillWanted()) console.error(e); });
        });
      });
    } finally {
      if (current()) this.rendering = false;
    }
  }

  /**
   * Remove rendered content while preserving placeholder dimensions. The
   * canvases go back to 0×0 so their memory is released (a cleared canvas
   * keeps its full-size buffer otherwise). A render in progress is cancelled.
   */
  clear(): void {
    this.gen++;
    this.rendering = false;
    this.renderTask?.cancel();
    this.renderTask = null;
    // Never drawn since the last clear: nothing to give back (on opening, every
    // page of the document but the first few is reported off-screen).
    if (!this.dirty) return;
    this.dirty = false;
    this.canvas.width = 0;
    this.canvas.height = 0;
    this.annotationCanvas.width = 0;
    this.annotationCanvas.height = 0;
    this.textLayer.innerHTML  = "";
    this.linkLayer.innerHTML  = "";
    this.formLayer.innerHTML  = "";
    this.overlay.syncToPage(this.pageNum, 1, 841, []);
    this.rendered = false;
    this.renderedScale = NaN;
  }

  /** The view is dropped (new layout, closed document): release everything. */
  destroy(): void {
    this.clear();
    this.overlay.destroy();
  }

  /** Text, link and form layers of the page drawn at `viewport`. */
  private async buildLayers(
    page: PDFPageProxy,
    viewport: PageViewport,
    formValues: Map<string, string>,
    onFormChange: (name: string, val: string) => void,
    current: () => boolean
  ): Promise<void> {
    // Text first: the link layer scans the text spans. One getAnnotations for
    // both the links and the form fields.
    await this.buildTextLayer(page, viewport, current);
    if (!current()) return;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const annotations: any[] = await (page as any).getAnnotations({ intent: "display" });
    if (!current()) return;
    await this.buildLinkLayer(page, viewport, annotations);
    if (!current()) return;
    await this.buildFormLayer(page, viewport, annotations, formValues, onFormChange);
  }

  // ── Text layer ──────────────────────────────────────────────────────────────

  private async buildTextLayer(page: PDFPageProxy, viewport: PageViewport, current: () => boolean = () => true): Promise<void> {
    this.textLayer.innerHTML = "";
    this.textLayer.style.width  = `${viewport.width}px`;
    this.textLayer.style.height = `${viewport.height}px`;

    const textContent = await page.getTextContent();
    if (!current()) return;
    const fragment = document.createDocumentFragment();
    const measureCtx = document.createElement("canvas").getContext("2d")!;

    for (const rawItem of textContent.items) {
      if (!("str" in rawItem)) continue;
      const item = rawItem as { str: string; transform: number[]; width: number; height: number };
      if (!item.str) continue;

      const [a, b, , , tx, ty] = item.transform;
      const [vx, vy]  = viewport.convertToViewportPoint(tx, ty);
      const [vpx, vpy] = viewport.convertToViewportPoint(tx + a, ty + b);
      const fontSizePx = Math.hypot(vpx - vx, vpy - vy);
      if (fontSizePx < 1) continue;

      const angleDeg = Math.atan2(vpy - vy, vpx - vx) * (180 / Math.PI);
      const widthPx  = Math.max(item.width * viewport.scale, 1);

      const span = document.createElement("span");
      span.textContent = item.str;
      span.style.position        = "absolute";
      span.style.left            = `${vx}px`;
      span.style.top             = `${vy - fontSizePx}px`;
      span.style.fontSize        = `${fontSizePx}px`;
      span.style.fontFamily      = "sans-serif";
      span.style.lineHeight      = "1";
      span.style.color           = "transparent";
      span.style.whiteSpace      = "pre";
      span.style.cursor          = "text";
      span.style.pointerEvents   = "auto";
      span.style.transformOrigin = "0% 100%";
      span.style.setProperty("user-select",        "text");
      span.style.setProperty("-webkit-user-select", "text");

      measureCtx.font = `${fontSizePx}px sans-serif`;
      const measured = measureCtx.measureText(item.str).width;
      const scaleX   = measured > 0.5 ? widthPx / measured : 1;

      const transforms: string[] = [];
      if (Math.abs(angleDeg) > 0.5) transforms.push(`rotate(${angleDeg}deg)`);
      if (Math.abs(scaleX - 1) > 0.02) transforms.push(`scaleX(${scaleX})`);
      if (transforms.length) span.style.transform = transforms.join(" ");

      fragment.appendChild(span);
    }
    this.textLayer.appendChild(fragment);
  }

  // ── Link layer ──────────────────────────────────────────────────────────────

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async buildLinkLayer(_page: PDFPageProxy, viewport: PageViewport, annotations: any[]): Promise<void> {
    this.linkLayer.innerHTML = "";
    this.linkLayer.style.width  = `${viewport.width}px`;
    this.linkLayer.style.height = `${viewport.height}px`;

    // Collect text span positions for URL detection
    const mc = document.createElement("canvas").getContext("2d")!;
    const measure = (text: string, span: HTMLSpanElement): number => {
      mc.font = `${span.style.fontSize} ${span.style.fontFamily || "sans-serif"}`;
      return mc.measureText(text).width;
    };

    interface SpanEntry {
      span: HTMLSpanElement;
      start: number;
      end: number;
      text: string;
      pivotX: number;   // canvas x of text origin (= CSS left)
      pivotY: number;   // canvas y of text origin (= CSS top + fontSize)
      top: number;      // CSS top (used for line-break detection only)
      fontSize: number;
      angle: number;    // CSS rotation in degrees (from transform:rotate())
    }
    type Rect = { left: number; top: number; right: number; bottom: number };

    let combined = "";
    const entries: SpanEntry[] = [];
    const lineBreakPos = new Set<number>();
    let prevTop = NaN;

    for (const span of this.textLayer.querySelectorAll("span") as NodeListOf<HTMLSpanElement>) {
      const text = span.textContent ?? "";
      if (!text) continue;
      const spanTop  = parseFloat(span.style.top)      || 0;
      const fontSize = parseFloat(span.style.fontSize) || 12;
      if (combined.length > 0 && Math.abs(spanTop - prevTop) > 2) {
        lineBreakPos.add(combined.length);
        combined += " ";
      }
      const start = combined.length;
      combined += text;
      const rotMatch = /rotate\(([+-]?\d+(?:\.\d+)?)deg\)/.exec(span.style.transform || "");
      entries.push({
        span,
        start,
        end: combined.length,
        text,
        pivotX:   parseFloat(span.style.left) || 0,
        pivotY:   spanTop + fontSize,   // transform-origin is 0% 100% = bottom-left
        top:      spanTop,
        fontSize,
        angle:    rotMatch ? parseFloat(rotMatch[1]) : 0,
      });
      prevTop = spanTop;
    }

    const domRectsForRange = (urlStart: number, urlEnd: number): Rect[] => {
      const rects: Rect[] = [];
      for (const e of entries) {
        if (e.end <= urlStart || e.start >= urlEnd) continue;
        const urlL = Math.max(e.start, urlStart) - e.start;
        const urlR = Math.min(e.end,   urlEnd)   - e.start;
        const dxL = measure(e.text.slice(0, urlL), e.span);
        const dxR = measure(e.text.slice(0, urlR), e.span);
        if (dxR <= dxL) continue;
        if (Math.abs(e.angle) < 0.5) {
          // No rotation — simple horizontal rect.
          rects.push({ left: e.pivotX + dxL, top: e.pivotY - e.fontSize,
                       right: e.pivotX + dxR, bottom: e.pivotY });
        } else {
          // Rotate the 4 corners of the URL sub-rect around the pivot and
          // return the axis-aligned bounding box.
          const θ = e.angle * Math.PI / 180;
          const cos = Math.cos(θ), sin = Math.sin(θ);
          // corners relative to pivot (pivotX, pivotY):
          //   x axis = text advance direction, y axis = up (−fontSize)
          const corners: [number, number][] = [
            [dxL, -e.fontSize], [dxR, -e.fontSize],
            [dxR, 0],           [dxL, 0],
          ];
          const xs = corners.map(([x, y]) => e.pivotX + cos * x - sin * y);
          const ys = corners.map(([x, y]) => e.pivotY + sin * x + cos * y);
          rects.push({ left: Math.min(...xs), right: Math.max(...xs),
                       top:  Math.min(...ys), bottom: Math.max(...ys) });
        }
      }
      return rects;
    };

    interface DomEntry { startPos: number; rects: Rect[] }
    const urlRe = /https?:\/\/[^\s)\]>"]+/g;
    let m: RegExpExecArray | null;
    const domLinks = new Map<string, DomEntry>();

    while ((m = urlRe.exec(combined)) !== null) {
      const urlEnd = m.index + m[0].length;
      const rects  = domRectsForRange(m.index, urlEnd);
      if (rects.length > 0 && !domLinks.has(m[0])) {
        domLinks.set(m[0], { startPos: m.index, rects });
      }
      if (!lineBreakPos.has(urlEnd)) continue;
      for (const e of entries) {
        if (e.start < urlEnd + 1) continue;
        if (e.start > urlEnd + 2) break;
        const fragMatch = /^[^\s)\]>"]+/.exec(e.text);
        if (!fragMatch) break;
        const frag = fragMatch[0];
        if (frag.length >= 2 && frag.length <= 40 && /[./\-_?#=&%]/.test(frag)) {
          const fullUrl = m[0] + frag;
          if (!domLinks.has(fullUrl)) {
            const contRects = domRectsForRange(e.start, e.start + frag.length);
            domLinks.set(fullUrl, { startPos: m.index, rects: [...rects, ...contRects] });
          }
        }
        break;
      }
    }

    // Formal PDF link annotations
    const addedUrls = new Set<string>();

    const addLink = (url: string, rects: Rect[]) => {
      addedUrls.add(url);
      for (const r of rects) {
        const a = document.createElement("a");
        a.style.cssText = `position:absolute;left:${r.left}px;top:${r.top}px;width:${r.right - r.left}px;height:${r.bottom - r.top}px;`;
        a.addEventListener("click", (e) => { e.preventDefault(); void openUrl(url); });
        this.linkLayer.appendChild(a);
      }
    };

    for (const ann of annotations) {
      if (ann.subtype !== "Link") continue;
      const url: string | undefined = ann.url ?? ann.unsafeUrl;
      if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) continue;
      if (addedUrls.has(url)) continue;

      let bestDomUrl = "";
      let bestEntry: DomEntry | undefined;
      for (const [du, entry] of domLinks) {
        if (du === url) { bestDomUrl = du; bestEntry = entry; break; }
        const n = Math.min(du.length, url.length);
        if (n >= 10 && du.slice(0, n) === url.slice(0, n) && du.length > bestDomUrl.length) {
          bestDomUrl = du; bestEntry = entry;
        }
      }

      if (bestEntry) {
        addLink(url, [...bestEntry.rects]);
      } else {
        const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(
          ann.rect as [number, number, number, number]
        );
        addLink(url, [{ left: Math.min(x1,x2), top: Math.min(y1,y2), right: Math.max(x1,x2), bottom: Math.max(y1,y2) }]);
      }
    }

    // DOM-discovered URLs not covered by a formal annotation
    for (const [url, { rects }] of domLinks) {
      if (!addedUrls.has(url)) addLink(url, rects);
    }
  }

  // ── Form layer ──────────────────────────────────────────────────────────────

  private async buildFormLayer(
    _page: PDFPageProxy,
    viewport: PageViewport,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    annotations: any[],
    storedValues: Map<string, string>,
    onChange: (name: string, val: string) => void
  ): Promise<void> {
    this.formLayer.innerHTML = "";
    this.formLayer.style.width  = `${viewport.width}px`;
    this.formLayer.style.height = `${viewport.height}px`;

    const fieldEls: { el: HTMLElement; top: number }[] = [];

    for (const a of annotations) {
      if (a.subtype !== "Widget") continue;
      if (a.hidden || a.readOnly) continue;
      const fieldName: string = a.fieldName ?? "";
      if (!fieldName) continue;

      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(a.rect as [number, number, number, number]);
      const left   = Math.min(x1, x2);
      const top    = Math.min(y1, y2);
      const width  = Math.abs(x2 - x1);
      const height = Math.abs(y2 - y1);
      const fontSize  = Math.max(height * 0.65, 8);
      const storedVal = storedValues.get(fieldName);
      const initialVal: string = storedVal ?? (a.fieldValue ?? "");

      let el: HTMLElement;

      if (a.fieldType === "Tx") {
        if (a.multiLine) {
          const ta = document.createElement("textarea");
          ta.value = initialVal;
          ta.style.resize = "none";
          ta.style.overflow = "hidden";
          ta.addEventListener("input", () => onChange(fieldName, ta.value));
          el = ta;
        } else {
          const inp = document.createElement("input");
          inp.type = "text";
          inp.value = initialVal;
          inp.addEventListener("input", () => onChange(fieldName, inp.value));
          el = inp;
        }
      } else if (a.fieldType === "Btn") {
        if (a.checkBox) {
          const inp = document.createElement("input");
          inp.type = "checkbox";
          inp.checked = !!initialVal && initialVal !== "Off" && initialVal !== "false";
          inp.addEventListener("change", () => onChange(fieldName, inp.checked ? "true" : "false"));
          inp.style.cssText = `position:absolute;left:${left}px;top:${top}px;width:${width}px;height:${height}px;`;
          this.formLayer.appendChild(inp);
          fieldEls.push({ el: inp, top });
          continue;
        } else if (a.radioButton) {
          const inp = document.createElement("input");
          inp.type  = "radio";
          inp.name  = fieldName;
          inp.value = a.exportValue ?? "true";
          inp.checked = storedVal === inp.value || (!storedVal && a.fieldValue === a.exportValue);
          inp.addEventListener("change", () => { if (inp.checked) onChange(fieldName, inp.value); });
          inp.style.cssText = `position:absolute;left:${left}px;top:${top}px;width:${width}px;height:${height}px;`;
          this.formLayer.appendChild(inp);
          fieldEls.push({ el: inp, top });
          continue;
        } else {
          continue;
        }
      } else if (a.fieldType === "Ch") {
        const sel = document.createElement("select");
        const opts: Array<{ exportValue: string; displayValue: string }> = a.options ?? [];
        for (const opt of opts) {
          const option = document.createElement("option");
          option.value = opt.exportValue;
          option.textContent = opt.displayValue;
          if (opt.exportValue === initialVal) option.selected = true;
          sel.appendChild(option);
        }
        sel.addEventListener("change", () => onChange(fieldName, sel.value));
        el = sel;
      } else {
        continue;
      }

      el.style.position = "absolute";
      el.style.left      = `${left}px`;
      el.style.top       = `${top}px`;
      el.style.width     = `${width}px`;
      el.style.height    = `${height}px`;
      el.style.fontSize  = `${fontSize}px`;
      this.formLayer.appendChild(el);
      fieldEls.push({ el, top });
    }

    fieldEls.sort((a, b) => a.top - b.top);
    const els = fieldEls.map(f => f.el);
    for (let i = 0; i < els.length; i++) {
      els[i].addEventListener("keydown", (e: Event) => {
        const ke = e as KeyboardEvent;
        if (ke.key !== "ArrowDown" && ke.key !== "ArrowUp") return;
        ke.preventDefault();
        const next = ke.key === "ArrowDown" ? els[i + 1] : els[i - 1];
        if (next) next.focus();
      });
    }
  }
}

// ── PdfViewer ─────────────────────────────────────────────────────────────────

/** How a document is shown: zoom (internal scale), unsaved rotation, page. */
export interface ViewState {
  scale: number;
  rotation: number;
  page: number;
}

export class PdfViewer {
  private pdfDoc: PDFDocumentProxy | null = null;
  /** The pdf.js worker of the document (destroyed with it). */
  private worker: pdfjs.PDFWorker | null = null;
  private _currentPage = 1;
  private _focusedPage = 1;
  private _pageCount  = 0;
  private _scale      = CSS_UNITS; // 100% actual size
  private _rotation   = 0;
  private _toolState: ActiveToolState = defaultToolState();
  private _store: AnnotationStore = new AnnotationStore();
  private _formValues: Map<string, string> = new Map();
  private _onFormChange: (name: string, val: string) => void = () => {};

  pageDimensions: Array<{ width: number; height: number }> = [];
  pageViews: PdfPageView[] = [];
  columnCount = 1;

  private onLayoutChangedCb?: (views: PdfPageView[]) => void;
  onResizeCb?: () => void;
  private observer: IntersectionObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  private scrollEl: HTMLElement;

  /** `scrollEl`: the scroller the pages go in (each tab has its own). */
  constructor(scrollEl?: HTMLElement) {
    this.scrollEl = scrollEl ?? document.getElementById("viewer-scroll") as HTMLElement;
  }

  get scroller(): HTMLElement { return this.scrollEl; }

  // ── Accessors ───────────────────────────────────────────────────────────────

  get currentPage(): number   { return this._currentPage; }
  get pageCount():   number   { return this._pageCount; }
  get scale():       number   { return this._scale; }
  get rotation():    number   { return this._rotation; }

  get pageWidthPt():  number {
    const dim = this.pageDimensions[0];
    return dim ? dim.width : 595;
  }
  get pageHeightPt(): number {
    const dim = this.pageDimensions[0];
    return dim ? dim.height : 841;
  }

  get document(): PDFDocumentProxy | null { return this.pdfDoc; }

  get currentViewport(): PageViewport | null {
    return this.pageViews[this._currentPage - 1]?.viewport ?? null;
  }

  // ── Setup ────────────────────────────────────────────────────────────────────

  /** Register a callback invoked after every buildLayout() with the fresh pageViews array. */
  onLayoutChanged(cb: (views: PdfPageView[]) => void): void {
    this.onLayoutChangedCb = cb;
  }

  /** Call from main.ts before the first load() to provide shared context. */
  setup(
    toolState: ActiveToolState,
    store: AnnotationStore,
    formValues: Map<string, string>,
    onFormChange: (name: string, val: string) => void
  ): void {
    this._toolState    = toolState;
    this._store        = store;
    this._formValues   = formValues;
    this._onFormChange = onFormChange;
  }

  // ── Load ────────────────────────────────────────────────────────────────────

  async load(filePath: string, view?: ViewState): Promise<void> {
    await this._openDoc(convertFileSrc(filePath) + `?t=${Date.now()}`, undefined, view);
  }

  async loadWithPassword(filePath: string, password: string, view?: ViewState): Promise<void> {
    await this._openDoc(convertFileSrc(filePath) + `?t=${Date.now()}`, password, view);
  }

  /** Zoom, rotation and page, to reopen a document as it was left. */
  get viewState(): ViewState {
    return { scale: this._scale, rotation: this._rotation, page: this._currentPage };
  }

  private async _openDoc(url: string, password?: string, view?: ViewState): Promise<void> {
    if (this.pdfDoc) {
      await this.pdfDoc.destroy();
      this.pdfDoc = null;
    }
    // The previous document's worker (or that of an attempt that failed, e.g.
    // for a password); each document runs on a worker of its own.
    this.worker?.destroy();
    this.worker = takePdfWorker() ?? null;
    this.observer?.disconnect();
    if (this._scrollHandler) { this.scrollEl.removeEventListener("scroll", this._scrollHandler); this._scrollHandler = null; }

    const loadingTask = openPdf(password ? { url, password } : { url }, this.worker ?? undefined);
    const doc = await loadingTask.promise;
    this.pdfDoc = doc;
    this._pageCount   = doc.numPages;
    this._currentPage = 1;
    this._focusedPage = 1;
    this._rotation    = view?.rotation ?? 0;
    if (view) this._scale = view.scale;

    // Page sizes (T010). A long document is laid out at page 1's size and
    // shown at once; the other sizes are read in the background and the
    // pages that differ are resized then (_readSizesInBackground).
    const eager = this._pageCount <= EAGER_SIZES;
    const sizes = await this.readPageSizes(doc, 1, eager ? this._pageCount : 1);
    this.pageDimensions = Array.from({ length: this._pageCount }, (_, i) => sizes[i] ?? sizes[0]);

    this.buildLayout();
    this.setupResizeObserver();
    if (view && view.page > 1) this.goToPage(view.page, "instant");
    if (!eager) void this._readSizesInBackground(doc);
  }

  /** Unrotated sizes of pages `from`..`to`, in points, read in parallel. */
  private readPageSizes(doc: PDFDocumentProxy, from: number, to: number): Promise<Array<{ width: number; height: number }>> {
    const pages: Promise<{ width: number; height: number }>[] = [];
    for (let i = from; i <= to; i++) {
      pages.push(doc.getPage(i).then((p) => {
        const vp = p.getViewport({ scale: 1.0 });
        return { width: vp.width, height: vp.height };
      }));
    }
    return Promise.all(pages);
  }

  /**
   * Reads the sizes of pages 2…N by batches, when no page is being rendered
   * (the worker serves the pages on screen first), and resizes the pages whose
   * size differs from the one they were laid out at, keeping the page the
   * reader is on in place.
   */
  private async _readSizesInBackground(doc: PDFDocumentProxy): Promise<void> {
    for (let from = 2; from <= this._pageCount; from += SIZE_BATCH) {
      while (this.pdfDoc === doc && (this.active > 0 || this.queue.size > 0)) {
        await new Promise((r) => setTimeout(r, 50));
      }
      if (this.pdfDoc !== doc) return;
      const to = Math.min(this._pageCount, from + SIZE_BATCH - 1);
      let sizes: Array<{ width: number; height: number }>;
      try { sizes = await this.readPageSizes(doc, from, to); } catch { return; } // document closed meanwhile
      if (this.pdfDoc !== doc) return;
      const changed: number[] = [];
      sizes.forEach((d, k) => {
        const old = this.pageDimensions[from + k - 1];
        if (Math.abs(old.width - d.width) > 0.01 || Math.abs(old.height - d.height) > 0.01) {
          this.pageDimensions[from + k - 1] = d;
          changed.push(from + k);
        }
      });
      if (changed.length) this.applyPageSizes(changed);
    }
  }

  /** Pages `changed` have a new size in pageDimensions: lay them out again. */
  private applyPageSizes(changed: number[]): void {
    if (this.pageViews.length !== this._pageCount) return;
    const swapped = this._rotation % 180 !== 0;
    const refW = Math.max(...this.pageDimensions.map(d => swapped ? d.height : d.width)) * this._scale;
    const cols = calculateColumnCount(Math.max(1, this.scrollEl.clientWidth - 40), refW, PAGE_GAP);
    // A wider page that changes the column count: lay everything out again
    // (reflow keeps the current page). A hidden tab does it when shown.
    if (this.scrollEl.clientWidth > 0 && cols !== this.columnCount) { this.reflow(); return; }
    this.keepPageInPlace(() => {
      for (const n of changed) {
        const view = this.pageViews[n - 1];
        // A drawn page already has its real size, from its render.
        if (view.rendered || view.rendering) continue;
        const dim = this.pageDimensions[n - 1];
        view.setPlaceholderSize((swapped ? dim.height : dim.width) * this._scale, (swapped ? dim.width : dim.height) * this._scale);
      }
    });
  }

  /**
   * Runs `resize` (page sizes change) without moving what the reader sees:
   * the page they are on stays at the same place on screen. At the top of the
   * document, it stays at the top.
   */
  private keepPageInPlace(resize: () => void): void {
    if (this.scrollEl.scrollTop === 0 || this.scrollEl.clientHeight === 0) { resize(); return; }
    // The page at the top edge of the screen (the focused page is near it).
    const top = this.scrollEl.getBoundingClientRect().top;
    let i = Math.min(this._focusedPage, this.pageViews.length) - 1;
    while (i > 0 && this.pageViews[i].wrapper.getBoundingClientRect().top > top) i--;
    while (i < this.pageViews.length - 1 && this.pageViews[i].wrapper.getBoundingClientRect().bottom <= top) i++;
    const anchor = this.pageViews[i];
    if (!anchor) { resize(); return; }
    const before = anchor.wrapper.getBoundingClientRect().top;
    resize();
    const shift = anchor.wrapper.getBoundingClientRect().top - before;
    if (Math.abs(shift) >= 0.5) this.scrollEl.scrollTop += shift;
  }

  // ── Layout (T011 + T018-T019) ────────────────────────────────────────────────

  buildLayout(): void {
    this.observer?.disconnect();
    if (this._scrollHandler) { this.scrollEl.removeEventListener("scroll", this._scrollHandler); this._scrollHandler = null; }
    this.destroyPageViews();

    if (!this.pdfDoc || this.pageDimensions.length === 0) return;

    // Column count (US2: T018)
    // Swap width/height when user rotation is 90° or 270° so placeholder sizes
    // match the rendered viewport and don't trigger a ResizeObserver loop.
    const swapped = this._rotation % 180 !== 0;
    const containerWidth  = Math.max(1, this.scrollEl.clientWidth - 40);
    const refPageWidthPx  = Math.max(...this.pageDimensions.map(d => swapped ? d.height : d.width)) * this._scale;
    this.columnCount = calculateColumnCount(containerWidth, refPageWidthPx, PAGE_GAP);

    // Build rows (US2: T019)
    const rows = buildRows(this._pageCount, this.columnCount);
    for (const row of rows) {
      const rowEl = document.createElement("div");
      rowEl.className = "page-row";
      for (const pageNum of row) {
        const view = new PdfPageView(pageNum, this._toolState);
        view.keepInPlace = (resize) => this.keepPageInPlace(resize);
        const dim  = this.pageDimensions[pageNum - 1];
        if (dim) view.setPlaceholderSize(
          (swapped ? dim.height : dim.width) * this._scale,
          (swapped ? dim.width : dim.height) * this._scale
        );
        rowEl.appendChild(view.wrapper);
        this.pageViews.push(view);
      }
      this.scrollEl.appendChild(rowEl);
    }

    this.setupObserver();
    this.onLayoutChangedCb?.(this.pageViews);
  }

  // ── IntersectionObserver (T012) ──────────────────────────────────────────────

  private setupObserver(): void {
    // IntersectionObserver for lazy rendering / clearing. The margin is one
    // screen above and below: pages are drawn a screen ahead of scrolling.
    this.near.clear();
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const pageNum = parseInt((entry.target as HTMLElement).dataset.page ?? "0");
          if (entry.isIntersecting) this.near.add(pageNum); else this.near.delete(pageNum);
        }
        this.releaseFarPages();
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const pageView = this.pageViews[parseInt((entry.target as HTMLElement).dataset.page ?? "0") - 1];
          if (pageView && !pageView.rendered && !pageView.rendering) this._renderPage(pageView);
        }
      },
      { root: this.scrollEl, rootMargin: "100% 0px" }
    );

    for (const pv of this.pageViews) this.observer.observe(pv.wrapper);

    // Scroll listener for accurate current-page tracking
    this._scrollHandler = () => this._updateFocusedPage();
    this.scrollEl.addEventListener("scroll", this._scrollHandler, { passive: true });
    // Run once to set initial focused page
    this._updateFocusedPage();
  }

  private _scrollHandler: (() => void) | null = null;
  /** Last scroll direction: 1 down, -1 up. */
  private scrollDir = 1;
  private lastScrollTop = 0;

  private _updateFocusedPage(): void {
    const scrollTop = this.scrollEl.scrollTop;
    if (scrollTop !== this.lastScrollTop) this.scrollDir = scrollTop > this.lastScrollTop ? 1 : -1;
    this.lastScrollTop = scrollTop;
    const viewportMid = scrollTop + this.scrollEl.clientHeight / 3;
    let best = 1;
    let bestDist = Infinity;
    for (const pv of this.pageViews) {
      const top = pv.wrapper.offsetTop;
      const bottom = top + pv.wrapper.offsetHeight;
      const mid = (top + bottom) / 2;
      const dist = Math.abs(mid - viewportMid);
      if (dist < bestDist) {
        bestDist = dist;
        best = pv.pageNum;
      }
    }
    if (best !== this._focusedPage) {
      this._focusedPage = best;
      this._currentPage = best;
      this.scrollEl.dispatchEvent(
        new CustomEvent("focused-page-changed", {
          detail: { page: best },
          bubbles: true,
        })
      );
    }
  }

  /** Pages within the observer's margin (on screen, or one screen away). */
  private near = new Set<number>();
  /** Pages waiting to be rendered, and renders in progress. */
  private queue = new Set<PdfPageView>();
  private active = 0;

  /**
   * Gives back the memory of every page drawn (or being drawn) more than two
   * rows away from the pages near the screen, on every observer callback: a
   * page far away is cleared even if it left the margin long ago.
   */
  private releaseFarPages(): void {
    // Nothing near: the tab is hidden (releasePages() handles it).
    if (this.near.size === 0) return;
    let lo = Infinity, hi = -Infinity;
    for (const n of this.near) { if (n < lo) lo = n; if (n > hi) hi = n; }
    const keep = 2 * this.columnCount;
    lo -= keep; hi += keep;
    for (const v of this.pageViews) {
      if (v.pageNum >= lo && v.pageNum <= hi) continue;
      this.queue.delete(v);
      v.clear();
    }
  }

  /** Queues `pageView` for rendering; at most MAX_RENDERS render at once. */
  private _renderPage(pageView: PdfPageView): void {
    this.queue.add(pageView);
    this._pump();
  }

  /** Starts queued renders, the page nearest to the screen first. */
  private _pump(): void {
    while (this.active < MAX_RENDERS && this.queue.size > 0) {
      const next = this.nearestQueued();
      this.queue.delete(next);
      if (next.rendered || next.rendering || this.pageViews[next.pageNum - 1] !== next) continue;
      this.active++;
      this._doRender(next)
        .catch((e) => console.error(e))
        .finally(() => { this.active--; this._pump(); });
    }
  }

  private nearestQueued(): PdfPageView {
    const s = this.scrollEl.getBoundingClientRect();
    let best: PdfPageView | null = null;
    let bestD = Infinity;
    for (const v of this.queue) {
      const r = v.wrapper.getBoundingClientRect();
      // On screen: top to bottom; off screen: by distance, the pages the
      // reader scrolls towards before those they scroll away from.
      const above = r.bottom <= s.top, below = r.top >= s.bottom;
      const d = above ? (s.top - r.bottom) * (this.scrollDir > 0 ? 4 : 1)
              : below ? (r.top - s.bottom) * (this.scrollDir < 0 ? 4 : 1)
              : -1e9 + r.top;
      if (d < bestD) { bestD = d; best = v; }
    }
    return best!;
  }

  private async _doRender(pageView: PdfPageView): Promise<void> {
    if (!this.pdfDoc) return;
    const expectedScale    = this._scale;
    const expectedRotation = this._rotation;
    await pageView.render(
      this.pdfDoc,
      expectedScale,
      expectedRotation,
      this._store,
      this._formValues,
      this._onFormChange
    );
    // The tab was hidden while the page was drawing: give the memory back now.
    if (this.scrollEl.clientWidth === 0) { pageView.clear(); return; }
    // Its real size, if the background reading of sizes has not got there yet.
    const size = pageView.pageSize;
    const dim = this.pageDimensions[pageView.pageNum - 1];
    if (size && dim && (dim.width !== size.width || dim.height !== size.height)) this.pageDimensions[pageView.pageNum - 1] = size;
    // If scale/rotation changed while this render was running (e.g. the user
    // zoomed again before the previous render finished), the render that just
    // completed used a stale scale and its setPlaceholderSize() call left the
    // wrapper at the wrong size.  Re-render immediately at the current values.
    if (pageView.rendered && (this._scale !== expectedScale || this._rotation !== expectedRotation)) {
      pageView.rendered = false;
      this._renderPage(pageView);
    }
  }

  // ── Navigation (T015) ────────────────────────────────────────────────────────

  goToPage(n: number, behavior: ScrollBehavior = "smooth"): void {
    const clamped = Math.max(1, Math.min(n, this._pageCount));
    this._currentPage = clamped;
    this.pageViews[clamped - 1]?.wrapper.scrollIntoView({ behavior, block: "start" });
  }

  async nextPage(): Promise<void> { this.goToPage(this._currentPage + this.columnCount); }
  async prevPage(): Promise<void> { this.goToPage(this._currentPage - this.columnCount); }

  // ── Zoom / Rotate / Reflow (T022-T026) ──────────────────────────────────────

  async setScale(scale: number): Promise<void> {
    this._scale = Math.max(0.25 * CSS_UNITS, Math.min(5.0 * CSS_UNITS, scale));
    this.reflow();
  }

  async rotate(): Promise<void> {
    this._rotation = (this._rotation + 90) % 360;
    this.reflow();
  }

  reflow(): void {
    // A hidden tab has no size to lay out to (every page would look on
    // screen): it reflows when shown again (ResizeObserver).
    if (this.scrollEl.clientWidth === 0) return;
    const savedPage = this._focusedPage;

    // When the column count won't change, avoid tearing down the DOM entirely
    // (which causes a full black-screen flash).  Instead update placeholder
    // sizes and re-render visible pages in place — old canvas content stays
    // visible until the new render overwrites it.
    if (this.pdfDoc && this.pageViews.length === this._pageCount) {
      const swapped        = this._rotation % 180 !== 0;
      const containerWidth = Math.max(1, this.scrollEl.clientWidth - 40);
      const refW           = Math.max(...this.pageDimensions.map(d => swapped ? d.height : d.width)) * this._scale;
      const newCols        = calculateColumnCount(containerWidth, refW, PAGE_GAP);

      if (newCols === this.columnCount) {
        const savedScroll = this.scrollEl.scrollTop;
        let anySizeChanged = false;
        for (const view of this.pageViews) {
          const dim = this.pageDimensions[view.pageNum - 1];
          if (dim) {
            const newW = Math.round((swapped ? dim.height : dim.width) * this._scale);
            const newH = Math.round((swapped ? dim.width  : dim.height) * this._scale);
            if (newW !== (parseInt(view.wrapper.style.width) || 0) ||
                newH !== (parseInt(view.wrapper.style.height) || 0)) anySizeChanged = true;
            view.setPlaceholderSize(newW, newH);
          }
          // Re-render only pages drawn at another scale, rotation or pixel
          // ratio (window moved to a screen with other scaling). A resize
          // that changes no page size (window height, toolbar toggle, a
          // scrollbar showing up) keeps what is on screen: re-rendering would
          // empty the text layers for a moment, which can itself change the
          // scroller's size and feed the ResizeObserver again.
          if (view.renderedScale !== this._scale || view.renderedRotation !== this._rotation ||
              view.renderedDpr !== (window.devicePixelRatio || 1)) {
            view.rendered = false;
          }
        }
        this.onLayoutChangedCb?.(this.pageViews);
        // Only scroll to the page when sizes actually changed (zoom/rotate).
        // When only the container height changed (e.g. toolbar toggle), preserve
        // the exact scroll position to avoid a jarring jump.
        if (anySizeChanged) {
          this.goToPage(savedPage, "instant");
        } else {
          this.scrollEl.scrollTop = savedScroll;
        }
        // Pages within the observer's margin (one screen above and below).
        const scrollRect = this.scrollEl.getBoundingClientRect();
        const margin = this.scrollEl.clientHeight;
        for (const view of this.pageViews) {
          const r = view.wrapper.getBoundingClientRect();
          if (!view.rendered && r.bottom > scrollRect.top - margin && r.top < scrollRect.bottom + margin) {
            this._renderPage(view);
          }
        }
        return;
      }
    }

    this.buildLayout();
    this.goToPage(savedPage, "instant");
  }

  restoreRotation(degrees: number): void {
    this._rotation = degrees;
  }

  // ── ResizeObserver (T021) ────────────────────────────────────────────────────

  private setupResizeObserver(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = new ResizeObserver(() => {
      // A hidden tab's scroller has no size: lay it out when it shows again.
      if (this.scrollEl.clientWidth === 0) return;
      if (this.resizeTimer) clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => {
        // onResizeCb may call setScale (which includes reflow), so only
        // fall back to a plain reflow when no callback handled it.
        if (this.onResizeCb) this.onResizeCb();
        else this.reflow();
      }, 100);
    });
    this.resizeObserver.observe(this.scrollEl);
  }

  // ── Print (T027 — unchanged logic) ──────────────────────────────────────────

  async renderAllPagesForPrint(dpi = 200): Promise<string[]> {
    if (!this.pdfDoc) return [];
    const pages = Array.from({ length: this._pageCount }, (_, i) => i + 1);
    return this.renderPagesForPrint(pages, dpi);
  }

  /** Size of page `n` in points, as printed (with the page's and the view's rotation). */
  async pageSizeForPrint(n: number): Promise<{ w: number; h: number }> {
    if (!this.pdfDoc || n < 1 || n > this._pageCount) return { w: 595.28, h: 841.89 };
    const page = await this.pdfDoc.getPage(n);
    const v = page.getViewport({ scale: 1, rotation: (page.rotate + this._rotation) % 360 });
    return { w: v.width, h: v.height };
  }

  /** Page `n` rendered `widthPx` pixels wide, as it is rendered for printing (for the print preview). */
  async renderPageForPreview(n: number, widthPx: number): Promise<HTMLCanvasElement | null> {
    if (!this.pdfDoc || n < 1 || n > this._pageCount) return null;
    const page = await this.pdfDoc.getPage(n);
    const base = page.getViewport({ scale: 1, rotation: (page.rotate + this._rotation) % 360 });
    return this.renderPageAsPrinted(n, widthPx / base.width);
  }

  async renderPagesForPrint(pageNumbers: number[], dpi = 200): Promise<string[]> {
    if (!this.pdfDoc) return [];
    const results: string[] = [];
    for (const i of pageNumbers) {
      if (i < 1 || i > this._pageCount) continue;
      const canvas = await this.renderPageAsPrinted(i, dpi / 72);
      if (canvas) results.push(canvas.toDataURL("image/jpeg", 0.92).split(",")[1]);
    }
    return results;
  }

  /**
   * Page `n` as it prints, `scale` canvas pixels per point, on white: the PDF
   * with its own annotations (print intent: those not flagged for printing
   * are left out), the form fields with the values filled in the app, and
   * PDF Rider's annotations on top, drawn by the same code as the overlay.
   * The displayed PDF has PDF Rider's saved annotations stripped (the overlay
   * draws them from the store), so they would be missing otherwise.
   * The print preview and the printout both come from here.
   */
  private async renderPageAsPrinted(n: number, scale: number): Promise<HTMLCanvasElement | null> {
    return this.renderPageOnWhite(n, scale, "print", true);
  }

  /**
   * Page `n` for File › Export pages as images, `scale` canvas pixels per
   * point, on white: as the viewer shows it (its annotations, the form values
   * filled in the app, PDF Rider's annotations) or, without `annotations`,
   * the page's content alone.
   */
  async renderPageImage(n: number, scale: number, annotations: boolean): Promise<HTMLCanvasElement | null> {
    if (!this.pdfDoc || n < 1 || n > this._pageCount) return null;
    return this.renderPageOnWhite(n, scale, "display", annotations);
  }

  private async renderPageOnWhite(n: number, scale: number, intent: "print" | "display", annotations: boolean): Promise<HTMLCanvasElement | null> {
    const doc = this.pdfDoc;
    if (!doc) return null;
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale, rotation: (page.rotate + this._rotation) % 360 });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    if (annotations && this._formValues.size > 0) {
      const widgets = await page.getAnnotations({ intent }) as WidgetData[];
      for (const [id, entry] of formStorageEntries(widgets, this._formValues)) doc.annotationStorage.setValue(id, entry);
    }
    await page.render({
      canvasContext: ctx,
      viewport,
      intent,
      annotationMode: annotations ? AnnotationMode.ENABLE_STORAGE : AnnotationMode.DISABLE,
      ...(intent === "print" ? { printAnnotationStorage: doc.annotationStorage.print } : {}),
    }).promise;

    if (!annotations) return canvas;
    await drawAnnotations(ctx, this._store.getForPage(n), {
      toCanvas: (x, y) => viewport.convertToViewportPoint(x, y) as [number, number],
      scale,
      rotation: viewport.rotation,
      lineScale: scale,
    });
    return canvas;
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────────

  isLoaded(): boolean { return this.pdfDoc !== null; }

  /** Gives back the memory of every drawn page (the tab is hidden); they draw again when shown. */
  releasePages(): void {
    // Every page, not only those marked rendered: a page being drawn again (at
    // a new zoom) still shows, and holds, its previous drawing.
    this.queue.clear();
    for (const pv of this.pageViews) pv.clear();
  }

  /** Drops the page views; their overlays stop listening and release their canvases. */
  private destroyPageViews(): void {
    this.queue.clear();
    this.near.clear();
    for (const pv of this.pageViews) pv.destroy();
    this.scrollEl.innerHTML = "";
    this.pageViews = [];
  }

  async close(): Promise<void> {
    this.observer?.disconnect();
    if (this._scrollHandler) { this.scrollEl.removeEventListener("scroll", this._scrollHandler); this._scrollHandler = null; }
    this.resizeObserver?.disconnect();
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.destroyPageViews();
    // Not loaded from now on (a load started meanwhile is not undone below).
    const doc = this.pdfDoc;
    this.pdfDoc = null;
    this._pageCount   = 0;
    this._currentPage = 1;
    this.pageDimensions = [];
    const worker = this.worker;
    this.worker = null;
    if (doc) await doc.destroy();
    worker?.destroy();
  }

  // ── Backward-compat shims (removed in T016) ──────────────────────────────────

  /** @deprecated Use buildLayout() + IntersectionObserver instead. */
  async render(): Promise<void> {
    if (!this.pdfDoc) return;
    this.buildLayout();
  }

  /** @deprecated Kept for transition; per-page form layers are built in PdfPageView.render(). */
  async buildFormLayer(
    _container: HTMLElement,
    _storedValues: Map<string, string>,
    _onChange: (name: string, val: string) => void
  ): Promise<void> { /* no-op during transition */ }

  /** @deprecated Kept for transition; link annotations are now per-page. */
  async getPageLinkAnnotations(): Promise<Array<{ url: string; rect: [number, number, number, number] }>> {
    return [];
  }
}
