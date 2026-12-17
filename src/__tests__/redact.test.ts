import { describe, it, expect } from "vitest";
import {
  RedactMarks, findInPage, textUnder, termsOf, needsImagePage, type TextItemLike,
} from "../redact";

/** A line of text at (x, y), `size` pt, `width` pt wide in all. */
const item = (str: string, x: number, y: number, width: number, size = 10, hasEOL = false): TextItemLike =>
  ({ str, transform: [size, 0, 0, size, x, y], width, hasEOL });

describe("redaction marks", () => {
  it("are kept per page with what they covered, and can be removed or cleared", () => {
    const marks = new RedactMarks();
    let changes = 0;
    marks.onChange(() => changes++);
    const a = marks.add({ page: 2, x: 10, y: 20, width: 30, height: 5, text: "Jean" })!;
    const b = marks.add({ page: 1, x: 0, y: 0, width: 612, height: 792 });
    expect(marks.all().map(m => m.page)).toEqual([1, 2]);
    expect(marks.forPage(2)).toEqual([a]);
    marks.remove(a.id);
    expect(marks.all()).toEqual([b]);
    marks.clear();
    expect(marks.all()).toEqual([]);
    expect(changes).toBe(4);
  });

  it("ignore empty areas", () => {
    const marks = new RedactMarks();
    expect(marks.add({ page: 1, x: 5, y: 5, width: 0, height: 10 })).toBeNull();
    expect(marks.add({ page: 1, x: 5, y: 5, width: 10, height: -1 })).toBeNull();
    expect(marks.all()).toEqual([]);
  });

  it("give the backend whole areas, and the words they covered as terms", () => {
    const marks = new RedactMarks();
    marks.add({ page: 1, x: 1, y: 2, width: 3, height: 4, text: "Jean  Dupont" });
    marks.add({ page: 1, x: 1, y: 9, width: 3, height: 4, text: "jean dupont" });
    marks.add({ page: 2, x: 1, y: 2, width: 3, height: 4, text: "x" });
    marks.add({ page: 2, x: 9, y: 2, width: 3, height: 4 });
    expect(marks.forBackend()).toEqual([
      { page: 1, x: 1, y: 2, width: 3, height: 4 },
      { page: 1, x: 1, y: 9, width: 3, height: 4 },
      { page: 2, x: 1, y: 2, width: 3, height: 4 },
      { page: 2, x: 9, y: 2, width: 3, height: 4 },
    ]);
    expect(termsOf(marks.all())).toEqual(["Jean Dupont"]);
  });
});

describe("finding text to mark", () => {
  const items = [
    item("Name: Jean Dupont", 72, 700, 85),
    item("", 0, 0, 0, 10, true),
    item("Dear Jean,", 72, 680, 50),
    item("Dupont family", 72, 660, 65),
  ];

  it("marks every occurrence, case ignored, over the letters it covers", () => {
    const found = findInPage(items, "jean");
    expect(found.map(f => f.text)).toEqual(["Jean", "Jean"]);
    const [first] = found[0].rects;
    // "Name: " is 6 of 17 letters of an 85 pt line: Jean starts at 72 + 30 (and 0.1 em of margin).
    expect(first.x).toBeCloseTo(102 - 1, 1);
    expect(first.x + first.width).toBeCloseTo(122 + 1, 1);
    expect(first.y).toBeLessThan(700);
    expect(first.y + first.height).toBeGreaterThan(709);
  });

  it("follows a phrase from one line to the next", () => {
    const found = findInPage(items, "Jean, Dupont");
    expect(found).toHaveLength(1);
    expect(found[0].rects).toHaveLength(2);
    expect(found[0].text).toBe("Jean, Dupont");
  });

  it("shares an item's width by the letters' own widths when it can measure them", () => {
    // "iiiiWW": four narrow letters (1) then two wide ones (4): 12 units over 60 pt.
    const narrow = [item("iiiiWW", 100, 500, 60)];
    const measure = (s: string) => [...s].reduce((w, c) => w + (c === "W" ? 4 : 1), 0);
    const [hit] = findInPage(narrow, "ww", measure);
    expect(hit.rects[0].x).toBeLessThanOrEqual(120);
    expect(hit.rects[0].x).toBeGreaterThan(118);
    expect(textUnder(narrow, { x: 121, y: 495, width: 40, height: 20 }, measure)).toBe("WW");
  });

  it("finds nothing for blank queries", () => {
    expect(findInPage(items, "   ")).toEqual([]);
    expect(findInPage(items, "nobody")).toEqual([]);
  });

  it("covers turned text", () => {
    const turned: TextItemLike = { str: "SECRET", transform: [0, 10, -10, 0, 300, 100], width: 36 };
    const [f] = findInPage([turned], "secret");
    const r = f.rects[0];
    expect(r.x).toBeLessThan(300 - 9);
    expect(r.x + r.width).toBeGreaterThan(300);
    expect(r.y).toBeLessThanOrEqual(100);
    expect(r.y + r.height).toBeGreaterThanOrEqual(136);
  });
});

describe("the text under an area", () => {
  it("is the run of letters the area covers", () => {
    const items = [item("Name: Jean Dupont", 72, 700, 85), item("Kept", 72, 680, 20)];
    expect(textUnder(items, { x: 101, y: 695, width: 60, height: 16 })).toBe("Jean Dupont");
    expect(textUnder(items, { x: 0, y: 0, width: 50, height: 50 })).toBe("");
  });
});

describe("pages to save as pictures", () => {
  it("are read from the backend's error", () => {
    expect(needsImagePage("REDACT_NEEDS_IMAGE:3")).toBe(3);
    expect(needsImagePage("Error: something else")).toBeNull();
  });
});
