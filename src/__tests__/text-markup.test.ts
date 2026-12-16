import { describe, it, expect } from "vitest";
import {
  lineBoxes, quadFromBox, markupBounds, markupLine, isMarkupTool, boxesOnPage, quadsHit,
  UNDERLINE_AT, STRIKE_AT, LINE_SHARE, type Box,
} from "../text-markup";
import { drawAnnotation, type AnnotationGeometry } from "../annotation-draw";
import { defaultToolState, type MarkupAnnotation } from "../models";

const box = (left: number, top: number, right: number, bottom: number): Box => ({ left, top, right, bottom });

describe("the boxes of a text selection", () => {
  it("joins the pieces of each line into one box per line", () => {
    // Line 1: three words (one span each) and the gap boxes between them; line 2: two words.
    const rects = [
      box(100, 100, 140, 114), box(140, 100, 144, 114), box(144, 100, 200, 114), box(204, 100, 260, 114),
      box(100, 120, 150, 134), box(152, 120, 180, 134),
    ];
    expect(lineBoxes(rects)).toEqual([box(100, 100, 260, 114), box(100, 120, 180, 134)]);
  });

  it("drops empty boxes and the boxes of whole elements (a page, a layer)", () => {
    const rects = [
      box(0, 0, 600, 800),            // the text layer, selected whole
      box(120, 100, 120, 114),        // a collapsed end
      box(100, 100, 200, 114), box(100, 100, 200, 114), // a span's box and its text's
      box(100, 120, 300, 134), box(100, 140, 300, 154),
    ];
    expect(lineBoxes(rects)).toEqual([box(100, 100, 200, 114), box(100, 120, 300, 134), box(100, 140, 300, 154)]);
  });

  it("keeps two columns apart on the same line", () => {
    expect(lineBoxes([box(50, 100, 250, 114), box(330, 100, 530, 114)])).toEqual([box(50, 100, 250, 114), box(330, 100, 530, 114)]);
  });

  it("keeps lines set tight apart", () => {
    // Boxes 14 high, lines 12 apart: they overlap by 2.
    expect(lineBoxes([box(100, 100, 200, 114), box(100, 112, 200, 126)])).toHaveLength(2);
  });

  it("takes the boxes inside a page, in its own pixels", () => {
    const page = box(50, 200, 650, 1000);
    const rects = [box(60, 150, 100, 164), box(100, 300, 200, 314), box(100, 1100, 200, 1114)];
    expect(boxesOnPage(rects, page)).toEqual([box(50, 100, 150, 114)]);
  });
});

describe("quads and lines in PDF space", () => {
  // Canvas pixels → PDF points on an upright 842 pt page at scale 2.
  const toPdf = (x: number, y: number): [number, number] => [x / 2, 842 - y / 2];

  it("turns a line's box into its quad: upper-left, upper-right, lower-left, lower-right", () => {
    expect(quadFromBox(box(200, 200, 600, 228), toPdf)).toEqual([100, 742, 300, 742, 100, 728, 300, 728]);
  });

  it("follows the text on a page shown turned a quarter", () => {
    // /Rotate 90: the text reads down the page's x axis.
    const turned = (x: number, y: number): [number, number] => [y, x];
    const q = quadFromBox(box(10, 20, 110, 34), turned);
    expect(q).toEqual([20, 10, 20, 110, 34, 10, 34, 110]);
    // The underline runs near the quad's lower edge, along the text.
    const { from, to } = markupLine(q, UNDERLINE_AT);
    expect(from[0]).toBeCloseTo(20 + 14 * UNDERLINE_AT);
    expect(to[0]).toBeCloseTo(20 + 14 * UNDERLINE_AT);
    expect([from[1], to[1]]).toEqual([10, 110]);
  });

  it("bounds all the quads", () => {
    expect(markupBounds([[100, 742, 300, 742, 100, 728, 300, 728], [100, 722, 200, 722, 100, 708, 200, 708]]))
      .toEqual({ x: 100, y: 708, width: 200, height: 34 });
  });

  it("puts the lines where the Rust writer does", () => {
    const q: [number, number, number, number, number, number, number, number] = [100, 714, 300, 714, 100, 700, 300, 700];
    expect(markupLine(q, UNDERLINE_AT).from[1]).toBeCloseTo(700 + 14 * (1 - UNDERLINE_AT));
    expect(markupLine(q, STRIKE_AT).from[1]).toBeCloseTo(700 + 14 * (1 - STRIKE_AT));
    expect(markupLine(q, STRIKE_AT).width).toBeCloseTo(14 * LINE_SHARE);
    expect(UNDERLINE_AT).toBe(0.95);
    expect(STRIKE_AT).toBe(0.6);
  });

  it("hits a quad, not the gap beside a short last line", () => {
    const toCanvas = (x: number, y: number): [number, number] => [x, 842 - y];
    const quads: MarkupAnnotation["quads"] = [[100, 742, 300, 742, 100, 728, 300, 728], [100, 722, 150, 722, 100, 708, 150, 708]];
    expect(quadsHit(quads, toCanvas, 120, 842 - 725)).toBe(false); // between the lines
    expect(quadsHit(quads, toCanvas, 280, 842 - 712)).toBe(false); // beside the short line
    expect(quadsHit(quads, toCanvas, 280, 842 - 735)).toBe(true);
    expect(quadsHit(quads, toCanvas, 140, 842 - 712)).toBe(true);
  });
});

