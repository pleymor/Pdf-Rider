import { describe, it, expect } from "vitest";
import { pdfToCopyForPrint, type PrintToPdfState } from "../print-to-pdf";
import { formStorageEntries } from "../print-form-values";

/** Records the saves; the "saved" copy is named after its input. */
function deps() {
  const saves: Array<[string, string]> = [];
  return {
    saves,
    tempPath: async () => "/tmp/print-copy.pdf",
    saveAnnotated: async (input: string, output: string) => { saves.push([input, output]); },
  };
}

const rect = { kind: "rect" as const, page: 1, x: 0, y: 0, width: 10, height: 10, color: { r: 0, g: 0, b: 0 }, strokeWidth: 1 };

function state(over: Partial<PrintToPdfState> = {}): PrintToPdfState {
  return { filePath: "/docs/a.pdf", displayFilePath: null, annotations: [], rotation: 0, formFields: [], ...over };
}

describe("PDF printer: the pages copied into the new PDF", () => {
  it("come from the file itself when nothing was changed in the app", async () => {
    const d = deps();
    expect(await pdfToCopyForPrint(state(), d)).toBe("/docs/a.pdf");
    expect(d.saves).toEqual([]);
  });

  it("carry annotations added in the app and not saved yet", async () => {
    const d = deps();
    expect(await pdfToCopyForPrint(state({ annotations: [rect] }), d)).toBe("/tmp/print-copy.pdf");
    expect(d.saves).toEqual([["/docs/a.pdf", "/tmp/print-copy.pdf"]]);
  });

  it("carry form fields filled in the app and the view's rotation", async () => {
    for (const s of [state({ formFields: [{ name: "f", value: "x" }] }), state({ rotation: 90 })]) {
      const d = deps();
      expect(await pdfToCopyForPrint(s, d)).toBe("/tmp/print-copy.pdf");
    }
  });

  it("start from the displayed copy when the file had PDF Rider annotations (even all deleted since)", async () => {
    // The displayed copy has the saved annotations stripped; saving it again
    // with the current list drops the deleted ones instead of printing them.
    const d = deps();
    const s = state({ displayFilePath: "/tmp/pdf-rider-display-a.pdf" });
    expect(await pdfToCopyForPrint(s, d)).toBe("/tmp/print-copy.pdf");
    expect(d.saves).toEqual([["/tmp/pdf-rider-display-a.pdf", "/tmp/print-copy.pdf"]]);
  });
});

describe("form values printed (pdf.js annotation storage)", () => {
  const w = (o: object) => ({ id: "1R", subtype: "Widget", ...o });
  it("maps text, choice, checkbox and radio values; leaves other fields alone", () => {
    const values = new Map([["t", "Hello"], ["c", "B"], ["x", "true"], ["y", "false"], ["r", "Two"]]);
    expect(formStorageEntries([
      w({ id: "t", fieldName: "t", fieldType: "Tx" }),
      w({ id: "c", fieldName: "c", fieldType: "Ch" }),
      w({ id: "x", fieldName: "x", fieldType: "Btn", checkBox: true }),
      w({ id: "y", fieldName: "y", fieldType: "Btn", checkBox: true }),
      w({ id: "r1", fieldName: "r", fieldType: "Btn", radioButton: true, buttonValue: "One" }),
      w({ id: "r2", fieldName: "r", fieldType: "Btn", radioButton: true, buttonValue: "Two" }),
      w({ id: "u", fieldName: "untouched", fieldType: "Tx" }),
      { id: "h", subtype: "Highlight" },
    ], values)).toEqual([
      ["t", { value: "Hello" }],
      ["c", { value: "B" }],
      ["x", { value: true }],
      ["y", { value: false }],
      ["r1", { value: false }],
      ["r2", { value: true }],
    ]);
  });
});
