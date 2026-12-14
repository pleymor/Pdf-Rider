import { describe, it, expect } from "vitest";
import { ocrBarState } from "../ocr-bar";

const tab = (o: Partial<Parameters<typeof ocrBarState>[0]>) =>
  ocrBarState({ scanned: null, ocrDismissed: false, ocrRunning: false, ocrProgress: null, ...o });

describe("the OCR bar", () => {
  it("offers recognition on a scanned document only, until closed", () => {
    expect(tab({ scanned: null })).toEqual({ kind: "hidden" });
    expect(tab({ scanned: false })).toEqual({ kind: "hidden" });
    expect(tab({ scanned: true })).toEqual({ kind: "offer" });
    expect(tab({ scanned: true, ocrDismissed: true })).toEqual({ kind: "hidden" });
  });

  it("shows the progress while it runs, even when closed or launched from the menu", () => {
    expect(tab({ ocrRunning: true })).toEqual({ kind: "preparing" });
    expect(tab({ scanned: false, ocrDismissed: true, ocrRunning: true, ocrProgress: { done: 1, total: 4 } }))
      .toEqual({ kind: "progress", done: 1, total: 4 });
  });
});
