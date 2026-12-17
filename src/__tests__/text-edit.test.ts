import { describe, it, expect } from "vitest";
import {
  checkEdit,
  editedCopyPath,
  editFontFamily,
  fontStyle,
  hasTextEdits,
  inWinAnsi,
  makeTextEdit,
  splitTextEdits,
  withTextEdit,
  type PageText,
} from "../text-edit";
import type { Annotation, RectAnnotation } from "../models";

const page: PageText = {
  signed: false,
  fonts: [
    { name: "Arial-BoldMT", chars: "HWdelor", fallback: "Helvetica-Bold" },
    { name: "Times-Roman", chars: "", fallback: "Times-Italic" },
  ],
  runs: [
    { id: 7, font: 0, text: "Hello World", x: 100, y: 600, width: 92.4, size: 14, color: { r: 0, g: 0, b: 128 }, invisible: false },
    { id: 12, font: 1, text: "Facture", x: 50, y: 40, width: 60, size: 10, color: { r: 0, g: 0, b: 0 }, invisible: true },
  ],
};

const rect: RectAnnotation = { kind: "rect", page: 1, x: 0, y: 0, width: 10, height: 10, color: { r: 0, g: 0, b: 0 }, strokeWidth: 1 };

describe("checkEdit: the same rule as the backend (pdf/text_edit.rs)", () => {
  it("keeps the font when every new character is in it (spaces always are)", () => {
    expect(checkEdit(page.fonts[0], "World Hello")).toEqual({ mode: "font", missing: "" });
    expect(checkEdit(page.fonts[0], "")).toEqual({ mode: "font", missing: "" });
  });

  it("falls back to a standard font when a character is missing but WinAnsi has it", () => {
    expect(checkEdit(page.fonts[0], "Help €5")).toEqual({ mode: "fallback", missing: "p€5" });
  });

  it("refuses characters that are neither in the font nor in WinAnsi, naming them once", () => {
    expect(checkEdit(page.fonts[0], "Hello Привет П")).toEqual({ mode: "refused", missing: "Привет" });
  });

  it("knows the WinAnsi repertoire (Western European text)", () => {
    for (const c of "Aé€œŒ—«»’ÿ") expect(inWinAnsi(c), c).toBe(true);
    for (const c of "ŁПあ\u0007") expect(inWinAnsi(c), c).toBe(false);
  });
});

describe("pending edits", () => {
  it("are built from a run, with the font's look for the preview", () => {
    const e = makeTextEdit(1, page.runs[0], page.fonts[0], "Hello Lord", { r: 250, g: 250, b: 250 });
    expect(e).toMatchObject({
      kind: "textEdit", page: 1, run: 7, original: "Hello World", content: "Hello Lord",
      x: 100, baseline: 600, size: 14, width: 92.4, color: { r: 0, g: 0, b: 128 },
      background: { r: 250, g: 250, b: 250 }, family: "sans", bold: true, italic: false,
      fallback: true, invisible: false,
    });
    // Its box covers the old line, descenders and accents included.
    expect(e.y).toBeLessThan(600);
    expect(e.y + e.height).toBeGreaterThan(600 + 14 * 0.7);
  });

  it("are drawn in the installed font the line will be written in, when there is one", () => {
    const font = { ...page.fonts[0], similar: "Verdana" };
    const e = makeTextEdit(1, page.runs[0], font, "Hello Lord", { r: 255, g: 255, b: 255 });
    expect(e.similar).toBe("Verdana");
    expect(editFontFamily(e)).toBe('"Verdana", Helvetica, Arial, sans-serif');
    // Without one (not on Windows): the standard font's look.
    expect(editFontFamily(makeTextEdit(1, page.runs[0], page.fonts[0], "x", { r: 255, g: 255, b: 255 }))).toBe("Helvetica, Arial, sans-serif");
    expect(editFontFamily({ family: "serif", similar: 'Odd "name"' })).toBe('"Odd name", "Times New Roman", Times, serif');
  });

  it("read the font family from the fallback name", () => {
    expect(fontStyle("Times-BoldItalic")).toEqual({ family: "serif", bold: true, italic: true });
    expect(fontStyle("Courier")).toEqual({ family: "mono", bold: false, italic: false });
    expect(fontStyle("Helvetica-Oblique")).toEqual({ family: "sans", bold: false, italic: true });
  });

  it("replace the earlier edit of the same run, and vanish when the text is back to the original", () => {
    const first = makeTextEdit(1, page.runs[0], page.fonts[0], "World", { r: 255, g: 255, b: 255 });
    let anns: Annotation[] = [rect, first];
    const second = makeTextEdit(1, page.runs[0], page.fonts[0], "Hello", { r: 255, g: 255, b: 255 });
    anns = withTextEdit(anns, second);
    expect(anns).toEqual([rect, second]);
    const other = makeTextEdit(2, page.runs[0], page.fonts[0], "Hello", { r: 255, g: 255, b: 255 });
    expect(withTextEdit(anns, other)).toHaveLength(3); // same run id, another page
    const back = makeTextEdit(1, page.runs[0], page.fonts[0], "Hello World", { r: 255, g: 255, b: 255 });
    expect(withTextEdit(anns, back)).toEqual([rect]);
  });

  it("go to the backend apart from the annotations", () => {
    const e = makeTextEdit(3, page.runs[1], page.fonts[1], "Invoice", { r: 255, g: 255, b: 255 });
    expect(hasTextEdits([rect])).toBe(false);
    expect(hasTextEdits([rect, e])).toBe(true);
    expect(splitTextEdits([rect, e])).toEqual({
      annotations: [rect],
      textEdits: [{ page: 3, run: 12, original: "Facture", content: "Invoice" }],
    });
  });
});

describe("editedCopyPath", () => {
  it("suggests a copy next to the file, keeping the original", () => {
    expect(editedCopyPath("C:\\Docs\\Invoice.pdf", "edited")).toBe("C:\\Docs\\Invoice - edited.pdf");
    expect(editedCopyPath("/home/a/x.PDF", "modifié")).toBe("/home/a/x - modifié.pdf");
  });
});
