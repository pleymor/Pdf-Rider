// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { dropAction, TabStrip, type TabStripHandlers } from "../tab-strip";

const bar = { left: 300, top: 0, right: 1100, bottom: 44 };
const win = { width: 1280, height: 800 };
const zone = { left: 900, top: 100, right: 1280, bottom: 800 };
const centers = [400, 600, 800]; // the other tabs

describe("dropAction (where a dragged tab goes)", () => {
  it("moves along the bar, by the other tabs' centers", () => {
    expect(dropAction(350, 20, bar, win, zone, centers)).toEqual({ kind: "move", index: 0 });
    expect(dropAction(650, 20, bar, win, zone, centers)).toEqual({ kind: "move", index: 2 });
    expect(dropAction(1000, 30, bar, win, zone, centers)).toEqual({ kind: "move", index: 3 });
    // A little below the bar still counts
    expect(dropAction(650, 60, bar, win, zone, centers)).toEqual({ kind: "move", index: 2 });
  });

  it("opens on the right when dropped on the right part of the document", () => {
    expect(dropAction(1000, 400, bar, win, zone, centers)).toEqual({ kind: "split" });
    expect(dropAction(1000, 400, bar, win, null, centers)).toEqual({ kind: "detach" });
  });

  it("detaches anywhere else, inside or outside the window", () => {
    expect(dropAction(400, 400, bar, win, zone, centers)).toEqual({ kind: "detach" });
    expect(dropAction(400, -50, bar, win, zone, centers)).toEqual({ kind: "detach" });
    expect(dropAction(1500, 20, bar, win, zone, centers)).toEqual({ kind: "detach" });
  });
});

describe("TabStrip", () => {
  let calls: string[];
  let strip: TabStrip;
  const handlers: TabStripHandlers = {
    activate: (id) => calls.push(`activate ${id}`),
    close: (id) => calls.push(`close ${id}`),
    add: () => calls.push("add"),
    move: (id, i) => calls.push(`move ${id} ${i}`),
    splitRight: (id) => calls.push(`split ${id}`),
    detach: (id, _x, _y, nw) => calls.push(`detach ${id} ${nw}`),
    closeOthers: (id) => calls.push(`others ${id}`),
    showInFolder: (id) => calls.push(`folder ${id}`),
  };

  beforeEach(() => {
    document.body.innerHTML = '<div id="strip"></div>';
    calls = [];
    strip = new TabStrip(document.getElementById("strip")!, handlers);
    strip.render([
      { id: "a", path: "C:\\docs\\alpha.pdf", dirty: false, active: true, shown: true },
      { id: "b", path: "C:\\other\\beta.pdf", dirty: true, active: false, shown: false },
    ]);
  });

  it("shows file names, the folder in the tooltip and a dot for unsaved changes", () => {
    const tabs = [...document.querySelectorAll<HTMLElement>(".tab")];
    expect(tabs.map(t => t.querySelector(".tab-name")!.textContent)).toEqual(["alpha.pdf", "beta.pdf"]);
    expect(tabs[0].title).toBe("C:\\docs\\alpha.pdf");
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(tabs[1].classList.contains("dirty")).toBe(true);
    expect(tabs[1].getAttribute("aria-label")).toContain("Unsaved changes");
  });

  it("keeps the empty parts of the bar draggable, never the tabs or buttons", () => {
    expect(document.querySelector(".tabs")!.hasAttribute("data-tauri-drag-region")).toBe(true);
    expect(document.querySelector(".tab-grip")!.hasAttribute("data-tauri-drag-region")).toBe(true);
    for (const el of document.querySelectorAll(".tab, .tab button, .tab-add")) {
      expect(el.hasAttribute("data-tauri-drag-region")).toBe(false);
    }
  });

  it("closes with the close button and the middle button, adds with +", () => {
    document.querySelectorAll<HTMLButtonElement>(".tab-close")[1].click();
    document.querySelectorAll<HTMLElement>(".tab")[0].dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true }));
    document.querySelector<HTMLButtonElement>(".tab-add")!.click();
    expect(calls).toEqual(["close b", "close a", "add"]);
  });

  it("keyboard: Enter shows, Delete closes", () => {
    const b = document.querySelectorAll<HTMLElement>(".tab")[1];
    b.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    b.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    expect(calls).toEqual(["activate b", "close b"]);
  });

  it("context menu: open on the right, move to a new window, close others", () => {
    document.querySelectorAll<HTMLElement>(".tab")[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }));
    expect(strip.isMenuOpen()).toBe(true);
    const items = [...document.querySelectorAll<HTMLButtonElement>(".tab-menu .menu-item")];
    expect(items.map(i => i.textContent)).toEqual(["Close tab", "Close other tabs", "Open on the right", "Move to a new window", "Show in folder"]);
    items[2].click();
    expect(strip.isMenuOpen()).toBe(false);
    document.querySelectorAll<HTMLElement>(".tab")[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    document.querySelectorAll<HTMLButtonElement>(".tab-menu .menu-item")[3].click();
    document.querySelectorAll<HTMLElement>(".tab")[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    document.querySelectorAll<HTMLButtonElement>(".tab-menu .menu-item")[1].click();
    expect(calls).toEqual(["split b", "detach b true", "others b"]);
  });

  it("with one tab, close others and open on the right are disabled", () => {
    strip.render([{ id: "a", path: "a.pdf", dirty: false, active: true, shown: true }]);
    document.querySelector<HTMLElement>(".tab")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    const items = [...document.querySelectorAll<HTMLButtonElement>(".tab-menu .menu-item")];
    expect(items.map(i => i.disabled)).toEqual([false, true, true, false, false]);
  });
});
