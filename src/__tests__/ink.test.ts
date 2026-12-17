import { describe, it, expect } from "vitest";
import {
  isInkTool, pressureWidth, inkBounds, addPoint, finishPressures, strokesNear, eraseStrokes, mapStrokes,
  PRESSURE_MIN, PRESSURE_SPAN,
} from "../ink";
import { drawAnnotation, type AnnotationGeometry } from "../annotation-draw";
import { defaultToolState, type InkAnnotation } from "../models";

const ink = (strokes: number[][], pressures?: number[][]): InkAnnotation => ({
  kind: "ink", page: 1, ...inkBounds(strokes),
  color: { r: 0x1e, g: 0x3a, b: 0x8a }, strokeWidth: 2, strokes,
  ...(pressures ? { pressures } : {}),
});

describe("the Draw tool", () => {
  it("is a pen and an eraser, with its own line width", () => {
    expect(isInkTool("ink")).toBe(true);
    expect(isInkTool("eraser")).toBe(true);
    expect(["select", "rect", "circle", "text", "signature", "highlight"].some(t => isInkTool(t as never))).toBe(false);
    expect(defaultToolState().inkWidth).toBe(2);
  });
});

describe("pen pressure", () => {
  it("keeps the chosen width at medium pressure and ranges around it", () => {
    expect(pressureWidth(2, 0.5)).toBeCloseTo(2);
    expect(pressureWidth(2, 0)).toBeCloseTo(2 * PRESSURE_MIN);
    expect(pressureWidth(2, 1)).toBeCloseTo(2 * (PRESSURE_MIN + PRESSURE_SPAN));
    expect(pressureWidth(2, 7)).toBeCloseTo(pressureWidth(2, 1));
    expect(pressureWidth(2, -1)).toBeCloseTo(pressureWidth(2, 0));
  });

  it("is dropped when every reading is the medium pressure of a device without any", () => {
    expect(finishPressures([0.5, 0.5, 0.5])).toBeNull();
    // A pen held at one pressure other than medium keeps it: it was drawn that wide.
    expect(finishPressures([1, 1])).toEqual([1, 1]);
    expect(finishPressures([0.2, 0.6, 0.9])).toEqual([0.2, 0.6, 0.9]);
  });
});

describe("recording a stroke", () => {
  it("skips points too close to the last one (but keeps the first)", () => {
    const s: number[] = [];
    const p: number[] = [];
    expect(addPoint(s, p, 10, 10, 0.5, 1)).toBe(true);
    expect(addPoint(s, p, 10.4, 10.3, 0.6, 1)).toBe(false);
    expect(addPoint(s, p, 12, 10, 0.7, 1)).toBe(true);
    expect(s).toEqual([10, 10, 12, 10]);
    expect(p).toEqual([0.5, 0.7]);
  });

  it("bounds every point of every stroke", () => {
    expect(inkBounds([[10, 20, 30, 5], [0, 40]])).toEqual({ x: 0, y: 5, width: 30, height: 35 });
    expect(inkBounds([])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });
});

describe("finding and erasing strokes", () => {
  // PDF → canvas: y flipped on an 842 pt page, scale 1.
  const toCanvas = (x: number, y: number): [number, number] => [x, 842 - y];

  it("finds the strokes passing near a point, along their segments", () => {
    const strokes = [[100, 700, 200, 700], [100, 600, 100, 500], [300, 300]];
    expect(strokesNear(strokes, toCanvas, 150, 842 - 703, 4)).toEqual([0]);
    expect(strokesNear(strokes, toCanvas, 98, 842 - 550, 4)).toEqual([1]);
    expect(strokesNear(strokes, toCanvas, 302, 842 - 300, 4)).toEqual([2]); // a dot
    expect(strokesNear(strokes, toCanvas, 150, 842 - 650, 4)).toEqual([]);
  });

  it("erases whole strokes and keeps the box and the pressures in step", () => {
    const a = ink([[100, 700, 200, 700], [100, 600, 100, 500]], [[0.2, 0.4], [0.6, 0.8]]);
    expect(eraseStrokes(a, [0])).toBe(true);
    expect(a.strokes).toEqual([[100, 600, 100, 500]]);
    expect(a.pressures).toEqual([[0.6, 0.8]]);
    expect([a.x, a.y, a.width, a.height]).toEqual([100, 500, 0, 100]);
    expect(eraseStrokes(a, [])).toBe(false);
    expect(eraseStrokes(a, [0])).toBe(true);
    expect(a.strokes).toEqual([]);
  });
});

describe("moving and resizing a drawing", () => {
  it("maps its points from the old box to the new one", () => {
    const from = { x: 100, y: 500, width: 100, height: 200 };
    expect(mapStrokes([[100, 500, 200, 700]], from, { x: 110, y: 490, width: 100, height: 200 })).toEqual([[110, 490, 210, 690]]);
    expect(mapStrokes([[100, 500, 200, 700]], from, { x: 100, y: 500, width: 50, height: 400 })).toEqual([[100, 500, 150, 900]]);
  });

  it("only moves a flat line along its flat side", () => {
    const from = { x: 100, y: 500, width: 100, height: 0 };
    expect(mapStrokes([[100, 500, 200, 500]], from, { x: 100, y: 520, width: 200, height: 10 })).toEqual([[100, 520, 300, 520]]);
  });
});

/** Records what is drawn. */
function recorder() {
  const calls: string[] = [];
  const ctx = {
    save: () => calls.push("save"),
    restore: () => calls.push("restore"),
    beginPath: () => calls.push("begin"),
    moveTo: (x: number, y: number) => calls.push(`move ${x} ${y}`),
    lineTo: (x: number, y: number) => calls.push(`line ${x} ${y}`),
    stroke: () => calls.push("stroke"),
    set strokeStyle(v: string) { calls.push(`strokeStyle ${v}`); },
    set lineWidth(v: number) { calls.push(`lineWidth ${+v.toFixed(4)}`); },
    set lineCap(v: string) { calls.push(`cap ${v}`); },
    set lineJoin(v: string) { calls.push(`join ${v}`); },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe("drawing ink", () => {
  const geo: AnnotationGeometry = { toCanvas: (x, y) => [x * 2, (842 - y) * 2], scale: 2, rotation: 0, lineScale: 1 };

  it("strokes each line round, its width in points scaled with the page", () => {
    const { ctx, calls } = recorder();
    drawAnnotation(ctx, ink([[100, 700, 150, 700, 150, 650]]), geo);
    expect(calls).toEqual([
      "save", "strokeStyle rgb(30,58,138)", "cap round", "join round",
      "lineWidth 4", "begin", "move 200 284", "line 300 284", "line 300 384", "stroke",
      "restore",
    ]);
  });

  it("draws a single tap as a dot", () => {
    const { ctx, calls } = recorder();
    drawAnnotation(ctx, ink([[100, 700]]), geo);
    expect(calls).toContain("move 200 284");
    expect(calls).toContain("line 200 284");
  });

  it("follows the pen's pressure, segment by segment", () => {
    const { ctx, calls } = recorder();
    drawAnnotation(ctx, ink([[100, 700, 150, 700, 200, 700]], [[0, 0.5, 1]]), geo);
    const widths = calls.filter(c => c.startsWith("lineWidth")).map(c => +c.split(" ")[1]);
    expect(widths).toEqual([+(pressureWidth(2, 0.25) * 2).toFixed(4), +(pressureWidth(2, 0.75) * 2).toFixed(4)]);
    expect(calls.filter(c => c === "stroke")).toHaveLength(2);
  });
});
