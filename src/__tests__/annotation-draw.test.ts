import { describe, it, expect } from "vitest";
import { drawAnnotation, relativeRotation, type AnnotationGeometry } from "../annotation-draw";
import type { SignatureAnnotation, TextAnnotation, TextEditAnnotation } from "../models";

/** Records the transform calls and the image placement. */
function recorder() {
  const calls: string[] = [];
  const ctx = {
    save: () => calls.push("save"),
    restore: () => calls.push("restore"),
    translate: (x: number, y: number) => calls.push(`translate ${x} ${y}`),
    rotate: (a: number) => calls.push(`rotate ${Math.round((a * 180) / Math.PI)}`),
    drawImage: (_i: unknown, x: number, y: number, w: number, h: number) => calls.push(`image ${x} ${y} ${w} ${h}`),
    measureText: () => ({ width: 10 }),
    fillText: () => {},
    set fillStyle(_v: string) {}, set font(_v: string) {}, set textAlign(_v: string) {},
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

/** A page of 842 × 596 pt shown with /Rotate 270 at scale 1 (as pdf.js maps it). */
const turned270: AnnotationGeometry = {
  toCanvas: (x, y) => [596 - y, 842 - x],
  scale: 1, rotation: 270, lineScale: 1,
};

describe("annotations on a rotated page", () => {
  const sig: SignatureAnnotation = {
    kind: "signature", page: 1, x: 100, y: 200, width: 50, height: 150, rotation: 270, imageData: "x",
  };

  it("draws a signature placed upright on it upright, centred in its box", () => {
    const { ctx, calls } = recorder();
    drawAnnotation(ctx, sig, turned270, {} as CanvasImageSource);
    // Box centre (125, 275) → canvas (321, 717); no turn; its own size 150 × 50.
    expect(calls).toEqual(["save", "translate 321 717", "image -75 -25 150 50", "restore"]);
  });

  it("turns it with the page when the view turns afterwards", () => {
    const { ctx, calls } = recorder();
    drawAnnotation(ctx, sig, { ...turned270, rotation: 0 }, {} as CanvasImageSource);
    expect(calls).toContain("rotate 90");
  });

  it("keeps older annotations (no rotation) glued to the page as before", () => {
    const old: SignatureAnnotation = { ...sig, rotation: undefined, width: 150, height: 50 };
    expect(relativeRotation(old, 270)).toBe(270);
    const text: TextAnnotation = {
      kind: "text", page: 1, x: 0, y: 0, width: 100, content: "a", color: { r: 0, g: 0, b: 0 },
      fontSize: 12, bold: false, italic: false, underline: false, alignment: "left",
    };
    expect(relativeRotation(text, 90)).toBe(90);
    expect(relativeRotation({ ...text, rotation: 90 }, 90)).toBe(0);
    expect(relativeRotation({ ...text, rotation: 270 }, 0)).toBe(90);
  });
});

describe("a pending text edit (#66)", () => {
  const edit: TextEditAnnotation = {
    kind: "textEdit", page: 1, run: 3, original: "Total: 120.00 EUR", content: "Total: 135.50 EUR",
    x: 72, y: 676.4, width: 98.7, height: 15.6, baseline: 680, size: 12,
    color: { r: 0, g: 0, b: 128 }, background: { r: 250, g: 250, b: 250 },
    family: "serif", bold: true, italic: false, fallback: false, invisible: false,
  };
  /** Records fills: the cover rectangle (with its colour) and the text. */
  function painter() {
    const calls: string[] = [];
    let fill = "";
    let font = "";
    const ctx = {
      save: () => {}, restore: () => {},
      translate: (x: number, y: number) => calls.push(`translate ${x} ${y}`),
      rotate: (a: number) => calls.push(`rotate ${Math.round((a * 180) / Math.PI)}`),
      measureText: (s: string) => ({ width: s.length * 7 }),
      fillRect: (x: number, y: number, w: number, h: number) => calls.push(`rect ${fill} ${x} ${y.toFixed(1)} ${w} ${h.toFixed(1)}`),
      fillText: (s: string, x: number, y: number) => calls.push(`text ${fill} ${font} "${s}" ${x} ${y}`),
      set fillStyle(v: string) { fill = v; }, set font(v: string) { font = v; }, set textAlign(_v: string) {},
      set textBaseline(_v: string) {},
    };
    return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
  }
  const upright: AnnotationGeometry = { toCanvas: (x, y) => [x, 842 - y], scale: 1, rotation: 0, lineScale: 1 };

  it("covers the old line with the page colour, then draws the new text on its baseline", () => {
    const { ctx, calls } = painter();
    drawAnnotation(ctx, edit, upright);
    expect(calls[0]).toBe("translate 72 162");
    // Wider than the old line when the new text is longer (17 chars × 7 px > 98.7).
    expect(calls[1]).toMatch(/^rect rgb\(250,250,250\) -1 -11\.4 121 15\.0$/);
    expect(calls[2]).toBe('text rgb(0,0,128) normal bold 12px "Times New Roman", Times, serif "Total: 135.50 EUR" 0 0');
  });

  it("turns with the page shown rotated", () => {
    const { ctx, calls } = painter();
    drawAnnotation(ctx, edit, { ...upright, rotation: 90 });
    expect(calls).toContain("rotate 90");
  });

  it("draws nothing for invisible (OCR) text: only the searchable text changes", () => {
    const { ctx, calls } = painter();
    drawAnnotation(ctx, { ...edit, invisible: true }, upright);
    expect(calls).toEqual([]);
  });
});
