// Redaction marks over the pages while the Redact sheet is open: one layer
// per page (above the text and form layers) with a box per mark, placed as a
// share of the page so that it follows zoom. Marking areas, the layer takes
// the pointer and a dragged box becomes an area; marking text, the pointer
// goes through to the text layer and a selection becomes areas
// (`fromSelection`). Marks are kept in PDF user space (redact.ts).

import type { PdfRect, RedactMarks } from "./redact";
import type { RedactMode } from "./redact-sheet";

/** What the layer needs of a pdf.js viewport. */
export interface ViewportLike {
  width: number;
  height: number;
  convertToPdfPoint(x: number, y: number): number[];
  convertToViewportRectangle(rect: number[]): number[];
}

/** What the layer needs of a page view (pdf-viewer.ts PdfPageView). */
export interface PageLike {
  pageNum: number;
  wrapper: HTMLElement;
  viewport: ViewportLike | null;
}

/** A drag shorter than this (px, both ways) is a click: no box. */
const MIN_DRAG = 4;

export class RedactLayer {
  private mode: RedactMode | null = null;
  private locked = false;
  private areaHandlers: ((page: number, rect: PdfRect) => void)[] = [];

  constructor(private readonly pages: () => PageLike[], private readonly marks: RedactMarks) {
    marks.onChange(() => this.refresh());
  }

  /** Shows the marks and lets the user mark in `mode`. */
  show(mode: RedactMode): void {
    this.mode = mode;
    this.refresh();
  }

  hide(): void {
    this.mode = null;
    for (const p of this.pages()) p.wrapper.querySelector(".redact-layer")?.remove();
  }

  get shown(): boolean { return this.mode !== null; }

  /** While the redactions are being applied, no box can be dragged. */
  setLocked(locked: boolean): void {
    this.locked = locked;
    this.refresh();
  }

  /** A box was dragged on `page`: the area, in PDF user space. */
  onArea(cb: (page: number, rect: PdfRect) => void): void { this.areaHandlers.push(cb); }

  /** Draws the marks again (after a page was drawn, zoomed or turned). */
  refresh(): void {
    if (!this.mode) return;
    for (const p of this.pages()) {
      const layer = this.layerOf(p);
      layer.classList.toggle("drawing", this.mode === "area" && !this.locked);
      layer.querySelectorAll(".redact-box:not(.pending)").forEach(b => b.remove());
      const vp = p.viewport;
      if (!vp) continue;
      for (const m of this.marks.forPage(p.pageNum)) {
        const [a, b, c, d] = vp.convertToViewportRectangle([m.x, m.y, m.x + m.width, m.y + m.height]);
        const box = document.createElement("div");
        box.className = "redact-box";
        box.setAttribute("aria-hidden", "true");
        box.dataset["mark"] = String(m.id);
        place(box, Math.min(a, c) / vp.width, Math.min(b, d) / vp.height, Math.abs(c - a) / vp.width, Math.abs(d - b) / vp.height);
        layer.append(box);
      }
    }
  }

  /**
   * The areas a text selection covers, page by page: one per line of
   * selected text, a little taller than the text layer's spans (which stop
   * at the baseline) so descenders are covered.
   */
  fromSelection(sel: Selection | null): { page: number; rect: PdfRect }[] {
    if (!sel || sel.isCollapsed || !sel.rangeCount) return [];
    const out: { page: number; rect: PdfRect }[] = [];
    const pages = this.pages();
    for (let i = 0; i < sel.rangeCount; i++) {
      const rects = [...sel.getRangeAt(i).getClientRects()].filter(r => r.width > 0.5 && r.height > 0.5);
      for (const p of pages) {
        const vp = p.viewport;
        if (!vp) continue;
        const box = p.wrapper.getBoundingClientRect();
        const mine = rects.filter(r => {
          const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
          return cx >= box.left && cx <= box.right && cy >= box.top && cy <= box.bottom;
        });
        for (const line of mergeLines(mine)) {
          const pad = line.height * 0.25;
          out.push({ page: p.pageNum, rect: this.toPdf(p, box, line.left, line.top, line.right, line.bottom + pad) });
        }
      }
    }
    return out;
  }

