// The tab bar in the title bar (Edge-like): one tab per open document, a "+"
// to open more. A tab shows the file name (folder in the tooltip) and a close
// button, replaced by a dot while the document has unsaved changes (the
// button comes back on hover). Click shows a tab, middle-click closes it,
// right-click opens its menu. Dragging a tab moves it along the bar, onto the
// right part of the document (shown beside the other one), or out of the bar
// (into its own window, or onto another window's bar).

import type { Translations } from "./i18n";
import { splitPath } from "./titlebar";

export interface TabView {
  id: string;
  path: string;
  dirty: boolean;
  /** The tab the toolbar acts on. */
  active: boolean;
  /** Shown in a pane (split view: two tabs). */
  shown: boolean;
}

export interface TabStripHandlers {
  activate(id: string): void;
  close(id: string): void;
  add(): void;
  move(id: string, index: number): void;
  splitRight(id: string): void;
  /** Dropped out of the bar: `x`, `y` in screen pixels (physical). `newWindow`: from the menu. */
  detach(id: string, x: number, y: number, newWindow: boolean): void;
  closeOthers(id: string): void;
  showInFolder(id: string): void;
}

export interface Box { left: number; top: number; right: number; bottom: number }

export type DropAction =
  | { kind: "move"; index: number }
  | { kind: "split" }
  | { kind: "detach" }
  | { kind: "none" };

/** How far (px) above and below the bar a dragged tab still counts as in the bar. */
const BAR_SLACK = 28;

/**
 * Where a dragged tab goes when released at (x, y) (client pixels):
 * along the bar (index among the other tabs, from their centers), onto the
 * split zone, or out (anywhere else, inside the window or not).
 */
export function dropAction(
  x: number, y: number,
  bar: Box,
  win: { width: number; height: number },
  splitZone: Box | null,
  otherCenters: number[],
): DropAction {
  const inWindow = x >= 0 && y >= 0 && x < win.width && y < win.height;
  if (inWindow && y >= bar.top - BAR_SLACK && y <= bar.bottom + BAR_SLACK) {
    return { kind: "move", index: otherCenters.filter(c => c < x).length };
  }
  if (inWindow && splitZone && x >= splitZone.left && x <= splitZone.right && y >= splitZone.top && y <= splitZone.bottom) {
    return { kind: "split" };
  }
  return { kind: "detach" };
}

const CLOSE_ICON = '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 1.5l7 7m0-7-7 7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
const PLUS_ICON = '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 2v10M2 7h10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';


export class TabStrip {
  private readonly list: HTMLElement;
  private readonly addBtn: HTMLButtonElement;
  private readonly menu: HTMLElement;
  private tabs: TabView[] = [];
  private t: Partial<Translations> = {};
  private drag: {
    id: string; el: HTMLElement; startX: number; startY: number;
    moved: boolean; pointerId: number; action: DropAction;
  } | null = null;
  /** Shows or hides the split drop zone while a tab is dragged. */
  onSplitHint: ((on: boolean) => void) | null = null;
  /** The document area's right part, where a dropped tab opens beside the other one. */
  splitZone: () => Box | null = () => null;

  constructor(private readonly root: HTMLElement, private readonly h: TabStripHandlers) {
    root.classList.add("tabstrip");
    this.list = document.createElement("div");
    this.list.className = "tabs";
    this.list.setAttribute("role", "tablist");
    this.list.setAttribute("data-tauri-drag-region", "");
    this.addBtn = document.createElement("button");
    this.addBtn.type = "button";
    this.addBtn.className = "tab-add";
    this.addBtn.innerHTML = PLUS_ICON;
    this.addBtn.addEventListener("click", () => h.add());
    // Room left of the caption buttons to drag the window, even with many tabs.
    const grip = document.createElement("div");
    grip.className = "tab-grip";
    grip.setAttribute("data-tauri-drag-region", "");
    root.replaceChildren(this.list, this.addBtn, grip);

    this.menu = document.createElement("div");
    this.menu.className = "flyout tab-menu hidden";
    this.menu.setAttribute("role", "menu");
    document.body.appendChild(this.menu);
    document.addEventListener("mousedown", (e) => {
      if (!this.menu.contains(e.target as Node)) this.hideMenu();
    });
    window.addEventListener("blur", () => this.hideMenu());

    this.list.addEventListener("keydown", (e) => this.onKey(e));
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => this.fitTabs()).observe(this.list);
    // More tabs than room: the wheel scrolls them.
    this.list.addEventListener("wheel", (e) => {
      if (this.list.scrollWidth <= this.list.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      this.list.scrollLeft += e.deltaY;
      e.preventDefault();
    }, { passive: false });
    this.applyTranslations({});
  }

  applyTranslations(t: Partial<Translations>): void {
    this.t = t;
    this.list.setAttribute("aria-label", t.tabList ?? "Open documents");
    const add = `${t.tabNew ?? "Open a file in a new tab"} (Ctrl+O)`;
    this.addBtn.title = add;
    this.addBtn.setAttribute("aria-label", add);
    this.render(this.tabs);
  }

