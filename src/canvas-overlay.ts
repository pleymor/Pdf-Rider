import {
  canvasToPdf,
  hexToRgb,
  pdfToCanvas,
  rgbToCss,
  rgbToHex,
  type ActiveToolState,
  type Annotation,
  type CircleAnnotation,
  type InkAnnotation,
  type InkNib,
  type MarkupAnnotation,
  type NoteAnnotation,
  type MarkupStyle,
  type RectAnnotation,
  type RgbColor,
  type SignatureAnnotation,
  type TextAlignmentValue,
  type TextAnnotation,
  type ToolKind,
} from "./models";
import { lockedResize } from "./locked-resize";
import { type SignatureVector } from "./signature-ink";
import { drawAnnotation, loadSignatureImage, normRotation, relativeRotation, textFont, wrapLines, type AnnotationGeometry } from "./annotation-draw";
import { boxesOnPage, lineBoxes, markupBounds, quadFromBox, quadsHit, type Box } from "./text-markup";
import { NoteLayer, noteAtScreen } from "./notes";
import { addPoint, eraseStrokes, finishPressures, inkBounds, isInkTool, joinPressures, mapStrokes, smoothInk, strokesNear } from "./ink";
import { MIN_POINT_GAP } from "./signature-ink";

/** Points of a kept stroke, about this far apart (canvas px) along its curve: the same while it is drawn. */
const INK_STEP = 1;

/** Selection outline and handles: the C crimson (drawn on the white page in both themes). */
const SELECTION_COLOR = "#b3133d";

/** Minimal duck-type for pdfjs PageViewport — avoids importing pdfjs-dist here. */
interface PdfViewport {
  convertToViewportPoint(pdfX: number, pdfY: number): number[];
  convertToPdfPoint(viewX: number, viewY: number): number[];
  rotation: number;
}

type AnnotationCreatedHandler      = (ann: Annotation) => void;
type AnnotationMovedHandler        = (ann: Annotation) => void;
type AnnotationRemovedHandler      = (ann: Annotation) => void;
type AnnotationReorderHandler      = (ann: Annotation, dir: "front" | "back") => void;
type TextAnnotationSelectedHandler  = (ann: TextAnnotation | null) => void;
type ShapeAnnotationSelectedHandler = (ann: RectAnnotation | CircleAnnotation | null) => void;
type MarkupAnnotationSelectedHandler = (ann: MarkupAnnotation | null) => void;
type InkAnnotationSelectedHandler = (ann: InkAnnotation | null) => void;
type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

const HANDLE_R = 4; // half-size of handle squares in px
const HANDLE_HIT = 7; // hit radius in px
const HANDLE_CURSORS: Record<ResizeHandle, string> = {
  nw: "nw-resize", n: "n-resize",  ne: "ne-resize",
  e:  "e-resize",  se: "se-resize", s:  "s-resize",
  sw: "sw-resize", w:  "w-resize",
};
const MIN_SIZE_PT = 10; // minimum annotation dimension in PDF pts
/** The eraser's reach, in px (plus half the line it crosses). */
const ERASER_R = 8;
/** The eraser's cursor: a ring the size of its reach. */
const ERASER_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18"><circle cx="9" cy="9" r="${ERASER_R}" fill="white" fill-opacity=".5" stroke="black"/></svg>`,
)}") 9 9, crosshair`;
/** A pen keeps a point only this far (px) from the last one. */

export class CanvasOverlay {
  private canvas: HTMLCanvasElement;
  private container: HTMLElement;
  private ctx: CanvasRenderingContext2D;
  /**
   * Highlights are drawn here, under the text layer and multiplied onto the
   * page like a highlighter pen (see .page-markup-canvas). It holds memory
   * only while the page has some. Without it, they go on the main canvas.
   */
  private markupCanvas: HTMLCanvasElement | null;

  private style: ActiveToolState;
  private activeTool: ToolKind = "select";
  private editingAnn: Annotation | null = null;

  // ── Draw state ──────────────────────────────────────────────────────────────
  private isDrawing = false;
  private startX = 0;
  private startY = 0;

  // ── Select / move / resize state ────────────────────────────────────────────
  private selected: Annotation | null = null;
  private dragging = false;
  private resizing = false;
  private resizeHandle: ResizeHandle | null = null;
  /** PDF-coord anchor for the FIXED edge during resize */
  private resizeAnchorX = 0;
  private resizeAnchorY = 0;
  private dragTarget: Annotation | null = null;
  private dragOrigX = 0;
  private dragOrigY = 0;
  private dragOrigW = 0;
  private dragOrigH = 0;
  private dragOffsetX = 0;
  private dragOffsetY = 0;
  /** PDF coords of the mouse at drag-start — used for delta-based dragging. */
  private dragStartPdfX = 0;
  private dragStartPdfY = 0;
  /** A drawing's strokes when its move or resize began. */
  private dragOrigStrokes: number[][] | null = null;

  // ── Draw tool (pen, eraser) ─────────────────────────────────────────────────
  /** The stroke being drawn: its pointer, points (PDF space) and pressures. */
  /** The stroke being drawn: its points in canvas pixels (smoothed as the signature pad does), its pressures. */
  private inkStroke: { pointerId: number; points: number[]; pressures: number[]; pen: boolean } | null = null;
  /**
   * The drawing the next stroke joins: strokes made on one page with the pen
   * in hand, in one colour and width, make one drawing (selected, moved and
   * deleted together; the eraser takes them one by one).
   */
  /** The drawing the next stroke joins: shared by every page's overlay, so a stroke on another page ends it. */
  private static inkGroup: InkAnnotation | null = null;
  /** An eraser drag: its pointer, and whether it erased anything yet (one undo step). */
  private erasing: { pointerId: number; erased: boolean } | null = null;

  // ── Page state ──────────────────────────────────────────────────────────────
  private currentPage = 1;
  private pageHeightPt = 841;
  private scale = 1.5;
  private viewport: PdfViewport | null = null;
  private viewportRotation = 0;

  // ── Callbacks ───────────────────────────────────────────────────────────────
  private createdHandlers:      AnnotationCreatedHandler[]      = [];
  private movedHandlers:        AnnotationMovedHandler[]        = [];
  private removedHandlers:      AnnotationRemovedHandler[]      = [];
  private reorderHandlers:      AnnotationReorderHandler[]      = [];
  private textSelectedHandlers:  TextAnnotationSelectedHandler[]  = [];
  private shapeSelectedHandlers: ShapeAnnotationSelectedHandler[] = [];
  private markupSelectedHandlers: MarkupAnnotationSelectedHandler[] = [];
  private inkSelectedHandlers: InkAnnotationSelectedHandler[] = [];

  /** Called on hover when no annotation is hit; return the desired cursor string (e.g. "pointer") or "" for default. */
  onHoverCursor: ((offsetX: number, offsetY: number) => string) | null = null;

  private committed: Annotation[] = [];
  /** The page's sticky notes: buttons over the page (see notes.ts). */
  private notes: NoteLayer;

  // ── Before-modify callbacks ──────────────────────────────────────────────────
  private beforeModifyHandlers: (() => void)[] = [];

