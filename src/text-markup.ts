// Text markup (highlight, underline, strike through): from a text selection
// on the page to the quads of a MarkupAnnotation, and the geometry its
// drawing shares with the Rust writer (src-tauri/src/pdf/markup.rs).

import type { MarkupAnnotation, MarkupStyle, Quad, RgbColor, ToolKind } from "./models";

/** A box in pixels, y down. */
export interface Box { left: number; top: number; right: number; bottom: number }

/** Where the underline runs, as a share of the quad's height from its top edge (as in markup.rs). */
export const UNDERLINE_AT = 0.95;
/** Where the strike-through line runs, likewise. */
export const STRIKE_AT = 0.6;
/** Width of both lines, as a share of the quad's height. */
export const LINE_SHARE = 0.06;
/** Thinnest line, in points. */
export const MIN_LINE = 0.5;

const MARKUP_TOOLS: readonly ToolKind[] = ["highlight", "underline", "strikeout"];

export function isMarkupTool(tool: ToolKind | string): tool is MarkupStyle {
  return (MARKUP_TOOLS as readonly string[]).includes(tool);
}

/**
 * One box per marked piece of a line, from the client rects of a selection
 * (Range.getClientRects): the boxes of the words of a line are joined, empty
 * boxes and boxes of whole elements (a text layer or page selected whole,
 * much taller than a line) are dropped, and lines or columns apart stay apart.
 */
export function lineBoxes(rects: readonly Box[]): Box[] {
  const boxes = rects.filter(r => r.right - r.left > 0.5 && r.bottom - r.top > 0.5);
  if (!boxes.length) return [];
  const heights = boxes.map(r => r.bottom - r.top).sort((a, b) => a - b);
  const median = heights[Math.floor(heights.length / 2)];
  const lines: Box[] = [];
  const sorted = boxes
    .filter(r => r.bottom - r.top <= median * 2.5)
    .sort((a, b) => (a.top + a.bottom) - (b.top + b.bottom) || a.left - b.left);
  for (const r of sorted) {
    const h = r.bottom - r.top;
    const line = lines.find(l => {
      const lh = l.bottom - l.top;
      const overlap = Math.min(l.bottom, r.bottom) - Math.max(l.top, r.top);
      const gap = Math.max(l.left, r.left) - Math.min(l.right, r.right);
      return overlap >= 0.5 * Math.min(lh, h) && gap <= Math.max(lh, h) * 1.5;
    });
    if (line) {
      line.left = Math.min(line.left, r.left);
      line.right = Math.max(line.right, r.right);
      line.top = Math.min(line.top, r.top);
      line.bottom = Math.max(line.bottom, r.bottom);
    } else {
      lines.push({ ...r });
    }
  }
  return lines;
}

/** The boxes whose centre is on `page` (client pixels), in the page's own pixels. */
export function boxesOnPage(rects: readonly Box[], page: Box): Box[] {
  return rects
    .filter(r => {
      const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
      return cx >= page.left && cx <= page.right && cy >= page.top && cy <= page.bottom;
    })
    .map(r => ({ left: r.left - page.left, top: r.top - page.top, right: r.right - page.left, bottom: r.bottom - page.top }));
}

/** The quad of a box on the canvas, in PDF space (`toPdf`: canvas pixels → PDF points). */
export function quadFromBox(b: Box, toPdf: (x: number, y: number) => [number, number]): Quad {
  const [ulx, uly] = toPdf(b.left, b.top);
  const [urx, ury] = toPdf(b.right, b.top);
  const [llx, lly] = toPdf(b.left, b.bottom);
  const [lrx, lry] = toPdf(b.right, b.bottom);
  return [ulx, uly, urx, ury, llx, lly, lrx, lry];
}

/** The box around all the quads, in PDF space. */
export function markupBounds(quads: readonly Quad[]): { x: number; y: number; width: number; height: number } {
  const xs = quads.flatMap(q => [q[0], q[2], q[4], q[6]]);
  const ys = quads.flatMap(q => [q[1], q[3], q[5], q[7]]);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** The line across a quad at `t` (share of its height from the top edge), and its width, in PDF space. */
export function markupLine(q: Quad, t: number): { from: [number, number]; to: [number, number]; width: number } {
  const [ulx, uly, urx, ury, llx, lly, lrx, lry] = q;
  const h = Math.hypot(llx - ulx, lly - uly);
  return {
    from: [ulx + t * (llx - ulx), uly + t * (lly - uly)],
    to: [urx + t * (lrx - urx), ury + t * (lry - ury)],
    width: Math.max(MIN_LINE, h * LINE_SHARE),
  };
}

/** Whether the canvas point (x, y) is on one of the quads (with a few pixels to spare). */
export function quadsHit(quads: readonly Quad[], toCanvas: (x: number, y: number) => [number, number], x: number, y: number, pad = 2): boolean {
  return quads.some(q => {
    const pts = [toCanvas(q[0], q[1]), toCanvas(q[2], q[3]), toCanvas(q[4], q[5]), toCanvas(q[6], q[7])];
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    return x >= Math.min(...xs) - pad && x <= Math.max(...xs) + pad && y >= Math.min(...ys) - pad && y <= Math.max(...ys) + pad;
  });
}

/**
 * The client rects of the text a range selects in the pages' text layers:
 * only the text, not the boxes of the elements it spans (a page's canvases
 * and layers when a selection runs from one page to the next).
 */
export function textRects(range: Range): Box[] {
  const root = range.commonAncestorContainer;
  const nodes: Text[] = [];
  if (root.nodeType === Node.TEXT_NODE) nodes.push(root as Text);
  else {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (range.intersectsNode(n)) nodes.push(n as Text);
  }
  const out: Box[] = [];
  for (const n of nodes) {
    if (!n.parentElement?.closest(".page-text-layer")) continue;
    const r = document.createRange();
    r.selectNodeContents(n);
    if (n === range.startContainer) r.setStart(n, range.startOffset);
    if (n === range.endContainer) r.setEnd(n, range.endOffset);
    for (const c of r.getClientRects()) out.push({ left: c.left, top: c.top, right: c.right, bottom: c.bottom });
  }
  return out;
}

/**
 * Marks the text selected inside `root` (a document's viewer) on the pages
 * it covers, one annotation per page, then clears the selection. Returns the
 * annotations made (none when nothing is selected there).
 */
export function markSelection(
  sel: Selection | null,
  root: HTMLElement,
  pages: readonly { overlay: { markText(rects: readonly Box[], style: MarkupStyle, color: RgbColor): MarkupAnnotation | null } }[],
  style: MarkupStyle,
  color: RgbColor,
): MarkupAnnotation[] {
  if (!sel || sel.isCollapsed || !sel.rangeCount) return [];
  const made: MarkupAnnotation[] = [];
  for (let i = 0; i < sel.rangeCount; i++) {
    const range = sel.getRangeAt(i);
    if (!root.contains(range.commonAncestorContainer)) continue;
    const rects = textRects(range);
    for (const p of pages) {
      const ann = p.overlay.markText(rects, style, color);
      if (ann) made.push(ann);
    }
  }
  if (made.length) sel.removeAllRanges();
  return made;
}