describe("markup tools", () => {
  it("are highlight, underline and strike through, each with its own colour", () => {
    expect(["highlight", "underline", "strikeout"].every(isMarkupTool)).toBe(true);
    expect(["select", "rect", "text", "signature"].some(isMarkupTool)).toBe(false);
    const s = defaultToolState();
    expect(s.markupColors.highlight).toEqual({ r: 0xf2, g: 0xc2, b: 0x00 });
    expect(s.markupColors.underline).not.toEqual(s.markupColors.highlight);
    expect(s.markupColors.strikeout).not.toEqual(s.markupColors.highlight);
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
    closePath: () => calls.push("close"),
    fill: () => calls.push("fill"),
    stroke: () => calls.push("stroke"),
    set fillStyle(v: string) { calls.push(`fillStyle ${v}`); },
    set strokeStyle(v: string) { calls.push(`strokeStyle ${v}`); },
    set lineWidth(v: number) { calls.push(`lineWidth ${v}`); },
    set lineCap(_v: string) {},
    set globalCompositeOperation(v: string) { calls.push(`op ${v}`); },
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe("drawing text markup", () => {
  const geo: AnnotationGeometry = { toCanvas: (x, y) => [x * 2, (842 - y) * 2], scale: 2, rotation: 0, lineScale: 1 };
  const ann = (style: MarkupAnnotation["style"]): MarkupAnnotation => ({
    kind: "markup", page: 1, style, x: 100, y: 700, width: 200, height: 14,
    color: { r: 242, g: 194, b: 0 }, quads: [[100, 714, 300, 714, 100, 700, 300, 700]],
  });

  it("multiplies a highlight onto the page, so the text stays dark", () => {
    const { ctx, calls } = recorder();
    drawAnnotation(ctx, ann("highlight"), geo);
    expect(calls).toEqual([
      "save", "op multiply", "fillStyle rgb(242,194,0)", "begin",
      "move 200 256", "line 600 256", "line 600 284", "line 200 284", "close",
      "fill", "restore",
    ]);
  });

  it("strokes an underline near the bottom of each line and a strike through its middle", () => {
    for (const [style, t] of [["underline", UNDERLINE_AT], ["strikeout", STRIKE_AT]] as const) {
      const { ctx, calls } = recorder();
      drawAnnotation(ctx, ann(style), geo);
      const y = 2 * (842 - (714 - 14 * t));
      expect(calls).toContain(`move 200 ${y}`);
      expect(calls).toContain(`line 600 ${y}`);
      expect(calls).toContain(`lineWidth ${14 * LINE_SHARE * 2}`);
      expect(calls).not.toContain("op multiply");
    }
  });
});