  render(tabs: TabView[]): void {
    this.tabs = tabs;
    if (this.drag) return; // redrawn when the drag ends
    const focusedId = (document.activeElement as HTMLElement | null)?.closest?.(".tab")?.getAttribute("data-id");
    this.list.replaceChildren(...tabs.map(tab => this.tabEl(tab)));
    this.fitTabs();
    if (focusedId) this.list.querySelector<HTMLElement>(`.tab[data-id="${CSS.escape(focusedId)}"]`)?.focus();
  }

  /**
   * Narrow tabs keep their room for the name (`narrow`: the close button only
   * on the active tab and under the pointer), and the active one is scrolled
   * into full view.
   */
  private fitTabs(): void {
    // Measured without the class (it makes the tabs smaller): narrow when the
    // tabs do not fit at their natural width.
    this.list.classList.remove("narrow");
    this.list.classList.toggle("narrow", this.list.scrollWidth > this.list.clientWidth + 1);
    this.revealActive();
  }

  /** Scrolls the bar so the active tab is in full view. */
  private revealActive(): void {
    const a = this.list.querySelector<HTMLElement>(".tab.active");
    if (!a) return;
    const l = this.list;
    if (a.offsetLeft < l.scrollLeft) l.scrollLeft = a.offsetLeft;
    else if (a.offsetLeft + a.offsetWidth > l.scrollLeft + l.clientWidth) l.scrollLeft = a.offsetLeft + a.offsetWidth - l.clientWidth;
  }