  private layerOf(p: PageLike): HTMLElement {
    let layer = p.wrapper.querySelector<HTMLElement>(":scope > .redact-layer");
    if (layer) return layer;
    layer = document.createElement("div");
    layer.className = "redact-layer";
    layer.addEventListener("pointerdown", e => this.drag(p, layer!, e));
    p.wrapper.append(layer);
    return layer;
  }

  private drag(p: PageLike, layer: HTMLElement, down: PointerEvent | MouseEvent): void {
    if (this.mode !== "area" || this.locked || down.button !== 0 || !p.viewport) return;
    down.preventDefault();
    const box = p.wrapper.getBoundingClientRect();
    const pending = document.createElement("div");
    pending.className = "redact-box pending";
    pending.setAttribute("aria-hidden", "true");
    layer.append(pending);
    const id = (down as PointerEvent).pointerId;
    if (id !== undefined) layer.setPointerCapture?.(id);
    const at = (e: MouseEvent) => [e.clientX, e.clientY] as const;
    const [x0, y0] = at(down);
    const draw = (x1: number, y1: number) => place(
      pending,
      (Math.min(x0, x1) - box.left) / box.width, (Math.min(y0, y1) - box.top) / box.height,
      Math.abs(x1 - x0) / box.width, Math.abs(y1 - y0) / box.height,
    );
    const move = (e: Event) => draw(...at(e as MouseEvent));
    const up = (e: Event) => {
      layer.removeEventListener("pointermove", move);
      layer.removeEventListener("pointerup", up);
      layer.removeEventListener("pointercancel", up);
      pending.remove();
      if (e.type === "pointercancel") return;
      const [x1, y1] = at(e as MouseEvent);
      if (Math.abs(x1 - x0) < MIN_DRAG && Math.abs(y1 - y0) < MIN_DRAG) return;
      const rect = this.toPdf(p, box, x0, y0, x1, y1);
      for (const cb of this.areaHandlers) cb(p.pageNum, rect);
    };
    layer.addEventListener("pointermove", move);
    layer.addEventListener("pointerup", up);
    layer.addEventListener("pointercancel", up);
    draw(x0, y0);
  }

  /** Client coordinates (two corners) on page `p` drawn at `box` → PDF user space. */
  private toPdf(p: PageLike, box: DOMRect, x0: number, y0: number, x1: number, y1: number): PdfRect {
    const vp = p.viewport!;
    const sx = vp.width / box.width, sy = vp.height / box.height;
    const clampX = (x: number) => Math.min(Math.max((x - box.left) * sx, 0), vp.width);
    const clampY = (y: number) => Math.min(Math.max((y - box.top) * sy, 0), vp.height);
    const corners = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => vp.convertToPdfPoint(clampX(x), clampY(y)));
    const xs = corners.map(c => c[0]), ys = corners.map(c => c[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
  }
}

function place(el: HTMLElement, left: number, top: number, width: number, height: number): void {
  el.style.left = `${left * 100}%`;
  el.style.top = `${top * 100}%`;
  el.style.width = `${width * 100}%`;
  el.style.height = `${height * 100}%`;
}

/** Selection rectangles (one per span) joined into one per line. */
function mergeLines(rects: DOMRect[]): { left: number; top: number; right: number; bottom: number; height: number }[] {
  const sorted = [...rects].sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: { left: number; top: number; right: number; bottom: number; height: number }[] = [];
  for (const r of sorted) {
    const last = lines[lines.length - 1];
    const h = r.height;
    if (last && Math.abs(last.top - r.top) < h * 0.5 && Math.abs(last.bottom - r.bottom) < h * 0.5 && r.left <= last.right + h) {
      last.left = Math.min(last.left, r.left);
      last.right = Math.max(last.right, r.right);
      last.top = Math.min(last.top, r.top);
      last.bottom = Math.max(last.bottom, r.bottom);
      last.height = last.bottom - last.top;
    } else {
      lines.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, height: h });
    }
  }
  return lines;
}
