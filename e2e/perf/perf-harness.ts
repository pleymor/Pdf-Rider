// Performance harness (docs/perf-checkup.md): mounts the real PdfViewer and
// PdfPageView, with timing probes wrapped around their methods, and exposes
// window.perf for e2e/perf/perf.e2e.mjs to drive. Not part of the app build.
//
// What it records:
//   open    t0 → pdf.js document loaded → page sizes read (buildLayout) →
//           page 1 canvas drawn → page 1 text/link/form layers done
//   render  per page render: canvas phase (getPage + pdf.js render + blit),
//           text layer, link layer, form layer; renders in flight at once
//   scroll  per page: time from entering the viewport to its canvas being
//           drawn; share of frames where part of the viewport shows a blank
//           page; long tasks; canvas memory held; JS heap
import * as pdfjs from "pdfjs-dist";
import { PdfViewer, PdfPageView } from "../../src/pdf-viewer";

type Ms = number;
const now = () => performance.now();

interface RenderRec { page: number; start: Ms; canvas: Ms; text: Ms; link: Ms; form: Ms; end: Ms; nearViewportAtEnd: boolean }
const renders: RenderRec[] = [];
const painted = new WeakSet<PdfPageView>();
let inFlight = 0;
let maxInFlight = 0;
const open: Record<string, Ms> = {};
// Time spent waiting for the pdf.js worker, per call kind (getPage,
// getTextContent, getAnnotations): the worker answers one request at a time.
const waits: Record<string, number[]> = { getPage: [], getTextContent: [], getAnnotations: [] };
let patchedPageProto = false;
function patchPageProto(page: object): void {
  if (patchedPageProto) return;
  patchedPageProto = true;
  const proto = Object.getPrototypeOf(page) as Record<string, AnyFn>;
  for (const m of ["getTextContent", "getAnnotations"]) {
    const orig = proto[m];
    proto[m] = async function (this: unknown, ...a: unknown[]) {
      const t = now();
      try { return await orig.apply(this, a); } finally { waits[m].push(now() - t); }
    };
  }
}

// ── Probes on PdfPageView ─────────────────────────────────────────────────────

type AnyFn = (...a: unknown[]) => Promise<unknown>;
const P = PdfPageView.prototype as unknown as Record<string, AnyFn> & { clear(): void };
const cur = new WeakMap<PdfPageView, RenderRec>();

const origRender = P.render;
P.render = async function (this: PdfPageView, ...a: unknown[]) {
  if ((this as unknown as { rendering: boolean }).rendering) return origRender.apply(this, a);
  const rec: RenderRec = { page: this.pageNum, start: now(), canvas: NaN, text: NaN, link: NaN, form: NaN, end: NaN, nearViewportAtEnd: false };
  cur.set(this, rec);
  inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
  try { return await origRender.apply(this, a); }
  finally {
    // With the layers deferred, render() returns right after the blit: the
    // page is visible (a no-op if the size change or the text layer came first).
    if ((this as unknown as { rendered: boolean }).rendered) markPainted(this);
    inFlight--;
    rec.end = now();
    const r = this.wrapper.getBoundingClientRect();
    const s = scrollEl.getBoundingClientRect();
    rec.nearViewportAtEnd = r.bottom > s.top - 200 && r.top < s.bottom + 200;
    renders.push(rec);
  }
};
// Layers may be built after render() has returned (deferred): they count as
// work in flight, and page 1's layers are done when its form layer is.
let layersInFlight = 0;
const wrapPhase = (name: string, key: "text" | "link" | "form", markCanvas = false) => {
  const orig = P[name];
  P[name] = async function (this: PdfPageView, ...a: unknown[]) {
    const rec = cur.get(this);
    if (markCanvas) markPainted(this);
    const t = now();
    layersInFlight++;
    try { return await orig.apply(this, a); } finally {
      layersInFlight--;
      if (rec) rec[key] = now() - t;
      if (key === "form" && this.pageNum === 1 && !open.page1Done) open.page1Done = now();
    }
  };
};
/** The canvas has just been blitted: the page is visible from here. */
function markPainted(v: PdfPageView): void {
  if (painted.has(v)) return;
  painted.add(v);
  const rec = cur.get(v);
  if (rec && Number.isNaN(rec.canvas)) rec.canvas = now();
  if (v.pageNum === 1 && !open.page1Canvas) open.page1Canvas = now();
  firstPaint.get(v)?.();
}
// render() resizes the wrapper right after the blit (and before the layers).
const origSize = (P as unknown as { setPlaceholderSize(w: number, h: number): void }).setPlaceholderSize;
(P as unknown as { setPlaceholderSize(w: number, h: number): void }).setPlaceholderSize = function (this: PdfPageView, w: number, h: number) {
  origSize.call(this, w, h);
  if (this.rendering) markPainted(this);
};
wrapPhase("buildTextLayer", "text", true);
wrapPhase("buildLinkLayer", "link");
wrapPhase("buildFormLayer", "form");
const origClear = P.clear;
P.clear = function (this: PdfPageView) { painted.delete(this); return origClear.call(this); };
const firstPaint = new WeakMap<PdfPageView, () => void>();