  constructor(canvas: HTMLCanvasElement, container: HTMLElement, initialStyle: ActiveToolState, markupCanvas: HTMLCanvasElement | null = null) {
    this.style = { ...initialStyle };
    this.canvas = canvas;
    this.markupCanvas = markupCanvas;
    this.container = container;
    this.ctx = this.canvas.getContext("2d")!;

    this.canvas.addEventListener("mousedown",    this.onMouseDown);
    this.canvas.addEventListener("mousemove",    this.onMouseMove);
    this.canvas.addEventListener("mouseup",      this.onMouseUp);
    this.canvas.addEventListener("mouseleave",   this.onMouseLeave);
    this.canvas.addEventListener("dblclick",     this.onDblClick);
    this.canvas.addEventListener("contextmenu",  this.onContextMenu);
    // The Draw tool: pointer events, for a pen's pressure and a finger.
    this.canvas.addEventListener("pointerdown",   this.onPointerDown);
    this.canvas.addEventListener("pointermove",   this.onPointerMove);
    this.canvas.addEventListener("pointerup",     this.onPointerUp);
    this.canvas.addEventListener("pointercancel", this.onPointerCancel);
    window.addEventListener("keydown", this.onKeyDown);

    // In select mode the canvas has pointer-events:none by default so text
    // selection works.  We listen on the container (always receives
    // events) to detect when the cursor is over an annotation and temporarily
    // flip pointer-events:auto so the canvas can handle clicks/drags.
    container.addEventListener("mousemove", this.onContainerMouseMove);
    container.addEventListener("mousedown", this.onContainerMouseDown);

    this.notes = new NoteLayer(container, {
      box: (a) => {
        const [x1, y1] = this.toCanvas(a.x, a.y + a.height);
        const [x2, y2] = this.toCanvas(a.x + a.width, a.y);
        return { left: Math.min(x1, x2), top: Math.min(y1, y2), size: Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)) };
      },
      toPdf: (x, y) => this.toPdf(x, y),
      pageWidth: () => parseFloat(this.canvas.style.width) || this.canvas.clientWidth,
      beforeModify: () => this.emitBeforeModify(),
      changed: (a) => this.emitMoved(a),
      removed: (a) => {
        const i = this.committed.indexOf(a);
        if (i !== -1) this.committed.splice(i, 1);
        this.emitRemoved(a);
      },
    });

    this.applyPointerEvents(this.activeTool);
  }

  onAnnotationCreated    (h: AnnotationCreatedHandler):      void { this.createdHandlers.push(h); }
  onAnnotationMoved      (h: AnnotationMovedHandler):        void { this.movedHandlers.push(h); }
  onAnnotationRemoved    (h: AnnotationRemovedHandler):      void { this.removedHandlers.push(h); }
  onAnnotationReordered  (h: AnnotationReorderHandler):      void { this.reorderHandlers.push(h); }
  onTextAnnotationSelected (h: TextAnnotationSelectedHandler):  void { this.textSelectedHandlers.push(h); }
  onShapeAnnotationSelected(h: ShapeAnnotationSelectedHandler): void { this.shapeSelectedHandlers.push(h); }
  onMarkupAnnotationSelected(h: MarkupAnnotationSelectedHandler): void { this.markupSelectedHandlers.push(h); }
  onInkAnnotationSelected(h: InkAnnotationSelectedHandler): void { this.inkSelectedHandlers.push(h); }

  /** Register a callback invoked just before any annotation is mutated (move,
   *  resize, delete, style change, text edit). Use to snapshot history. */
  onBeforeModify(h: () => void): void { this.beforeModifyHandlers.push(h); }
  private emitBeforeModify(): void { this.beforeModifyHandlers.forEach(h => h()); }

  private emit             (a: Annotation): void { this.createdHandlers.forEach(h => h(a)); }
  private emitMoved        (a: Annotation): void { this.movedHandlers.forEach(h => h(a)); }
  private emitRemoved      (a: Annotation): void { this.removedHandlers.forEach(h => h(a)); }
  private emitReordered    (a: Annotation, dir: "front" | "back"): void {
    this.reorderHandlers.forEach(h => h(a, dir));
  }
  private emitTextSelected  (a: TextAnnotation | null):                void { this.textSelectedHandlers.forEach(h => h(a)); }
  private emitShapeSelected (a: RectAnnotation | CircleAnnotation | null): void { this.shapeSelectedHandlers.forEach(h => h(a)); }
  private emitMarkupSelected(a: MarkupAnnotation | null): void { this.markupSelectedHandlers.forEach(h => h(a)); }
  private emitInkSelected(a: InkAnnotation | null): void { this.inkSelectedHandlers.forEach(h => h(a)); }
  /** Tells the selection listeners what is selected now. */
  private emitSelection(a: Annotation | null): void {
    this.emitTextSelected(a?.kind === "text" ? a : null);
    this.emitShapeSelected(a?.kind === "rect" || a?.kind === "circle" ? a : null);
    this.emitMarkupSelected(a?.kind === "markup" ? a : null);
    this.emitInkSelected(a?.kind === "ink" ? a : null);
  }

  get currentTool(): ToolKind { return this.activeTool; }

  /** Apply shape style fields to an existing rect/circle and redraw. */
  applyShapeAnnotationStyle(ann: RectAnnotation | CircleAnnotation, color: RgbColor, strokeWidth: number): void {
    this.emitBeforeModify();
    ann.color = { ...color };
    ann.strokeWidth = strokeWidth;
    this.redrawCommitted();
    this.emitMoved(ann);
  }

  /** Recolour an existing text markup and redraw. */
  applyMarkupAnnotationColor(ann: MarkupAnnotation, color: RgbColor): void {
    this.emitBeforeModify();
    ann.color = { ...color };
    this.redrawCommitted();
    this.emitMoved(ann);
  }

  /** Recolour a drawing, or change its line width, and redraw. */
  applyInkAnnotationStyle(ann: InkAnnotation, color: RgbColor, strokeWidth: number, nib: InkNib = ann.nib ?? "round"): void {
    this.emitBeforeModify();
    ann.color = { ...color };
    ann.strokeWidth = strokeWidth;
    if (nib === "calligraphy") ann.nib = nib; else delete ann.nib;
    this.redrawCommitted();
    this.emitMoved(ann);
  }

  /**
   * Marks the text of a selection that lies on this page: `rects` are the
   * client rects of the selected range (all pages), in window pixels. One
   * annotation for the page, one quad per line. Returns it, or null when
   * none of the selection is on this page.
   */
  markText(rects: readonly Box[], style: MarkupStyle, color: RgbColor): MarkupAnnotation | null {
    const r = this.canvas.getBoundingClientRect();
    const boxes = lineBoxes(boxesOnPage(rects, { left: r.left, top: r.top, right: r.right, bottom: r.bottom }));
    if (!boxes.length) return null;
    const quads = boxes.map(b => quadFromBox(b, (x, y) => this.toPdf(x, y)));
    const ann: MarkupAnnotation = {
      kind: "markup", page: this.currentPage, style,
      ...markupBounds(quads),
      color: { ...color }, quads,
    };
    this.committed.push(ann);
    this.redrawCommitted();
    this.emit(ann);
    return ann;
  }

  /** Apply text style fields to an existing annotation and redraw. */
  applyTextAnnotationStyle(
    ann: TextAnnotation,
    style: Pick<ActiveToolState, "color" | "fontSize" | "bold" | "italic" | "underline" | "alignment">
  ): void {
    this.emitBeforeModify();
    ann.color     = { ...style.color };
    ann.fontSize  = style.fontSize;
    ann.bold      = style.bold;
    ann.italic    = style.italic;
    ann.underline = style.underline;
    ann.alignment = style.alignment;
    this.redrawCommitted();
    this.emitMoved(ann);
  }

  setStyle(style: ActiveToolState): void {
    // Another colour, width or nib: the next stroke starts a new drawing.
    const c = this.style.color, n = style.color;
    if (c.r !== n.r || c.g !== n.g || c.b !== n.b || this.style.inkWidth !== style.inkWidth || this.style.inkNib !== style.inkNib) CanvasOverlay.inkGroup = null;
    this.style = { ...style };
    this.activeTool = style.tool;
    this.applyPointerEvents(style.tool);
  }

  setTool(tool: ToolKind): void {
    if (tool !== "select") {
      this.selected = null;
      this.dragging = false;
      this.resizing = false;
      this.dragTarget = null;
      this.redrawCommitted();
    }
    this.activeTool = tool;
    CanvasOverlay.inkGroup = null;
    this.applyPointerEvents(tool);
    if (tool === "text")         this.canvas.style.cursor = "text";
    else if (tool === "eraser")  this.canvas.style.cursor = ERASER_CURSOR;
    else if (tool === "select")  this.canvas.style.cursor = "default";
    else if (tool !== "signature" && tool !== "editText") this.canvas.style.cursor = "crosshair";
    else                         this.canvas.style.cursor = "";
  }

  private applyPointerEvents(tool: ToolKind): void {
    // Annotation canvas only captures events when a draw tool is active.
    // "select" and "signature" keep pointer-events:none so the text layer
    // (below in z-index) receives events and text can be selected.
    const isDrawTool = tool === "rect" || tool === "circle" || tool === "text" || tool === "note" || isInkTool(tool);
    this.canvas.style.pointerEvents = isDrawTool ? "auto" : "none";
    // A finger draws with the Draw tool, instead of scrolling.
    this.canvas.style.touchAction = isInkTool(tool) ? "none" : "";
  }

  /** Convert PDF user-space point → canvas pixel coords (handles rotation via viewport). */
  private toCanvas(pdfX: number, pdfY: number): [number, number] {
    if (this.viewport) {
      const r = this.viewport.convertToViewportPoint(pdfX, pdfY);
      return [r[0], r[1]];
    }
    const c = pdfToCanvas(pdfX, pdfY, this.scale, this.pageHeightPt);
    return [c.x, c.y];
  }

  /** Convert canvas pixel coords → PDF user-space point (handles rotation via viewport). */
  private toPdf(canvasX: number, canvasY: number): [number, number] {
    if (this.viewport) {
      const r = this.viewport.convertToPdfPoint(canvasX, canvasY);
      return [r[0], r[1]];
    }
    const p = canvasToPdf(canvasX, canvasY, this.scale, this.pageHeightPt);
    return [p.x, p.y];
  }

  syncToPage(page: number, scale: number, pageHeightPt: number, annotations: Annotation[], viewport?: PdfViewport): void {
    this.currentPage  = page;
    this.scale        = scale;
    this.pageHeightPt = pageHeightPt;
    this.viewport         = viewport ?? null;
    this.viewportRotation = viewport?.rotation ?? 0;
    this.selected = null;
    this.dragging = false;
    this.resizing = false;
    this.dragTarget = null;

    this.committed = [...annotations];
    this.redrawCommitted();
    this.renderNotes();
    // Always reset pointer-events to the correct state for the current tool.
    // Without this, if the canvas was left with pointer-events:auto (from a draw
    // mode or annotation hover) before loading a new PDF, form inputs below the
    // canvas would be unclickable.
    this.applyPointerEvents(this.activeTool);
  }

  // ── Bounding box ─────────────────────────────────────────────────────────────

  private getAnnBounds(ann: Annotation): { left: number; top: number; right: number; bottom: number } {
    const { scale } = this;
    if (ann.kind === "text") {
      const [bx, by]  = this.toCanvas(ann.x, ann.y);
      const lineH     = ann.fontSize * scale * 1.2;
      const lineCount = this.textLineCount(ann);
      const maxW      = ann.width * scale;
      const localTop    = -2 - ann.fontSize * scale;
      const localBottom = lineCount * lineH + 2;

      const rot = relativeRotation(ann, this.viewportRotation);
      if (rot === 0) {
        return { left: bx, right: bx + maxW, top: by + localTop, bottom: by + localBottom };
      }
      const cos = Math.cos((rot * Math.PI) / 180);
      const sin = Math.sin((rot * Math.PI) / 180);
      const corners: [number, number][] = [
        [0,    localTop],    [maxW, localTop],
        [maxW, localBottom], [0,    localBottom],
      ];
      const xs = corners.map(([lx, ly]) => bx + lx * cos - ly * sin);
      const ys = corners.map(([lx, ly]) => by + lx * sin + ly * cos);
      return {
        left: Math.min(...xs), right: Math.max(...xs),
        top:  Math.min(...ys), bottom: Math.max(...ys),
      };
    } else {
      // Convert the two opposite PDF corners and take the axis-aligned bounding box.
      const [x1, y1] = this.toCanvas(ann.x, ann.y + ann.height);            // PDF top-left
      const [x2, y2] = this.toCanvas(ann.x + ann.width, ann.y);             // PDF bottom-right
      return {
        left:   Math.min(x1, x2),
        top:    Math.min(y1, y2),
        right:  Math.max(x1, x2),
        bottom: Math.max(y1, y2),
      };
    }
  }

  private hitTest(cx: number, cy: number): Annotation | null {
    const P = 5;
    for (let i = this.committed.length - 1; i >= 0; i--) {
      const ann = this.committed[i];
      // A note is a button of its own, over the canvas (see notes.ts).
      if (ann.kind === "note") continue;
      // A text edit belongs to the page's text (Edit text mode), not to the annotations.
      if (ann.kind === "textEdit") continue;
      if (ann.kind === "markup") {
        if (quadsHit(ann.quads, (x, y) => this.toCanvas(x, y), cx, cy, P)) return ann;
        continue;
      }
      // A drawing: on its lines, not anywhere in its box (a circle drawn
      // around a figure leaves the figure clickable).
      if (ann.kind === "ink") {
        const r = Math.max(P, (ann.strokeWidth * this.scale) / 2 + 3);
        if (strokesNear(ann.strokes, (x, y) => this.toCanvas(x, y), cx, cy, r).length) return ann;
        continue;
      }
      const b = this.getAnnBounds(ann);
      if (cx >= b.left - P && cx <= b.right  + P &&
          cy >= b.top  - P && cy <= b.bottom + P) return this.committed[i];
    }
    return null;
  }

  // ── Resize handles ───────────────────────────────────────────────────────────

  /** Returns canvas-px positions of all handles for a selection box. */
  private handlePositions(b: { left: number; top: number; right: number; bottom: number }): Record<ResizeHandle, { x: number; y: number }> {
    const mx = (b.left + b.right)  / 2;
    const my = (b.top  + b.bottom) / 2;
    return {
      nw: { x: b.left,  y: b.top    }, n: { x: mx,     y: b.top    }, ne: { x: b.right, y: b.top    },
      e:  { x: b.right, y: my       },                                  w: { x: b.left,  y: my       },
      sw: { x: b.left,  y: b.bottom }, s: { x: mx,     y: b.bottom }, se: { x: b.right, y: b.bottom },
    };
  }

  private handlesFor(ann: Annotation): ResizeHandle[] {
    if (ann.kind === "text") return ["w", "e"];
    // Text markup follows the text: it is not moved or resized.
    if (ann.kind === "markup") return [];
    // A signature keeps its proportions: corners only.
    if (ann.kind === "signature") return ["nw", "ne", "se", "sw"];
    return ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
  }

  private hitHandle(cx: number, cy: number, ann: Annotation): ResizeHandle | null {
    const SEL_PAD = 5;
    const b = this.getAnnBounds(ann);
    const box = { left: b.left - SEL_PAD, top: b.top - SEL_PAD, right: b.right + SEL_PAD, bottom: b.bottom + SEL_PAD };
    const positions = this.handlePositions(box);
    for (const h of this.handlesFor(ann)) {
      const p = positions[h];
      if (Math.abs(cx - p.x) <= HANDLE_HIT && Math.abs(cy - p.y) <= HANDLE_HIT) return h;
    }
    return null;
  }

  /** Remaps a canvas-space handle to the PDF-space handle that accounts for
   *  the current viewport rotation, so startResize/applyResize always anchor
   *  the correct PDF edge and resize the correct PDF dimension.
   *
   *  At rotation 0 the mapping is identity.  At 90° the canvas up direction
   *  corresponds to PDF x+ (east), canvas right to PDF y+ (north), etc.
   *  Only applied for rect/circle annotations; text uses e/w exclusively. */
  private effectiveHandle(h: ResizeHandle): ResizeHandle {
    const rot = ((this.viewportRotation % 360) + 360) % 360;
    if (rot === 0) return h;
    const maps: Record<number, Record<ResizeHandle, ResizeHandle>> = {
       90: { n:"w",  ne:"nw", e:"n",  se:"ne", s:"e",  sw:"se", w:"s",  nw:"sw" },
      180: { n:"s",  ne:"sw", e:"w",  se:"nw", s:"n",  sw:"ne", w:"e",  nw:"se" },
      270: { n:"e",  ne:"se", e:"s",  se:"sw", s:"w",  sw:"nw", w:"n",  nw:"ne" },
    };
    return maps[rot]?.[h] ?? h;
  }

  /** Compute fixed-edge anchors in PDF pts for the given handle. */
  private startResize(ann: Annotation, handle: ResizeHandle): void {
    this.resizing      = true;
    this.resizeHandle  = handle;
    this.dragTarget    = ann;
    this.dragOrigX     = ann.x;
    this.dragOrigY     = ann.y;
    this.dragOrigW     = ann.width;
    this.dragOrigH     = ann.kind !== "text" ? ann.height : 0;
    this.dragOrigStrokes = ann.kind === "ink" ? ann.strokes.map(s => [...s]) : null;

    // For rect/circle, remap the canvas-space handle to PDF-space so the
    // correct edge is anchored when the viewport is rotated.
    const eh = ann.kind !== "text" ? this.effectiveHandle(handle) : handle;

    // anchorX = the FIXED x edge (left or right) in PDF pts
    const left   = ann.x;
    const right  = ann.x + ann.width;
    const bottom = ann.y;
    const top    = ann.kind !== "text" ? ann.y + ann.height : ann.y;

    if (["e", "ne", "se"].includes(eh)) this.resizeAnchorX = left;
    else if (["w", "nw", "sw"].includes(eh)) this.resizeAnchorX = right;

    // anchorY = the FIXED y edge (top or bottom) in PDF pts
    if (["n", "ne", "nw"].includes(eh)) this.resizeAnchorY = bottom;
    else if (["s", "se", "sw"].includes(eh)) this.resizeAnchorY = top;
  }

  private applyResize(mouseX: number, mouseY: number): void {
    const ann = this.dragTarget!;
    const h   = ann.kind !== "text"
      ? this.effectiveHandle(this.resizeHandle!)
      : this.resizeHandle!;
    const [mx, my] = this.toPdf(mouseX, mouseY);
    const M   = MIN_SIZE_PT;

    if (ann.kind === "text") {
      // Along the line, which runs in PDF space at the text's own rotation
      // (counter-clockwise, y up). The fixed end is where the line started
      // (e) or ended (w) when the drag began.
      const a = ((ann.rotation ?? 0) * Math.PI) / 180;
      const [dx, dy] = [Math.cos(a), Math.sin(a)];
      // Seen turned half-way, the handle on the right is the line's start.
      const flipped = relativeRotation(ann, this.viewportRotation) === 180;
      const east = (h === "e") !== flipped;
      if (east) {
        ann.width = Math.max(M, (mx - this.dragOrigX) * dx + (my - this.dragOrigY) * dy);
      } else {
        const endX = this.dragOrigX + dx * this.dragOrigW, endY = this.dragOrigY + dy * this.dragOrigW;
        ann.width = Math.max(M, (endX - mx) * dx + (endY - my) * dy);
        ann.x = endX - dx * ann.width;
        ann.y = endY - dy * ann.width;
      }
      return;
    }

    if (ann.kind === "signature" && (h === "nw" || h === "ne" || h === "se" || h === "sw")) {
      const orig = { x: this.dragOrigX, y: this.dragOrigY, width: this.dragOrigW, height: this.dragOrigH };
      Object.assign(ann, lockedResize(orig, h, this.resizeAnchorX, this.resizeAnchorY, mx, my, M));
      return;
    }

    if (h === "e" || h === "ne" || h === "se") {
      ann.width = Math.max(M, mx - this.resizeAnchorX);
    }
    if (h === "w" || h === "nw" || h === "sw") {
      const newLeft = Math.min(this.resizeAnchorX - M, mx);
      ann.width = this.resizeAnchorX - newLeft;
      ann.x = newLeft;
    }
    if (h === "n" || h === "ne" || h === "nw") {
      ann.height = Math.max(M, my - this.resizeAnchorY);
    }
    if (h === "s" || h === "se" || h === "sw") {
      const newBottom = Math.min(this.resizeAnchorY - M, my);
      ann.y      = newBottom;
      ann.height = this.resizeAnchorY - newBottom;
    }
    // A drawing's box hugs its lines: a side thinner than the minimum (a
    // straight line, a dot) keeps its size, or the line would bend or jump.
    if (ann.kind === "ink") {
      if (this.dragOrigW < M) { ann.x = this.dragOrigX; ann.width = this.dragOrigW; }
      if (this.dragOrigH < M) { ann.y = this.dragOrigY; ann.height = this.dragOrigH; }
    }
  }

  /** A drawing being moved or resized: its strokes, from where they were, into its box now. */
  private refitInk(): void {
    const ann = this.dragTarget;
    if (ann?.kind !== "ink" || !this.dragOrigStrokes) return;
    const from = { x: this.dragOrigX, y: this.dragOrigY, width: this.dragOrigW, height: this.dragOrigH };
    ann.strokes = mapStrokes(this.dragOrigStrokes, from, ann);
  }

  // ── Redraw ───────────────────────────────────────────────────────────────────

  private renderNotes(): void {
    this.notes.render(this.committed.filter((a): a is NoteAnnotation => a.kind === "note"));
  }

  redrawCommitted(): void {
    const dpr = window.devicePixelRatio || 1;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width / dpr, this.canvas.height / dpr);
    // Highlights only: underline and strike through are drawn as they are
    // saved, over the text (not multiplied).
    const marks = this.committed.filter(a => a.kind === "markup" && a.style === "highlight");
    const mc = this.markupCanvas;
    if (mc) {
      // Memory only while the page has markup (and the page is drawn).
      const [w, h] = marks.length ? [this.canvas.width, this.canvas.height] : [0, 0];
      if (mc.width !== w || mc.height !== h) { mc.width = w; mc.height = h; }
      mc.style.width = this.canvas.style.width;
      mc.style.height = this.canvas.style.height;
      if (w && h) {
        const mctx = mc.getContext("2d");
        if (mctx) {
          mctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          mctx.clearRect(0, 0, w / dpr, h / dpr);
          for (const ann of marks) drawAnnotation(mctx, ann, this.geometry);
        }
      }
    }
    for (const ann of this.committed) {
      if (ann === this.editingAnn || (mc && marks.includes(ann))) continue;
      this.drawAnnotation(ann);
    }
    if (this.selected && this.committed.includes(this.selected)) {
      this.drawSelectionBox(this.selected);
    }
  }

  private drawSelectionBox(ann: Annotation): void {
    const SEL_PAD = 5;
    const b = this.getAnnBounds(ann);
    const box = { left: b.left - SEL_PAD, top: b.top - SEL_PAD, right: b.right + SEL_PAD, bottom: b.bottom + SEL_PAD };

    this.ctx.strokeStyle = SELECTION_COLOR;
    this.ctx.lineWidth   = 1.5;
    this.ctx.setLineDash([5, 3]);
    this.ctx.strokeRect(box.left, box.top, box.right - box.left, box.bottom - box.top);
    this.ctx.setLineDash([]);

    // Draw resize handles
    const positions = this.handlePositions(box);
    this.ctx.fillStyle   = "#fff";
    this.ctx.strokeStyle = SELECTION_COLOR;
    this.ctx.lineWidth   = 1;
    for (const h of this.handlesFor(ann)) {
      const { x, y } = positions[h];
      this.ctx.fillRect  (x - HANDLE_R, y - HANDLE_R, HANDLE_R * 2, HANDLE_R * 2);
      this.ctx.strokeRect(x - HANDLE_R, y - HANDLE_R, HANDLE_R * 2, HANDLE_R * 2);
    }
  }

  // ── Annotation drawing ───────────────────────────────────────────────────────

  /** Compute the number of rendered lines for a text annotation (accounts for word-wrap). */
  private textLineCount(ann: TextAnnotation): number {
    const { scale } = this;
    const saved = this.ctx.font;
    this.ctx.font = textFont(ann, scale);
    const count = wrapLines(this.ctx, ann.content, ann.width * scale).length;
    this.ctx.font = saved;
    return count;
  }

  /** The page's current geometry, frozen (an image signature is drawn later, once decoded). */
  private get geometry(): AnnotationGeometry {
    const { viewport, scale, pageHeightPt } = this;
    const toCanvas = (x: number, y: number): [number, number] => {
      if (viewport) { const r = viewport.convertToViewportPoint(x, y); return [r[0], r[1]]; }
      const c = pdfToCanvas(x, y, scale, pageHeightPt);
      return [c.x, c.y];
    };
    return { toCanvas, scale, rotation: this.viewportRotation, lineScale: 1 };
  }

  private drawAnnotation(ann: Annotation): void {
    if (ann.kind === "signature" && !ann.vector) {
      // Image signature: drawn once decoded.
      const geo = this.geometry;
      void loadSignatureImage(ann.imageData).then(img => drawAnnotation(this.ctx, ann, geo, img), () => {});
      return;
    }
    drawAnnotation(this.ctx, ann, this.geometry);
  }

  private drawLivePreview(curX: number, curY: number): void {
    this.redrawCommitted();
    const ctx = this.ctx;
    const x0 = Math.min(this.startX, curX);
    const y0 = Math.min(this.startY, curY);
    const w  = Math.abs(curX - this.startX);
    const h  = Math.abs(curY - this.startY);
    ctx.strokeStyle = rgbToCss(this.style.color);
    ctx.lineWidth   = this.style.strokeWidth;
    ctx.setLineDash([4, 3]);
    if (this.activeTool === "rect") {
      ctx.strokeRect(x0, y0, w, h);
    } else if (this.activeTool === "circle") {
      ctx.beginPath();
      ctx.ellipse(x0 + w / 2, y0 + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (this.activeTool === "text") {
      ctx.strokeStyle = "#aaaaaa";
      ctx.lineWidth   = 1;
      const lineH = this.style.fontSize * this.scale * 1.4;
      ctx.strokeRect(x0, y0, w, lineH);
    }
    ctx.setLineDash([]);
  }

  // ── Mouse handlers ────────────────────────────────────────────────────────────

  /** Runs on the parent viewer-container (always receives events regardless of
   *  canvas pointer-events).  In select mode, enables pointer-events on the
   *  canvas only when the cursor is actually over an annotation or resize handle,
   *  keeping text selection available for the rest of the page. */
  private onContainerMouseMove = (e: MouseEvent): void => {
    if (this.activeTool !== "select") return;
    if (this.dragging || this.resizing) return; // keep state stable mid-drag

    const rect = this.canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;

    const hitAnn = this.hitTest(cx, cy);
    const hitH   = this.selected ? this.hitHandle(cx, cy, this.selected) : null;
    const over   = hitAnn !== null || hitH !== null;

    this.canvas.style.pointerEvents = over ? "auto" : "none";
    this.canvas.style.cursor = over
      ? (hitH ? HANDLE_CURSORS[hitH] : hitAnn?.kind === "markup" ? "pointer" : "grab")
      : "default";
  };

  private onContainerMouseDown = (e: MouseEvent): void => {
    if (this.activeTool !== "select") return;
    if (this.dragging || this.resizing) return;
    if (!this.selected) return;

    const rect = this.canvas.getBoundingClientRect();
    const cx = e.clientX - rect.left;
    const cy = e.clientY - rect.top;

    const hitAnn = this.hitTest(cx, cy);
    const hitH   = this.hitHandle(cx, cy, this.selected);
    if (!hitAnn && !hitH) {
      this.selected = null;
      this.redrawCommitted();
      this.emitSelection(null);
    }
  };

  private onMouseDown = (e: MouseEvent): void => {
    // The Draw tool goes by pointer events (see onPointerDown).
    if (this.activeTool === "signature" || isInkTool(this.activeTool)) return;

    if (this.activeTool === "note") {
      // Its icon's upper-left corner where the page was clicked.
      e.preventDefault();
      this.placeNote(e.offsetX, e.offsetY);
      return;
    }

    if (this.activeTool === "select") {
      // 1. Check resize handle on selected annotation first
      if (this.selected) {
        const h = this.hitHandle(e.offsetX, e.offsetY, this.selected);
        if (h) {
          this.emitBeforeModify();
          this.startResize(this.selected, h);
          this.canvas.style.cursor = HANDLE_CURSORS[h];
          return;
        }
      }
      // 2. Check for annotation hit (drag/select)
      const hit = this.hitTest(e.offsetX, e.offsetY);
      this.selected = hit;
      if (hit && hit.kind !== "markup") {
        this.emitBeforeModify();
        const bounds = this.getAnnBounds(hit);
        this.dragging    = true;
        this.dragTarget  = hit;
        this.dragOrigX   = hit.x;
        this.dragOrigY   = hit.y;
        this.dragOrigW   = hit.width;
        this.dragOrigH   = hit.kind !== "text" ? hit.height : 0;
        this.dragOrigStrokes = hit.kind === "ink" ? hit.strokes.map(s => [...s]) : null;
        this.dragOffsetX = e.offsetX - bounds.left;
        this.dragOffsetY = e.offsetY - bounds.top;
        [this.dragStartPdfX, this.dragStartPdfY] = this.toPdf(e.offsetX, e.offsetY);
        this.canvas.style.cursor = "grabbing";
      }
      this.redrawCommitted();
      this.emitSelection(hit);
      return;
    }

    if (this.activeTool === "text") {
      e.preventDefault();
      this.isDrawing = true;
      this.startX = e.offsetX;
      this.startY = e.offsetY;
      return;
    }

    this.isDrawing = true;
    this.startX = e.offsetX;
    this.startY = e.offsetY;
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (this.activeTool === "select") {
      if (this.resizing && this.dragTarget) {
        this.applyResize(e.offsetX, e.offsetY);
        this.refitInk();
        this.redrawCommitted();
        return;
      }
      if (this.dragging && this.dragTarget) {
        const [curPdfX, curPdfY] = this.toPdf(e.offsetX, e.offsetY);
        this.dragTarget.x = this.dragOrigX + (curPdfX - this.dragStartPdfX);
        this.dragTarget.y = this.dragOrigY + (curPdfY - this.dragStartPdfY);
        this.refitInk();
        this.redrawCommitted();
        return;
      }
      // Hover: check handle cursor, then grab cursor
      if (this.selected) {
        const h = this.hitHandle(e.offsetX, e.offsetY, this.selected);
        if (h) { this.canvas.style.cursor = HANDLE_CURSORS[h]; return; }
      }
      const over = this.hitTest(e.offsetX, e.offsetY);
      if (over) {
        this.canvas.style.cursor = over.kind === "markup" ? "pointer" : "grab";
      } else {
        const override = this.onHoverCursor?.(e.offsetX, e.offsetY);
        this.canvas.style.cursor = override || "default";
      }
      return;
    }

    if (!this.isDrawing) return;
    this.drawLivePreview(e.offsetX, e.offsetY);
  };

  private onMouseUp = (e: MouseEvent): void => {
    if (this.activeTool === "select") {
      if (this.resizing && this.dragTarget) {
        // A flat line keeps its flat box (see mapStrokes).
        if (this.dragTarget.kind === "ink") Object.assign(this.dragTarget, inkBounds(this.dragTarget.strokes));
        this.emitMoved(this.dragTarget);
        this.resizing     = false;
        this.resizeHandle = null;
        this.dragTarget   = null;
        this.canvas.style.cursor = "default";
        return;
      }
      if (this.dragging && this.dragTarget) {
        const moved = this.dragTarget.x !== this.dragOrigX || this.dragTarget.y !== this.dragOrigY;
        if (moved) this.emitMoved(this.dragTarget);
        this.dragging   = false;
        this.dragTarget = null;
        this.canvas.style.cursor = "grab";
      }
      return;
    }

    if (!this.isDrawing) return;
    this.isDrawing = false;

    const x0 = Math.min(this.startX, e.offsetX);
    const y0 = Math.min(this.startY, e.offsetY);
    const w  = Math.abs(e.offsetX - this.startX);
    const h  = Math.abs(e.offsetY - this.startY);
    if (this.activeTool === "text") {
      this.redrawCommitted();
      const isDrag = w >= 8;
      if (isDrag) {
        this.openTextInput(x0, y0, w);
      } else {
        this.openTextInput(
          this.startX,
          this.startY - this.style.fontSize * this.scale,
          0
        );
      }
      return;
    }

    if (w < 4 || h < 4) { this.redrawCommitted(); return; }

    const [p1x, p1y] = this.toPdf(x0,     y0    );
    const [p2x, p2y] = this.toPdf(x0 + w, y0 + h);
    const px = Math.min(p1x, p2x), py = Math.min(p1y, p2y);
    const pw = Math.abs(p2x - p1x), ph = Math.abs(p2y - p1y);

    if (this.activeTool === "rect") {
      const ann: RectAnnotation = {
        kind: "rect", page: this.currentPage,
        x: px, y: py, width: pw, height: ph,
        color: { ...this.style.color }, strokeWidth: this.style.strokeWidth,
      };
      this.committed.push(ann);
      this.redrawCommitted();
      this.emit(ann);
    } else if (this.activeTool === "circle") {
      const ann: CircleAnnotation = {
        kind: "circle", page: this.currentPage,
        x: px, y: py, width: pw, height: ph,
        color: { ...this.style.color }, strokeWidth: this.style.strokeWidth,
      };
      this.committed.push(ann);
      this.redrawCommitted();
      this.emit(ann);
    }
  };

  private onMouseLeave = (): void => {
    if ((this.resizing || this.dragging) && this.dragTarget) {
      // Restore original geometry
      this.dragTarget.x     = this.dragOrigX;
      this.dragTarget.y     = this.dragOrigY;
      this.dragTarget.width = this.dragOrigW;
      if (this.dragTarget.kind !== "text") this.dragTarget.height = this.dragOrigH;
      if (this.dragTarget.kind === "ink" && this.dragOrigStrokes) this.dragTarget.strokes = this.dragOrigStrokes;
      this.resizing     = false;
      this.resizeHandle = null;
      this.dragging     = false;
      this.dragTarget   = null;
      this.redrawCommitted();
      return;
    }
    if (this.isDrawing) {
      this.isDrawing = false;
      this.redrawCommitted();
    }
  };

  // ── Draw tool: pen and eraser ────────────────────────────────────────────────

  /** Canvas point of a pointer event (coalesced ones included). */
  private canvasPoint(e: PointerEvent, rect: DOMRect): [number, number] {
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (!isInkTool(this.activeTool) || this.inkStroke || this.erasing) return;
    // Main button, pen tip or finger (a pen's eraser end: button 5).
    if (e.button !== 0 && e.button !== 5) return;
    e.preventDefault();
    this.canvas.setPointerCapture?.(e.pointerId);
    const rect = this.canvas.getBoundingClientRect();
    if (this.activeTool === "eraser" || e.button === 5 || (e.buttons & 32)) {
      this.erasing = { pointerId: e.pointerId, erased: false };
      this.eraseAt(...this.canvasPoint(e, rect));
      return;
    }
    this.inkStroke = { pointerId: e.pointerId, points: [], pressures: [], pen: e.pointerType === "pen" };
    if (this.addInkPoint(e, rect)) this.drawInkStroke();
  };

  private onPointerMove = (e: PointerEvent): void => {
    const id = this.inkStroke?.pointerId ?? this.erasing?.pointerId;
    if (id === undefined || e.pointerId !== id) return;
    const rect = this.canvas.getBoundingClientRect();
    // Every point the pointer reported since the last frame.
    const all = e.getCoalescedEvents?.() ?? [];
    let added = false;
    for (const ev of all.length ? all : [e]) {
      if (this.erasing) this.eraseAt(...this.canvasPoint(ev, rect));
      else added = this.addInkPoint(ev, rect) || added;
    }
    if (added) this.drawInkStroke();
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (this.erasing?.pointerId === e.pointerId) { this.erasing = null; return; }
    if (this.inkStroke?.pointerId !== e.pointerId) return;
    this.commitInkStroke();
  };

  private onPointerCancel = (e: PointerEvent): void => {
    if (this.erasing?.pointerId === e.pointerId) this.erasing = null;
    if (this.inkStroke?.pointerId === e.pointerId) {
      this.inkStroke = null;
      this.redrawCommitted();
    }
  };

  /** Adds the pointer's point to the stroke being drawn. Returns whether it was added. */
  private addInkPoint(e: PointerEvent, rect: DOMRect): boolean {
    const st = this.inkStroke;
    if (!st) return false;
    const [cx, cy] = this.canvasPoint(e, rect);
    // A pen on the page reports more than 0; 0 is no reading.
    const p = st.pen && e.pressure > 0 ? e.pressure : 0.5;
    return addPoint(st.points, st.pressures, cx, cy, p, MIN_POINT_GAP);
  }

  /** The stroke being drawn, `step` px apart along its curve: in PDF space, with its pressures (null without a pen). */
  private inkCurve(step: number): { stroke: number[]; pressures: number[] | null } {
    const st = this.inkStroke!;
    const curve = smoothInk(st.points, st.pressures, step);
    const stroke: number[] = [];
    for (let i = 0; i + 1 < curve.points.length; i += 2) stroke.push(...this.toPdf(curve.points[i], curve.points[i + 1]));
    return { stroke, pressures: st.pen ? finishPressures(curve.pressures) : null };
  }

  /** The drawing a stroke drawn now makes, with the pen's style. */
  private newInk(stroke: number[], pressures: number[] | null): InkAnnotation {
    return {
      kind: "ink", page: this.currentPage,
      ...inkBounds([stroke]),
      color: { ...this.style.color }, strokeWidth: this.style.inkWidth,
      strokes: [stroke],
      ...(pressures ? { pressures: [pressures] } : {}),
      ...(this.style.inkNib === "calligraphy" ? { nib: "calligraphy" as const } : {}),
    };
  }

  /** Draws the stroke being drawn as it will be kept (no jump when the pen lifts). */
  private drawInkStroke(): void {
    this.redrawCommitted();
    const { stroke, pressures } = this.inkCurve(INK_STEP);
    drawAnnotation(this.ctx, this.newInk(stroke, pressures), this.geometry);
  }

  /** The stroke drawn joins the current drawing, or starts one. */
  private commitInkStroke(): void {
    const st = this.inkStroke!;
    if (!st.points.length) { this.inkStroke = null; this.redrawCommitted(); return; }
    const { stroke, pressures } = this.inkCurve(INK_STEP);
    this.inkStroke = null;
    const group = CanvasOverlay.inkGroup;
    if (group && group.page === this.currentPage && this.committed.includes(group)) {
      this.emitBeforeModify();
      const joined = joinPressures(group, stroke, pressures);
      if (joined) group.pressures = joined;
      group.strokes.push(stroke);
      Object.assign(group, inkBounds(group.strokes));
      this.redrawCommitted();
      this.emitMoved(group);
      return;
    }
    const ann = this.newInk(stroke, pressures);
    this.committed.push(ann);
    CanvasOverlay.inkGroup = ann;
    this.redrawCommitted();
    this.emit(ann);
  }

  /** Erases the strokes within the eraser's reach of canvas point (cx, cy). */
  private eraseAt(cx: number, cy: number): void {
    const er = this.erasing!;
    let changed = false;
    for (const ann of [...this.committed]) {
      if (ann.kind !== "ink") continue;
      const hit = strokesNear(ann.strokes, (x, y) => this.toCanvas(x, y), cx, cy, ERASER_R + (ann.strokeWidth * this.scale) / 2);
      if (!hit.length) continue;
      // One undo step for the whole drag.
      if (!er.erased) { this.emitBeforeModify(); er.erased = true; }
      eraseStrokes(ann, hit);
      changed = true;
      if (ann.strokes.length) { this.emitMoved(ann); continue; }
      this.committed.splice(this.committed.indexOf(ann), 1);
      if (this.selected === ann) this.selected = null;
      this.emitRemoved(ann);
    }
    if (changed) this.redrawCommitted();
  }

  /**
   * Stops listening and gives the canvas memory back. The overlay is not used
   * after this (its page view was dropped by a new layout or a closed document).
   */
  destroy(): void {
    window.removeEventListener("keydown", this.onKeyDown);
    this.notes.destroy();
    this.selected = null;
    this.committed = [];
    this.canvas.width = 0;
    this.canvas.height = 0;
    if (this.markupCanvas) this.markupCanvas.width = this.markupCanvas.height = 0;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    // Only the document on screen reacts (other tabs keep their overlays).
    if (!this.container.isConnected || this.container.offsetParent === null) return;
    // Side by side: only the pane in use answers (Delete, arrows…).
    const pane = this.container.closest(".viewer-scroll");
    if (pane?.parentElement?.classList.contains("split") && !pane.classList.contains("pane-focused")) return;
    // Don't intercept keys while the user is typing in a form field
    const tag = (document.activeElement as HTMLElement)?.tagName ?? "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" ||
        (document.activeElement as HTMLElement)?.isContentEditable) return;
    if ((e.key === "Delete" || e.key === "Backspace") &&
        this.selected && this.activeTool === "select") {
      this.emitBeforeModify();
      const idx = this.committed.indexOf(this.selected);
      if (idx !== -1) this.committed.splice(idx, 1);
      const removed = this.selected;
      this.selected = null;
      this.redrawCommitted();
      this.emitRemoved(removed);
      this.emitSelection(null);
    }
  };

  // ── Text placement ───────────────────────────────────────────────────────────

  /**
   * @param left    canvas-px left edge of the text box
   * @param top     canvas-px top edge of the text box
   * @param widthPx drawn width in canvas-px; 0 = auto (default size)
   */
  private openTextInput(left: number, top: number, widthPx: number): void {
    const container = this.container;
    const fontSize  = this.style.fontSize * this.scale;
    const hasWidth  = widthPx > 0;

    const input = document.createElement("div");
    input.contentEditable = "true";
    input.style.cssText = `
      position: absolute;
      left: ${left}px; top: ${top}px;
      ${hasWidth ? `width: ${widthPx}px;` : "min-width: 120px;"}
      font-size: ${fontSize}px; line-height: 1.2; font-family: Segoe UI, Helvetica, Arial, sans-serif;
      font-weight: ${this.style.bold ? "bold" : "300"};
      font-style: ${this.style.italic ? "italic" : "normal"};
      text-decoration: ${this.style.underline ? "underline" : "none"};
      text-align: ${this.style.alignment};
      color: ${rgbToCss(this.style.color)};
      outline: 1.5px dashed ${SELECTION_COLOR}; outline-offset: 3px; background: rgba(179,19,61,0.04);
      padding: 2px 4px; white-space: pre-wrap; z-index: 20;
    `;

    const cleanup = (): void => {
      const scrollEl = this.container.closest<HTMLElement>(".viewer-scroll, #viewer-scroll");
      const savedScroll = scrollEl?.scrollTop ?? 0;
      const lock = () => { scrollEl!.scrollTop = savedScroll; };
      if (scrollEl) scrollEl.addEventListener("scroll", lock);
      input.remove();
      document.removeEventListener("mousedown", outsideClick, true);
      if (scrollEl) {
        scrollEl.scrollTop = savedScroll;
        setTimeout(() => { scrollEl.removeEventListener("scroll", lock); scrollEl.scrollTop = savedScroll; }, 300);
      }
    };

    const commit = (): void => {
      if (!input.isConnected) return;
      const content = (input.innerText ?? input.textContent ?? "").trim();
      cleanup();
      if (content) {
        // baseline = top of box + top padding (2px) + font size
        const baselineCanvasY = top + 2 + fontSize;
        const [pdfX, pdfY] = this.toPdf(left, baselineCanvasY);
        const annWidth = hasWidth
          ? widthPx / this.scale
          : content.length * this.style.fontSize * 0.55 + 10;
        const ann: TextAnnotation = {
          kind: "text", page: this.currentPage,
          x: pdfX, y: pdfY,
          width: annWidth,
          content,
          color: { ...this.style.color },
          fontSize: this.style.fontSize,
          bold: this.style.bold, italic: this.style.italic, underline: this.style.underline,
          alignment: this.style.alignment,
          // Upright as the page shows now (see SignatureAnnotation.rotation).
          ...(normRotation(this.viewportRotation) ? { rotation: normRotation(this.viewportRotation) } : {}),
        };
        this.committed.push(ann);
        this.redrawCommitted();
        this.emit(ann);
      }
    };

    const outsideClick = (ev: MouseEvent): void => {
      if (!input.contains(ev.target as Node)) commit();
    };

    input.addEventListener("keydown", (ev: KeyboardEvent) => {
      if (ev.key === "Escape") { cleanup(); }
    });

    container.appendChild(input);
    input.focus();
    setTimeout(() => document.addEventListener("mousedown", outsideClick, true), 0);
  }

  // ── Double-click edit ─────────────────────────────────────────────────────────

  private onDblClick = (e: MouseEvent): void => {
    if (this.activeTool !== "select") return;
    const hit = this.hitTest(e.offsetX, e.offsetY);
    if (!hit) return;
    e.preventDefault();
    if (hit.kind === "text") this.handleTextEdit(hit);

  };

  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault(); // suppress browser context menu
  };

  reorderTextAnnotation(ann: Annotation, dir: "front" | "back"): void {
    this.reorderAnnotation(ann, dir);
  }

  private reorderAnnotation(ann: Annotation, dir: "front" | "back"): void {
    const idx = this.committed.indexOf(ann);
    if (idx === -1) return;
    this.committed.splice(idx, 1);
    if (dir === "front") this.committed.push(ann);
    else this.committed.unshift(ann);
    this.redrawCommitted();
    this.emitReordered(ann, dir);
  }

  private handleTextEdit(ann: TextAnnotation): void {
    const container = this.container;
    const { scale } = this;
    const [canvasX, canvasY] = this.toCanvas(ann.x, ann.y); // baseline
    // boxTop = baseline - 2px padding - fontSize (mirrors openTextInput commit logic)
    const boxTop = canvasY - 2 - ann.fontSize * scale;
    const boxW   = ann.width * scale;

    // Hide the canvas rendering while the edit div is visible
    this.editingAnn = ann;
    this.selected = null;
    this.redrawCommitted();

    const input = document.createElement("div");
    input.contentEditable = "true";
    input.textContent = ann.content;
    input.style.cssText = `
      position: absolute;
      left: ${canvasX}px; top: ${boxTop}px;
      width: ${boxW}px;
      font-size: ${ann.fontSize * scale}px; line-height: 1.2; font-family: Segoe UI, Helvetica, Arial, sans-serif;
      font-weight: ${ann.bold ? "bold" : "300"};
      font-style: ${ann.italic ? "italic" : "normal"};
      text-decoration: ${ann.underline ? "underline" : "none"};
      text-align: ${ann.alignment};
      color: ${rgbToCss(ann.color)};
      outline: 1.5px dashed ${SELECTION_COLOR}; outline-offset: 3px; background: transparent;
      padding: 2px 4px; white-space: pre-wrap; z-index: 10;
    `;
    const finish = (): void => {
      this.editingAnn = null;
      const scrollEl = this.container.closest<HTMLElement>(".viewer-scroll, #viewer-scroll");
      const savedScroll = scrollEl?.scrollTop ?? 0;
      const lock = () => { scrollEl!.scrollTop = savedScroll; };
      if (scrollEl) scrollEl.addEventListener("scroll", lock);
      input.remove();
      document.removeEventListener("mousedown", outsideClick, true);
      if (scrollEl) {
        scrollEl.scrollTop = savedScroll;
        setTimeout(() => { scrollEl.removeEventListener("scroll", lock); scrollEl.scrollTop = savedScroll; }, 300);
      }
    };
    const commit = (): void => {
      if (!input.isConnected) return;
      const content = (input.innerText ?? input.textContent ?? "").trim();
      finish();
      if (content && content !== ann.content) {
        this.emitBeforeModify();
        ann.content = content;
        this.emitMoved(ann);
      }
      this.redrawCommitted();
    };
    const outsideClick = (ev: MouseEvent): void => {
      if (!input.contains(ev.target as Node)) commit();
    };
    input.addEventListener("keydown", (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        finish();
        this.redrawCommitted();
      }
    });
    container.appendChild(input);
    input.focus();
    const range = document.createRange();
    range.selectNodeContents(input);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    setTimeout(() => document.addEventListener("mousedown", outsideClick, true), 0);
  }

  private handleTextStyleEdit(ann: TextAnnotation): void {
    this.selected = ann;
    this.redrawCommitted();
    this.emitTextSelected(ann);
  }

  /**
   * Pins a new note on the page, its icon's upper-left corner at (left,
   * top) on the canvas, open with the focus in its text box.
   */
  placeNote(left: number, top: number): NoteAnnotation {
    const ann = noteAtScreen(this.currentPage, left, top, this.scale, (x, y) => this.toPdf(x, y));
    this.committed.push(ann);
    this.renderNotes();
    this.emit(ann);
    // Not dropped (a read-only document): its comment takes the focus.
    if (this.committed.includes(ann)) this.notes.open(ann);
    return ann;
  }

  /** Place a signature image centred on the given canvas coordinates. */
  placeSignature(canvasX: number, canvasY: number, imageData: string, widthPt: number, heightPt: number, vector?: SignatureVector): SignatureAnnotation {
    const ann = this.signatureBoxAt(canvasX, canvasY, imageData, widthPt, heightPt, vector);
    this.committed.push(ann);
    this.redrawCommitted();
    return ann;
  }

  /**
   * The box a signature placed at (canvasX, canvasY) fills, without placing
   * it (a certificate signature is written into the signed copy only).
   */
  signatureBoxAt(canvasX: number, canvasY: number, imageData: string, widthPt: number, heightPt: number, vector?: SignatureVector): SignatureAnnotation {
    const [pdfX, pdfY] = this.toPdf(canvasX, canvasY);
    // Upright as the page shows now: on a page turned a quarter (a scan
    // shown upright by its /Rotate), its box in PDF space is turned too.
    const rotation = normRotation(this.viewportRotation);
    const [boxW, boxH] = rotation % 180 === 0 ? [widthPt, heightPt] : [heightPt, widthPt];
    const ann: SignatureAnnotation = {
      kind: "signature", page: this.currentPage,
      x: pdfX - boxW / 2, y: pdfY - boxH / 2,
      width: boxW, height: boxH, imageData,
      ...(rotation ? { rotation } : {}),
      ...(vector ? { vector } : {}),
    };
    return ann;
  }
}