  private tabEl(tab: TabView): HTMLElement {
    const [name, folder] = splitPath(tab.path);
    const el = document.createElement("div");
    el.className = "tab";
    el.classList.toggle("active", tab.active);
    el.classList.toggle("shown", tab.shown);
    el.classList.toggle("dirty", tab.dirty);
    el.dataset.id = tab.id;
    el.setAttribute("role", "tab");
    el.setAttribute("aria-selected", String(tab.active));
    el.tabIndex = tab.active ? 0 : -1;
    el.title = tab.dirty ? `${tab.path}\n${this.t.tabUnsaved ?? "Unsaved changes"}` : tab.path;
    el.setAttribute("aria-label", tab.dirty ? `${name}, ${this.t.tabUnsaved ?? "Unsaved changes"}` : name);
    if (folder) el.dataset.folder = folder;

    const label = document.createElement("span");
    label.className = "tab-name";
    label.textContent = name;
    const close = document.createElement("button");
    close.type = "button";
    close.className = "tab-close";
    close.tabIndex = -1;
    const closeLabel = `${this.t.tabClose ?? "Close tab"} (Ctrl+W)`;
    close.title = closeLabel;
    close.setAttribute("aria-label", closeLabel);
    close.innerHTML = `<span class="tab-dot" aria-hidden="true"></span>${CLOSE_ICON}`;
    close.addEventListener("click", (e) => { e.stopPropagation(); this.h.close(tab.id); });
    close.addEventListener("pointerdown", (e) => e.stopPropagation());
    el.append(label, close);

    el.addEventListener("pointerdown", (e) => this.onPointerDown(e, tab.id, el));
    el.addEventListener("auxclick", (e) => {
      if (e.button === 1) { e.preventDefault(); this.h.close(tab.id); }
    });
    // Middle button must not start the auto-scroll cursor.
    el.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.showMenu(tab.id, e.clientX, e.clientY);
    });
    return el;
  }

  // ── Keyboard: arrows move along the tabs, Enter/Space shows, Delete closes ──

  private onKey(e: KeyboardEvent): void {
    const el = (e.target as HTMLElement).closest<HTMLElement>(".tab");
    if (!el) return;
    const tabs = [...this.list.querySelectorAll<HTMLElement>(".tab")];
    const i = tabs.indexOf(el);
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      const next = tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
      next?.focus();
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      this.h.activate(el.dataset.id!);
    } else if (e.key === "Delete") {
      e.preventDefault();
      this.h.close(el.dataset.id!);
    } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      this.showMenu(el.dataset.id!, r.left, r.bottom);
    }
  }

  // ── Context menu ────────────────────────────────────────────────────────────

  private showMenu(id: string, x: number, y: number): void {
    const t = this.t;
    const items: Array<[string, () => void, boolean]> = [
      [t.tabClose ?? "Close tab", () => this.h.close(id), true],
      [t.tabCloseOthers ?? "Close other tabs", () => this.h.closeOthers(id), this.tabs.length > 1],
      [t.tabOpenRight ?? "Open on the right", () => this.h.splitRight(id), this.tabs.length > 1],
      [t.tabMoveToWindow ?? "Move to a new window", () => this.h.detach(id, 0, 0, true), true],
      [t.toastShowInFolder ?? "Show in folder", () => this.h.showInFolder(id), true],
    ];
    this.menu.replaceChildren(...items.map(([label, run, enabled]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "menu-item";
      b.setAttribute("role", "menuitem");
      b.textContent = label;
      b.disabled = !enabled;
      b.addEventListener("click", () => { this.hideMenu(); run(); });
      return b;
    }));
    this.menu.classList.remove("hidden");
    const r = this.menu.getBoundingClientRect();
    this.menu.style.left = `${Math.min(x, window.innerWidth - r.width - 8)}px`;
    this.menu.style.top = `${Math.min(y, window.innerHeight - r.height - 8)}px`;
    this.menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    this.menu.onkeydown = (e) => {
      const buttons = [...this.menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
      const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.hideMenu(); this.focusTab(id); }
      else if (e.key === "ArrowDown") { e.preventDefault(); buttons[(i + 1) % buttons.length]?.focus(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); buttons[(i - 1 + buttons.length) % buttons.length]?.focus(); }
    };
  }

  private hideMenu(): void {
    this.menu.classList.add("hidden");
  }

  isMenuOpen(): boolean {
    return !this.menu.classList.contains("hidden");
  }

  private focusTab(id: string): void {
    this.list.querySelector<HTMLElement>(`.tab[data-id="${CSS.escape(id)}"]`)?.focus();
  }

  // ── Dragging ────────────────────────────────────────────────────────────────

  private onPointerDown(e: PointerEvent, id: string, el: HTMLElement): void {
    if (e.button !== 0) return;
    this.h.activate(id);
    this.drag = {
      id, el, startX: e.clientX, startY: e.clientY,
      moved: false, pointerId: e.pointerId, action: { kind: "none" },
    };
    // Captured: moves and the release still arrive outside the window.
    el.setPointerCapture(e.pointerId);
    el.addEventListener("pointermove", this.onPointerMove);
    el.addEventListener("pointerup", this.onPointerUp);
    el.addEventListener("pointercancel", this.onPointerCancel);
  }

  private onPointerMove = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 6) return;
    d.moved = true;
    d.el.classList.add("dragging");
    document.body.classList.add("tab-dragging");
    d.action = this.actionAt(e.clientX, e.clientY, d.id);
    const dx = e.clientX - d.startX;
    // Along the bar the tab follows the pointer (kept inside the bar); out of
    // it, it floats with the pointer.
    if (d.action.kind === "move") {
      const left = d.el.offsetLeft - this.list.scrollLeft;
      const min = -left;
      const max = this.list.clientWidth - left - d.el.offsetWidth;
      d.el.style.transform = `translateX(${Math.max(min, Math.min(dx, max))}px)`;
    } else {
      d.el.style.transform = `translate(${dx}px, ${e.clientY - d.startY}px)`;
    }
    d.el.classList.toggle("detaching", d.action.kind === "detach");
    this.onSplitHint?.(d.action.kind === "split");
    this.list.querySelectorAll(".tab.insert-before, .tab.insert-after").forEach(t => t.classList.remove("insert-before", "insert-after"));
    if (d.action.kind === "move") {
      const others = [...this.list.querySelectorAll<HTMLElement>(".tab")].filter(t => t !== d.el);
      const ref = others[d.action.index];
      if (ref) ref.classList.add("insert-before");
      else others[others.length - 1]?.classList.add("insert-after");
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d) return;
    const action = d.moved ? this.actionAt(e.clientX, e.clientY, d.id) : { kind: "none" as const };
    this.endDrag();
    switch (action.kind) {
      case "move": this.h.move(d.id, action.index); break;
      case "split": this.h.splitRight(d.id); break;
      case "detach": {
        const dpr = window.devicePixelRatio || 1;
        this.h.detach(d.id, e.screenX * dpr, e.screenY * dpr, false);
        break;
      }
    }
  };

  private onPointerCancel = (): void => this.endDrag();

  private endDrag(): void {
    const d = this.drag;
    if (!d) return;
    d.el.removeEventListener("pointermove", this.onPointerMove);
    d.el.removeEventListener("pointerup", this.onPointerUp);
    d.el.removeEventListener("pointercancel", this.onPointerCancel);
    if (d.el.hasPointerCapture(d.pointerId)) d.el.releasePointerCapture(d.pointerId);
    document.body.classList.remove("tab-dragging");
    this.onSplitHint?.(false);
    this.drag = null;
    this.render(this.tabs);
  }

  private actionAt(x: number, y: number, id: string): DropAction {
    const bar = this.root.getBoundingClientRect();
    const others = [...this.list.querySelectorAll<HTMLElement>(".tab")]
      .filter(t => t.dataset.id !== id)
      .map(t => { const r = t.getBoundingClientRect(); return r.left + r.width / 2; });
    return dropAction(x, y, bar, { width: window.innerWidth, height: window.innerHeight }, this.splitZone(), others);
  }
}