// ── Probes on PdfViewer ───────────────────────────────────────────────────────

const scrollEl = document.getElementById("viewer-scroll") as HTMLElement;
const viewer = new PdfViewer();
viewer.onResizeCb = () => viewer.reflow(); // main.ts at the default zoom
{
  let doc: unknown = null;
  Object.defineProperty(viewer, "pdfDoc", {
    get: () => doc,
    set: (v) => {
      doc = v;
      if (!v) return;
      if (!open.docLoaded) open.docLoaded = now();
      const d = v as { getPage(n: number): Promise<object> };
      const orig = d.getPage.bind(d);
      d.getPage = async (n: number) => {
        const t = now();
        const p = await orig(n);
        waits.getPage.push(now() - t);
        patchPageProto(p);
        return p;
      };
    },
  });
  const V = PdfViewer.prototype as unknown as { buildLayout(): void };
  const origBuild = V.buildLayout;
  V.buildLayout = function (this: PdfViewer) {
    if (!open.layout) open.layout = now();
    try { return origBuild.call(this); } finally { if (!open.layoutEnd) open.layoutEnd = now(); }
  };
}

const views = () => viewer.pageViews;
const visibleViews = () => {
  const s = scrollEl.getBoundingClientRect();
  return views().filter((v) => { const r = v.wrapper.getBoundingClientRect(); return r.bottom > s.top && r.top < s.bottom; });
};
/** A canvas sized by a render (the viewer's canvases start at 0×0; a fresh canvas is 300×150 and holds no backing store). */
const sized = (c: HTMLCanvasElement) => c.width > 0 && c.height > 0 && !(c.width === 300 && c.height === 150);
/** Pixels held by page and annotation canvases sized by a render. */
const canvasBytes = () => {
  let b = 0;
  for (const c of scrollEl.querySelectorAll("canvas")) if (sized(c)) b += c.width * c.height * 4;
  return b;
};
const heap = () => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? NaN;

const longTasks: Array<{ start: Ms; dur: Ms }> = [];
new PerformanceObserver((l) => { for (const e of l.getEntries()) longTasks.push({ start: e.startTime, dur: e.duration }); })
  .observe({ type: "longtask", buffered: true });

const median = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const p95 = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]; };
const frame = () => new Promise<number>((r) => requestAnimationFrame(r));

async function waitIdle(timeout = 60000): Promise<void> {
  const t = now();
  let quiet = 0;
  while (now() - t < timeout) {
    await frame();
    // Deferred layers start within 300 ms of their page's render.
    quiet = inFlight === 0 && layersInFlight === 0 ? quiet + 1 : 0;
    if (quiet > 25) return;
  }
}

