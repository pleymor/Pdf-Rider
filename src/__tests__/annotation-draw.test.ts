import { describe, it, expect } from "vitest";
import { drawAnnotation, relativeRotation, type AnnotationGeometry } from "../annotation-draw";
import type { SignatureAnnotation, TextAnnotation } from "../models";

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
