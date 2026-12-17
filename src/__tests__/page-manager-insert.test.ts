// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import { PageManagerModal, type InsertSource, type PagePlacements } from "../page-manager";
import { getTranslations } from "../i18n";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PageOperation } from "../tauri-bridge";

/** A document whose pages measure `width` × `height` points; pdf.js draws nothing here. */
const fakeDoc = (width: number, height: number) => ({
  getPage: async () => ({
    getViewport: () => ({ width, height }),
    render: () => ({ promise: Promise.resolve() }),
  }),
}) as unknown as PDFDocumentProxy;

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const cards = () => Array.from(document.querySelectorAll<HTMLElement>(".page-thumbnail-card"));
/** What each thumbnail is, as screen readers name it, in order. */
const labels = () => cards().map(c => c.getAttribute("aria-label"));
const key = (k: string, mods: Partial<KeyboardEventInit> = {}, target: EventTarget = document) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...mods }));
const click = (label: string, mods: Partial<MouseEventInit> = {}) => {
  const card = cards().find(c => c.getAttribute("aria-label") === label)!;
  const target = card.querySelector(".page-thumbnail-canvas-wrapper")!;
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...mods }));
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, ...mods }));
};
const pending = () => $(".pm-pending").textContent ?? "";
const announced = () => $(".pm-live").textContent ?? "";
const sheet = () => $("#pm-insert-sheet");
const barButton = (text: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>(".pm-bar button")).find(b => b.textContent === text)!;
const flush = () => new Promise(r => setTimeout(r, 0));