const perf = {
  /** Opens `url` the way PdfViewer.load() does, and times each stage. */
  async open(url: string) {
    for (const k of Object.keys(open)) delete open[k];
    renders.length = 0; maxInFlight = 0; longTasks.length = 0;
    for (const k in waits) waits[k].length = 0;
    // Worker start-up alone (the app starts a new worker for every document).
    const tw = now();
    const w = new pdfjs.PDFWorker();
    await w.promise;
    const workerStartup = now() - tw;
    w.destroy();
    const t0 = now();
    const firstPainted = new Promise<number>((resolve) => {
      const iv = setInterval(() => {
        const v = views()[0];
        if (v && painted.has(v)) { clearInterval(iv); requestAnimationFrame(() => resolve(now())); }
      }, 1);
    });
    await (viewer as unknown as { _openDoc(u: string): Promise<void> })._openDoc(url);
    const tOpened = now();
    const tPaint = await firstPainted;
    await waitIdle();
    const p1 = renders.find((r) => r.page === 1);
    return {
      pages: viewer.pageCount,
      workerStartup,
      getPageCalls: waits.getPage.length,
      getDocument: open.docLoaded - t0,
      pageSizesLoop: open.layout - open.docLoaded,
      buildLayout: open.layoutEnd - open.layout,
      openDocTotal: tOpened - t0,
      firstCanvasPainted: tPaint - t0,
      page1CanvasPhase: p1 ? p1.canvas - p1.start : NaN,
      page1Text: p1?.text, page1Link: p1?.link, page1Form: p1?.form,
      page1AllLayersDone: open.page1Done - t0,
      initialRenders: renders.length,
      maxInFlight,
      longTasksDuringOpen: longTasks.length,
      longestTask: Math.max(0, ...longTasks.map((l) => l.dur)),
      canvasMiB: canvasBytes() / 1048576,
      heapMiB: heap() / 1048576,
    };
  },

  /**
   * Scrolls down at `pxPerSec` for `ms` (or until the end), one step a frame,
   * like a held-down scroll wheel, and reports how fast pages show up.
   */
  async scroll(pxPerSec: number, ms: number) {
    scrollEl.scrollTop = 0;
    await waitIdle();
    renders.length = 0; maxInFlight = 0; longTasks.length = 0;
    for (const k in waits) waits[k].length = 0;
    const entered = new Map<number, Ms>();
    const latency: number[] = [];
    const pending = new Map<number, Ms>();
    for (const v of views()) firstPaint.delete(v);
    let frames = 0, blankFrames = 0, blankArea = 0;
    let last = now();
    const t0 = last;
    const heap0 = heap();
    let maxCanvas = 0;
    while (now() - t0 < ms) {
      const t = await frame();
      const dt = t - last; last = t;
      const before = scrollEl.scrollTop;
      scrollEl.scrollTop += (pxPerSec * dt) / 1000;
      if (scrollEl.scrollTop === before && now() - t0 > 200) break; // bottom reached
      frames++;
      const s = scrollEl.getBoundingClientRect();
      let blank = 0;
      for (const v of visibleViews()) {
        const r = v.wrapper.getBoundingClientRect();
        if (!entered.has(v.pageNum)) {
          entered.set(v.pageNum, t);
          if (painted.has(v)) latency.push(0);
          else {
            pending.set(v.pageNum, t);
            firstPaint.set(v, () => { const e = pending.get(v.pageNum); if (e !== undefined) { latency.push(now() - e); pending.delete(v.pageNum); } });
          }
        }
        if (!painted.has(v)) blank += Math.max(0, Math.min(r.bottom, s.bottom) - Math.max(r.top, s.top));
      }
      if (blank > 0) { blankFrames++; blankArea += blank / s.height; }
      maxCanvas = Math.max(maxCanvas, canvasBytes());
    }
    const scrolled = now() - t0;
    await waitIdle();
    const wasted = renders.filter((r) => !r.nearViewportAtEnd).length;
    const canvasPh = renders.map((r) => r.canvas - r.start).filter(Number.isFinite);
    return {
      pxPerSec, durationMs: Math.round(scrolled), frames,
      pagesEntered: entered.size,
      neverPaintedWhileScrolling: pending.size,
      latencyMedian: median(latency), latencyP95: p95(latency), latencyMax: Math.max(0, ...latency),
      blankFramePct: (100 * blankFrames) / Math.max(1, frames),
      blankViewportPct: (100 * blankArea) / Math.max(1, frames),
      renders: renders.length, rendersFarFromViewportWhenDone: wasted,
      maxInFlight,
      canvasPhaseMedian: median(canvasPh), canvasPhaseP95: p95(canvasPh),
      waitTextContentMedian: median(waits.getTextContent), waitAnnotationsMedian: median(waits.getAnnotations), waitGetPageMedian: median(waits.getPage),
      textMedian: median(renders.map((r) => r.text)), linkMedian: median(renders.map((r) => r.link)), formMedian: median(renders.map((r) => r.form)),
      longTasks: longTasks.length, longTaskTotalMs: longTasks.reduce((a, l) => a + l.dur, 0), longestTask: Math.max(0, ...longTasks.map((l) => l.dur)),
      maxCanvasMiB: maxCanvas / 1048576, canvasMiBAfter: canvasBytes() / 1048576,
      canvasesSizedAfter: [...scrollEl.querySelectorAll("canvas.page-canvas")].filter((c) => sized(c as HTMLCanvasElement)).length,
      heapDeltaMiB: (heap() - heap0) / 1048576,
    };
  },

  /** Each worker call for page `n` alone, with nothing else in flight. */
  async micro(n: number) {
    await waitIdle();
    const doc = viewer.document!;
    const t = async (f: () => Promise<unknown>) => { const a = now(); await f(); return now() - a; };
    const page = await doc.getPage(n) as unknown as { getTextContent(): Promise<unknown>; getAnnotations(o?: unknown): Promise<unknown>; getOperatorList(): Promise<unknown>; cleanup(): void };
    return {
      getPageAgain: await t(() => doc.getPage(n)),
      getOperatorList: await t(() => page.getOperatorList()),
      getTextContent: await t(() => page.getTextContent()),
      getTextContentAgain: await t(() => page.getTextContent()),
      getAnnotations: await t(() => page.getAnnotations()),
      getAnnotationsDisplay: await t(() => page.getAnnotations({ intent: "display" })),
    };
  },

  /** Jumps to page `n` (like typing a page number) and times until it is drawn. */
  async jump(n: number) {
    await waitIdle();
    renders.length = 0; maxInFlight = 0;
    const v = views()[n - 1];
    const t0 = now();
    const done = new Promise<number>((resolve) => {
      if (painted.has(v)) resolve(now());
      else firstPaint.set(v, () => requestAnimationFrame(() => resolve(now())));
    });
    viewer.goToPage(n, "instant");
    const t = await done;
    await waitIdle();
    return { page: n, toPaintedMs: t - t0, rendersStarted: renders.length, maxInFlight };
  },
};

(window as unknown as { perf: typeof perf; viewer: PdfViewer; ready: boolean }).perf = perf;
(window as unknown as { viewer: PdfViewer }).viewer = viewer;
(window as unknown as { ready: boolean }).ready = true;
