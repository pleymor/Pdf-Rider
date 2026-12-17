// Freehand drawing (the Draw tool): the geometry of strokes, shared by the
// overlay that records them (CanvasOverlay) and the code that draws them
// (annotation-draw.ts). Saved as standard PDF /Ink annotations by the Rust
// writer (src-tauri/src/pdf/ink.rs), which draws them as this code does.
import type { InkAnnotation, InkTool, ToolKind } from "./models";

/**
 * Width factor at no pressure; full pressure adds PRESSURE_SPAN (same values
 * in src-tauri/src/pdf/ink.rs). Medium pressure (0.5) keeps the chosen width.
 */
export const PRESSURE_MIN = 0.4;
export const PRESSURE_SPAN = 1.2;

export function isInkTool(tool: ToolKind): tool is InkTool {
  return tool === "ink" || tool === "eraser";
}

/** Line width at pressure `p` (0–1) for a pen of width `base`. */
export function pressureWidth(base: number, p: number): number {
  return base * (PRESSURE_MIN + PRESSURE_SPAN * Math.min(1, Math.max(0, p)));
}

/**
 * Adds the point (x, y), at pressure `p`, to a stroke being drawn, unless it
 * is within `minDist` of the last one (the pointer reports more points than
 * a line needs). Returns whether it was added.
 */
export function addPoint(stroke: number[], pressures: number[], x: number, y: number, p: number, minDist: number): boolean {
  const n = stroke.length;
  if (n >= 2 && Math.hypot(x - stroke[n - 2], y - stroke[n - 1]) < minDist) return false;
  stroke.push(x, y);
  pressures.push(p);
  return true;
}

/** A finished stroke's pressures, or null when they all are the medium pressure a device without any reports. */
export function finishPressures(pressures: number[]): number[] | null {
  return pressures.some(p => p !== 0.5) ? pressures : null;
}

/** The box around every point of every stroke. */
export function inkBounds(strokes: readonly number[][]): { x: number; y: number; width: number; height: number } {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of strokes) {
    for (let i = 0; i + 1 < s.length; i += 2) {
      x0 = Math.min(x0, s[i]); x1 = Math.max(x1, s[i]);
      y0 = Math.min(y0, s[i + 1]); y1 = Math.max(y1, s[i + 1]);
    }
  }
  if (x0 > x1) return { x: 0, y: 0, width: 0, height: 0 };
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** Distance from (px, py) to the segment a–b. */
function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Indices of the strokes that pass within `radius` canvas pixels of the
 * canvas point (cx, cy): along their lines, not in their box.
 */
export function strokesNear(
  strokes: readonly number[][],
  toCanvas: (x: number, y: number) => [number, number],
  cx: number, cy: number, radius: number,
): number[] {
  const hit: number[] = [];
  strokes.forEach((s, i) => {
    if (s.length < 2) return;
    let [ax, ay] = toCanvas(s[0], s[1]);
    if (s.length === 2 && Math.hypot(cx - ax, cy - ay) <= radius) { hit.push(i); return; }
    for (let k = 2; k + 1 < s.length; k += 2) {
      const [bx, by] = toCanvas(s[k], s[k + 1]);
      if (segDist(cx, cy, ax, ay, bx, by) <= radius) { hit.push(i); return; }
      [ax, ay] = [bx, by];
    }
  });
  return hit;
}

/** Takes the strokes `indices` off the drawing (box and pressures follow). Returns whether any was. */
export function eraseStrokes(ann: InkAnnotation, indices: readonly number[]): boolean {
  if (!indices.length) return false;
  const drop = new Set(indices);
  ann.strokes = ann.strokes.filter((_, i) => !drop.has(i));
  if (ann.pressures) ann.pressures = ann.pressures.filter((_, i) => !drop.has(i));
  Object.assign(ann, inkBounds(ann.strokes));
  return true;
}

interface Box { x: number; y: number; width: number; height: number }

/**
 * The strokes, drawn in box `from`, stretched to box `to` (moving and
 * resizing a drawing). Along a side where `from` is flat (a straight line),
 * they only move.
 */
export function mapStrokes(strokes: readonly number[][], from: Box, to: Box): number[][] {
  const sx = from.width > 1e-6 ? to.width / from.width : 1;
  const sy = from.height > 1e-6 ? to.height / from.height : 1;
  return strokes.map(s => s.map((v, i) => i % 2 === 0 ? to.x + (v - from.x) * sx : to.y + (v - from.y) * sy));
}

/** A drawing's pressures once `stroke` joins it with `pressures` (null: none from the device). */
export function joinPressures(ann: InkAnnotation, stroke: number[], pressures: number[] | null): number[][] | undefined {
  const flat = (s: number[]) => new Array(s.length / 2).fill(0.5);
  if (!pressures && !ann.pressures) return undefined;
  const before = ann.pressures ?? ann.strokes.map(flat);
  return [...before, pressures ?? flat(stroke)];
}
