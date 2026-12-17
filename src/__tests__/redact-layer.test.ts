// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { RedactLayer, type PageLike } from "../redact-layer";
import { RedactMarks } from "../redact";

/** A US Letter page shown at 50 %, unrotated: 306 × 396 px. */
function page(n: number): PageLike {
  const wrapper = document.createElement("div");
  wrapper.dataset["page"] = String(n);
  document.body.append(wrapper);
  wrapper.getBoundingClientRect = () => ({ left: 100, top: 50, width: 306, height: 396, right: 406, bottom: 446, x: 100, y: 50, toJSON() {} }) as DOMRect;
  const scale = 0.5;
  return {
    pageNum: n,
    wrapper,
    viewport: {
      width: 306,
      height: 396,
      convertToPdfPoint: (x: number, y: number) => [x / scale, 792 - y / scale],
      convertToViewportRectangle: (r: number[]) => [r[0] * scale, (792 - r[1]) * scale, r[2] * scale, (792 - r[3]) * scale],
    },
  };
}

const pointer = (el: Element, type: string, x: number, y: number) =>
  el.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, button: 0 }));

describe("RedactLayer", () => {
  let marks: RedactMarks;
  let pages: PageLike[];
  let layer: RedactLayer;
  let areas: { page: number; rect: { x: number; y: number; width: number; height: number } }[];

  beforeEach(() => {
    document.body.innerHTML = "";
    marks = new RedactMarks();
    pages = [page(1), page(2)];
    areas = [];
    layer = new RedactLayer(() => pages, marks);
    layer.onArea((p, rect) => areas.push({ page: p, rect }));
  });

  it("draws nothing until it is shown", () => {
    marks.add({ page: 1, x: 0, y: 0, width: 10, height: 10 });
    expect(document.querySelectorAll(".redact-layer").length).toBe(0);
    layer.show("area");
    expect(document.querySelectorAll(".redact-layer").length).toBe(2);
    layer.hide();
    expect(document.querySelectorAll(".redact-layer").length).toBe(0);
  });

  it("draws each mark where it is on its page, as a share of the page", () => {
    layer.show("area");
    marks.add({ page: 2, x: 61.2, y: 712.8, width: 306, height: 39.6 });
    const box = pages[1].wrapper.querySelector<HTMLElement>(".redact-box")!;
    expect(box.getAttribute("aria-hidden")).toBe("true");
    expect(parseFloat(box.style.left)).toBeCloseTo(10, 5);
    expect(parseFloat(box.style.width)).toBeCloseTo(50, 5);
    expect(parseFloat(box.style.top)).toBeCloseTo(5, 5);
    expect(parseFloat(box.style.height)).toBeCloseTo(5, 5);
    expect(pages[0].wrapper.querySelectorAll(".redact-box").length).toBe(0);
  });

  it("turns a box dragged over a page into an area in PDF points", () => {
    layer.show("area");
    const el = pages[0].wrapper.querySelector(".redact-layer")!;
    expect(el.classList.contains("drawing")).toBe(true);
    pointer(el, "pointerdown", 110, 60);
    pointer(el, "pointermove", 210, 110);
    expect(el.querySelector(".redact-box.pending")).toBeTruthy();
    pointer(el, "pointerup", 210, 110);
    expect(areas).toHaveLength(1);
    const { page: p, rect } = areas[0];
    expect(p).toBe(1);
    expect(rect.x).toBeCloseTo(20);
    expect(rect.width).toBeCloseTo(200);
    expect(rect.y).toBeCloseTo(792 - 120);
    expect(rect.height).toBeCloseTo(100);
    expect(el.querySelector(".redact-box.pending")).toBeNull();
  });

  it("takes no new box while the redactions are being applied", () => {
    layer.show("area");
    const el = pages[0].wrapper.querySelector(".redact-layer")!;
    layer.setLocked(true);
    expect(el.classList.contains("drawing")).toBe(false);
    pointer(el, "pointerdown", 110, 60);
    pointer(el, "pointerup", 210, 110);
    expect(areas).toHaveLength(0);
    layer.setLocked(false);
    pointer(el, "pointerdown", 110, 60);
    pointer(el, "pointerup", 210, 110);
    expect(areas).toHaveLength(1);
  });

  it("ignores clicks that draw no box, and lets the pointer through to the text when marking text", () => {
    layer.show("area");
    const el = pages[0].wrapper.querySelector(".redact-layer")!;
    pointer(el, "pointerdown", 110, 60);
    pointer(el, "pointerup", 111, 61);
    expect(areas).toEqual([]);
    layer.show("text");
    expect(el.classList.contains("drawing")).toBe(false);
  });
});
