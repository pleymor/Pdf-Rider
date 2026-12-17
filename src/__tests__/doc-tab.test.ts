// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { DocTab, newTabId } from "../doc-tab";
import type { Annotation } from "../models";

const rect = (page: number, x: number): Annotation =>
  ({ kind: "rect", page, x, y: 10, width: 20, height: 30, color: { r: 1, g: 0, b: 0 }, strokeWidth: 2 } as unknown as Annotation);

describe("DocTab protection", () => {
  it("locks what it writes with the protection of its file, while it has one", () => {
    const t = new DocTab("main-2", "C:\\docs\\b.pdf");
    expect(t.lock).toBeNull();
    t.protection = { password: "", restricted: true, owner: false };
    expect(t.lock).toEqual({ source: "C:\\docs\\b.pdf", password: "" });
    t.filePath = "C:\\docs\\b2.pdf"; // saved as: the copy has the same protection
    expect(t.lock?.source).toBe("C:\\docs\\b2.pdf");
  });

  it("a snapshot from a window without protection opens unprotected", () => {
    const t = new DocTab("main-3", "C:\\docs\\c.pdf");
    const s = { ...JSON.parse(JSON.stringify(t.snapshot())), protection: undefined, password: null };
    expect(DocTab.isSnapshot(s)).toBe(true);
    expect(DocTab.fromSnapshot(s).protection).toBeNull();
  });
});

describe("DocTab opened from an image or a comic", () => {
  it("is read-only until saved as a PDF, and stays so in another window", () => {
    const t = new DocTab("main-4", "C:\\photos\\cat.jpg");
    expect(t.converted).toBeNull();
    t.converted = "image";
    t.displayFilePath = "C:\\Temp\\pdf-rider-unlocked-converted-main-4-1-cat.jpg.pdf";
    const u = DocTab.fromSnapshot(JSON.parse(JSON.stringify(t.snapshot())));
    expect(u.converted).toBe("image");
    expect(u.loadPath).toBe(t.displayFilePath);
  });

  it("a snapshot from a window that knew no other formats is a PDF", () => {
    const t = new DocTab("main-5", "C:\\docs\\d.pdf");
    const s = { ...JSON.parse(JSON.stringify(t.snapshot())), converted: undefined };
    expect(DocTab.fromSnapshot(s).converted).toBeNull();
  });
});

describe("DocTab snapshot (tab moved to another window)", () => {
  it("carries unsaved annotations, undo history, form values, view and paths", () => {
    const t = new DocTab("main-1", "C:\\docs\\a.pdf");
    t.outputPath = "C:\\docs\\a-copy.pdf";
    t.displayFilePath = "C:\\tmp\\display.pdf";
    t.protection = { password: "secret", restricted: true, owner: false };
    t.fitMode = "fit-width";
    t.view = { scale: 2, rotation: 90, page: 7 };
    t.history.push(t.store.getAll());
    t.store.add(rect(1, 5));
    t.history.push(t.store.getAll());
    t.store.add(rect(3, 8));
    t.formValues.set("name", "Ada");
    t.dirty = true;

    // Through JSON, as it travels via Rust
    const s = JSON.parse(JSON.stringify(t.snapshot()));
    expect(DocTab.isSnapshot(s)).toBe(true);
    const u = DocTab.fromSnapshot(s);

    expect(u.id).toBe("main-1");
    expect(u.filePath).toBe("C:\\docs\\a.pdf");
    expect(u.outputPath).toBe("C:\\docs\\a-copy.pdf");
    expect(u.loadPath).toBe("C:\\tmp\\display.pdf");
    expect(u.protection).toEqual({ password: "secret", restricted: true, owner: false });
    expect(u.lock).toEqual({ source: "C:\\docs\\a.pdf", password: "secret" });
    expect(u.dirty).toBe(true);
    expect(u.fitMode).toBe("fit-width");
    expect(u.view).toEqual({ scale: 2, rotation: 90, page: 7 });
    expect(u.store.getForPage(1)).toHaveLength(1);
    expect(u.store.getForPage(3)).toHaveLength(1);
    expect(u.formValues.get("name")).toBe("Ada");
    // Undo works in the new window as it did in the old one
    expect(u.history.canUndo).toBe(true);
    const prev = u.history.undo(u.store.getAll());
    expect(prev).toHaveLength(1);
    expect(u.history.canRedo).toBe(true);
  });

  it("rejects what is not a snapshot", () => {
    expect(DocTab.isSnapshot(null)).toBe(false);
    expect(DocTab.isSnapshot({ v: 2 })).toBe(false);
    expect(DocTab.isSnapshot({ v: 1, id: "x" })).toBe(false);
  });

  it("each tab has its own hidden scroller and unique id", () => {
    const a = new DocTab(newTabId("main"), "a.pdf");
    const b = new DocTab(newTabId("main"), "b.pdf");
    expect(a.id).not.toBe(b.id);
    expect(a.scrollEl).not.toBe(b.scrollEl);
    expect(a.scrollEl.hidden).toBe(true);
    expect(a.scrollEl.classList.contains("viewer-scroll")).toBe(true);
  });
});