describe("Manage pages: insert", () => {
  let pm: PageManagerModal;
  let applied: { ops: PageOperation[]; placement?: PagePlacements }[];
  let annex: InsertSource;
  let closed: string[];

  beforeEach(async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    localStorage.clear();
    document.body.innerHTML = `<div id="app"><main id="work"></main></div>`;
    pm = new PageManagerModal();
    pm.applyTranslations(getTranslations("en"));
    applied = [];
    closed = [];
    pm.onConfirm((ops, placement) => applied.push({ ops, placement }));
    await pm.open(fakeDoc(100, 140), 4);
    annex = { path: "C:\\Temp\\annex.pdf", name: "annex.pdf", pageCount: 3, doc: fakeDoc(420, 595), close: () => closed.push("annex.pdf") };
  });

  /** Fills the insert sheet and presses Insert. */
  async function insert(source: InsertSource, opts: { pages?: string; side?: "before" | "after"; target?: number; slot?: number } = {}) {
    const done = pm.chooseInsertion(source, opts.slot);
    expect(sheet().classList.contains("hidden")).toBe(false);
    if (opts.pages !== undefined) {
      $<HTMLInputElement>('input[name="pm-insert-pages"][value="some"]').click();
      $<HTMLInputElement>("#pm-insert-range").value = opts.pages;
    }
    if (opts.side) $<HTMLSelectElement>("#pm-insert-side").value = opts.side;
    if (opts.target !== undefined) $<HTMLSelectElement>("#pm-insert-target").value = String(opts.target);
    $<HTMLButtonElement>("#pm-insert-ok").click();
    return done;
  }

  it("offers Insert pages… and Blank page in the bar; Insert pages… asks the app for a file", () => {
    const asked: number[] = [];
    pm.onInsertRequest(() => asked.push(1));
    expect(barButton("Insert pages\u2026")).toBeTruthy();
    expect(barButton("Blank page").title).toMatch(/same size/);
    barButton("Insert pages\u2026").click();
    expect(asked).toEqual([1]);
  });

  it("asks which pages and where, then inserts every page after the last one by default", async () => {
    const done = pm.chooseInsertion(annex);
    const s = sheet();
    expect(s.getAttribute("role")).toBe("dialog");
    expect($("#pm-insert-lede").textContent).toBe("annex.pdf has 3 pages.");
    expect($<HTMLInputElement>('input[name="pm-insert-pages"][value="all"]').checked).toBe(true);
    expect($<HTMLSelectElement>("#pm-insert-side").value).toBe("after");
    const options = Array.from($<HTMLSelectElement>("#pm-insert-target").options).map(o => o.textContent);
    expect(options).toEqual(["page 1", "page 2", "page 3", "page 4"]);
    expect($<HTMLSelectElement>("#pm-insert-target").selectedIndex).toBe(3);
    $<HTMLButtonElement>("#pm-insert-ok").click();
    expect(await done).toBe(true);

    expect(s.classList.contains("hidden")).toBe(true);
    expect(labels()).toEqual(["1", "2", "3", "4", "annex.pdf, page 1", "annex.pdf, page 2", "annex.pdf, page 3"]);
    expect(announced()).toBe("3 pages of annex.pdf inserted at positions 5 to 7.");
    expect(pending()).toContain("pages 1 to 3 of annex.pdf inserted at positions 5 to 7");
    // The inserted pages are selected, ready to be moved or rotated.
    const selected = cards().filter(c => c.getAttribute("aria-selected") === "true").map(c => c.getAttribute("aria-label"));
    expect(selected).toEqual(["annex.pdf, page 1", "annex.pdf, page 2", "annex.pdf, page 3"]);
    expect(pm.hasChanges()).toBe(true);
  });

  it("names the file on the inserted thumbnails, not only by colour", async () => {
    await insert(annex, { pages: "2" });
    const card = cards().at(-1)!;
    expect(card.querySelector(".pm-origin")!.textContent).toBe("annex.pdf");
    expect(card.querySelector(".page-number")!.textContent).toBe("2");
  });

  it("inserts a choice of pages before a page", async () => {
    expect(await insert(annex, { pages: "3, 1", side: "before", target: 1 })).toBe(true);
    expect(labels()).toEqual(["1", "annex.pdf, page 3", "annex.pdf, page 1", "2", "3", "4"]);
    expect(pending()).toContain("page 3 of annex.pdf inserted at position 2");
    expect(pending()).toContain("page 1 of annex.pdf inserted at position 3");
  });

  it("refuses pages the file does not have, and says why", async () => {
    const done = pm.chooseInsertion(annex);
    $<HTMLInputElement>('input[name="pm-insert-pages"][value="some"]').click();
    const range = $<HTMLInputElement>("#pm-insert-range");
    range.value = "2-5";
    $<HTMLButtonElement>("#pm-insert-ok").click();
    expect(sheet().classList.contains("hidden")).toBe(false);
    expect($("#pm-insert-error").textContent).toBe("Enter page numbers from 1 to 3, for example 1-3, 5.");
    expect($("#pm-insert-error").classList.contains("hidden")).toBe(false);
    expect(range.getAttribute("aria-invalid")).toBe("true");
    expect(labels()).toHaveLength(4);
    $<HTMLButtonElement>("#pm-insert-cancel").click();
    expect(await done).toBe(false);
    expect(labels()).toHaveLength(4);
  });

  it("puts the pages after the selected page by default", async () => {
    click("2");
    pm.chooseInsertion(annex);
    expect($<HTMLSelectElement>("#pm-insert-side").value).toBe("after");
    expect($<HTMLSelectElement>("#pm-insert-target").selectedIndex).toBe(1);
  });

  it("puts the pages where a file was dropped", async () => {
    await insert(annex, { pages: "1", slot: 0 });
    expect(labels()).toEqual(["annex.pdf, page 1", "1", "2", "3", "4"]);
    await insert(annex, { pages: "2", slot: 5 });
    expect(labels().at(-1)).toBe("annex.pdf, page 2");
  });

  it("keeps Enter and Escape in the sheet: they do not apply or close Manage pages", async () => {
    pm.chooseInsertion(annex);
    key("Enter", {}, $("#pm-insert-target"));
    expect(applied).toEqual([]);
    key("Escape", {}, $("#pm-insert-target"));
    expect(sheet().classList.contains("hidden")).toBe(true);
    expect(pm.isOpen()).toBe(true);
  });

  it("undoes and redoes an insertion", async () => {
    await insert(annex);
    key("z", { ctrlKey: true });
    expect(labels()).toEqual(["1", "2", "3", "4"]);
    expect(cards()).toHaveLength(4);
    expect(pm.hasChanges()).toBe(false);
    key("y", { ctrlKey: true });
    expect(labels()).toHaveLength(7);
  });

  it("inserts a blank page after the selected page, of that page's size", async () => {
    click("2");
    barButton("Blank page").click();
    await flush();
    expect(labels()).toEqual(["1", "2", "Blank page", "3", "4"]);
    expect(announced()).toBe("Blank page inserted at position 3.");
    expect(pending()).toContain("blank page inserted at position 3");
    $<HTMLButtonElement>(".pm-footer .btn.brand").click();
    expect(applied[0].placement!.pages[2]).toEqual({ page: 0, rotation: 0, blank: { width: 100, height: 140 } });
  });

  it("turns a blank page like the page it follows when that one is turned a quarter", async () => {
    click("4");
    key("r");
    barButton("Blank page").click();
    await flush();
    expect(labels()).toEqual(["1", "2", "3", "4", "Blank page"]);
    $<HTMLButtonElement>(".pm-footer .btn.brand").click();
    expect(applied[0].placement!.pages[4].blank).toEqual({ width: 140, height: 100 });
  });

  it("inserts a blank page at the end when nothing is selected", async () => {
    barButton("Blank page").click();
    await flush();
    expect(labels().at(-1)).toBe("Blank page");
  });

  it("applies the pages in order, with what was inserted, rotated and deleted", async () => {
    await insert(annex, { pages: "1-2", side: "after", target: 0 });
    // Turn the first inserted page, delete the second, and delete page 3.
    click("annex.pdf, page 1");
    key("r");
    click("annex.pdf, page 2");
    key("Delete");
    click("3");
    key("Delete");
    $<HTMLButtonElement>(".pm-footer .btn.brand").click();

    expect(applied).toHaveLength(1);
    const { placement } = applied[0];
    expect(placement!.sources).toEqual(["C:\\Temp\\annex.pdf"]);
    expect(placement!.pages).toEqual([
      { page: 1, rotation: 0 },
      { page: 1, rotation: 90, source: 0 },
      { page: 2, rotation: 0 },
      { page: 4, rotation: 0 },
    ]);
  });

  it("applies as before (no placement) when the inserted pages were deleted again", async () => {
    await insert(annex, { pages: "1" });
    key("Delete");
    expect(pm.hasChanges()).toBe(false);
    $<HTMLButtonElement>(".pm-footer .btn.brand").click();
    expect(applied[0].placement).toBeUndefined();
    expect(applied[0].ops.map(o => o.page)).toEqual([1, 2, 3, 4]);
  });

  it("lists moves of the document's pages without counting inserted ones as moved", async () => {
    await insert(annex, { pages: "1", side: "before", target: 1 });
    expect(pending()).not.toContain("moved");
    click("4");
    key("Home", { ctrlKey: true });
    expect(pending()).toContain("page 4 moved to position 1");
  });

  it("lets go of the files it read when it closes", async () => {
    await insert(annex, { pages: "1" });
    expect(closed).toEqual([]);
    pm.close();
    expect(closed).toEqual(["annex.pdf"]);
  });

  it("lets go of a file whose pages were not inserted", async () => {
    const done = pm.chooseInsertion(annex);
    $<HTMLButtonElement>("#pm-insert-cancel").click();
    await done;
    expect(closed).toEqual(["annex.pdf"]);
  });
});
