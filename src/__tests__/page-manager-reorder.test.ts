// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import { PageManagerModal } from "../page-manager";
import { getTranslations } from "../i18n";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { PageOperation } from "../tauri-bridge";

// Thumbnails are drawn by pdf.js; here a page is a blank sheet.
const fakeDoc = {
  getPage: async () => ({
    getViewport: () => ({ width: 100, height: 140 }),
    render: () => ({ promise: Promise.resolve() }),
  }),
} as unknown as PDFDocumentProxy;

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const cards = () => Array.from(document.querySelectorAll<HTMLElement>(".page-thumbnail-card"));
/** The page numbers in the order the thumbnails show them. */
const order = () => cards().map(c => Number(c.querySelector(".page-number")!.textContent));
const key = (k: string, mods: Partial<KeyboardEventInit> = {}) =>
  document.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...mods }));
const click = (page: number, mods: Partial<MouseEventInit> = {}) => {
  const card = cards().find(c => c.querySelector(".page-number")!.textContent === String(page))!;
  const target = card.querySelector(".page-thumbnail-canvas-wrapper")!;
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, ...mods }));
  target.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, ...mods }));
  document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, ...mods }));
};
const pending = () => $(".pm-pending").textContent ?? "";
const announced = () => $(".pm-live").textContent ?? "";

describe("Manage pages: reorder", () => {
  let pm: PageManagerModal;
  let applied: PageOperation[][];

  beforeEach(async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    localStorage.clear();
    document.body.innerHTML = `<div id="app"><main id="work"></main></div>`;
    pm = new PageManagerModal();
    pm.applyTranslations(getTranslations("en"));
    applied = [];
    pm.onConfirm(ops => applied.push(ops));
    await pm.open(fakeDoc, 4);
  });

  it("moves the selected page one place with Ctrl+arrow keys, and says so", () => {
    click(1);
    key("ArrowRight", { ctrlKey: true });
    expect(order()).toEqual([2, 1, 3, 4]);
    expect(announced()).toBe("Page 1 moved to position 2.");
    key("ArrowLeft", { ctrlKey: true });
    expect(order()).toEqual([1, 2, 3, 4]);
    expect(pm.hasChanges()).toBe(false);
  });

  it("keeps the moved page selected and focused, so the keys can move it again", () => {
    click(1);
    key("ArrowRight", { ctrlKey: true });
    key("ArrowRight", { ctrlKey: true });
    expect(order()).toEqual([2, 3, 1, 4]);
    const focused = document.activeElement as HTMLElement;
    expect(focused.querySelector(".page-number")!.textContent).toBe("1");
    expect(focused.getAttribute("aria-selected")).toBe("true");
  });

  it("moves a group to the start or the end with Ctrl+Home and Ctrl+End", () => {
    click(3);
    click(4, { shiftKey: true });
    key("Home", { ctrlKey: true });
    expect(order()).toEqual([3, 4, 1, 2]);
    expect(announced()).toBe("Pages 3, 4 moved to positions 1 to 2.");
    key("End", { ctrlKey: true });
    expect(order()).toEqual([1, 2, 3, 4]);
  });

  it("says when the pages cannot go further", () => {
    click(1);
    key("ArrowLeft", { ctrlKey: true });
    expect(order()).toEqual([1, 2, 3, 4]);
    expect(announced()).toBe("Already at the start.");
    click(4);
    key("ArrowRight", { ctrlKey: true });
    expect(announced()).toBe("Already at the end.");
  });

  it("names the position in the saved document, past pages marked for deletion", () => {
    click(1);
    key("Delete");
    click(4);
    key("Home", { ctrlKey: true });
    key("ArrowRight", { ctrlKey: true });
    expect(order()).toEqual([1, 4, 2, 3]);
    expect(announced()).toBe("Page 4 moved to position 1.");
    expect(pending()).toContain("page 4 moved to position 1");
  });

  it("lists the move with the other pending changes", () => {
    click(4);
    key("Home", { ctrlKey: true });
    click(2);
    key("r");
    expect(pending()).toBe("2 changes waiting: page 4 moved to position 1, page 2 rotated.");
    expect(pm.hasChanges()).toBe(true);
  });

  it("undoes a move, then the change before it, with Ctrl+Z and the Undo button; Ctrl+Y redoes", () => {
    click(2);
    key("r");
    key("End", { ctrlKey: true });
    expect(order()).toEqual([1, 3, 4, 2]);
    key("z", { ctrlKey: true });
    expect(order()).toEqual([1, 2, 3, 4]);
    expect(pm.hasChanges()).toBe(true); // still rotated
    key("y", { ctrlKey: true });
    expect(order()).toEqual([1, 3, 4, 2]);
    const undo = $<HTMLButtonElement>(".pm-undo");
    undo.click();
    undo.click();
    expect(order()).toEqual([1, 2, 3, 4]);
    expect(pm.hasChanges()).toBe(false);
    expect(undo.disabled).toBe(true);
  });

  it("sends the pages in their new order on Apply, with their rotation and deletion", () => {
    click(1);
    key("r");
    key("End", { ctrlKey: true });
    click(3);
    key("Delete");
    $<HTMLButtonElement>(".pm-footer .btn.brand").click();
    expect(applied).toHaveLength(1);
    expect(applied[0]).toEqual([
      { page: 2, rotation: 0, delete: false },
      { page: 3, rotation: 0, delete: true },
      { page: 4, rotation: 0, delete: false },
      { page: 1, rotation: 90, delete: false },
    ]);
  });

  it("rotates and deletes the page shown, wherever it moved", () => {
    click(1);
    key("End", { ctrlKey: true });
    // The last thumbnail is page 1 now: its hover buttons act on it.
    const last = cards()[3];
    (last.querySelector(".pm-card-actions .icon-btn") as HTMLElement).click();
    $<HTMLButtonElement>(".pm-footer .btn.brand").click();
    expect(applied[0].find(o => o.page === 1)!.rotation).toBe(90);
    expect(applied[0].find(o => o.page === 4)!.rotation).toBe(0);
  });

  it("ends a drag whose button was released outside the window", () => {
    const wrapper = cards()[0].querySelector(".page-thumbnail-canvas-wrapper")!;
    const move = (buttons: number) => document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 200, clientY: 0, buttons }));
    wrapper.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, buttons: 1, clientX: 0, clientY: 0 }));
    move(1);
    expect(document.querySelectorAll(".drag-source")).toHaveLength(1);
    move(0); // back over the window, no button down
    expect(document.querySelectorAll(".drag-source")).toHaveLength(0);
    move(1);
    expect(document.querySelectorAll(".drag-source")).toHaveLength(0);
    expect(order()).toEqual([1, 2, 3, 4]);
  });

  it("Discard drops the move", () => {
    click(2);
    key("Home", { ctrlKey: true });
    $<HTMLButtonElement>(".pm-footer .btn:not(.brand)").click();
    expect(pm.isOpen()).toBe(false);
    expect(applied).toEqual([]);
  });

  it("tells screen readers how to move pages", () => {
    const grid = $(".page-manager-grid");
    const hint = document.getElementById(grid.getAttribute("aria-describedby")!)!;
    expect(hint.textContent).toMatch(/Ctrl/);
  });

  it("speaks the interface language", async () => {
    pm.applyTranslations(getTranslations("fr"));
    click(1);
    key("ArrowRight", { ctrlKey: true });
    expect(announced()).toBe("Page 1 déplacée en position 2.");
    expect(pending()).toContain("page 1 déplacée en position 2");
  });
});
