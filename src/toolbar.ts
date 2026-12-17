// Title-bar menus and the context bar (direction C).
//
// Menus: File, Edit, View, Pages, built from MENUS (menus.ts) into the title
// bar, with the same entries, shortcut hints and keyboard handling as before,
// plus menubar ARIA roles.
// Context bar: page navigation, zoom, fit, rotate, undo/redo, Save as… and
// Save in read mode; in annotate mode, the tools (with an explicit Select),
// colour presets, the text or shape style controls, Done and Save.

import {
  defaultToolState,
  hexToRgb,
  rgbToHex,
  type ActiveToolState,
  type InkTool,
  type MarkupStyle,
  type RgbColor,
  type TextAlignmentValue,
  type ToolKind,
  CSS_UNITS,
} from "./models";
import type { Translations } from "./i18n";
import { MENUS, type ToolbarEvent } from "./menus";
import { RIDER_EN } from "./i18n-rider";
import { MARKUP_EN } from "./i18n-markup";
import { INK_EN } from "./i18n-ink";
import { NOTES_EN } from "./i18n-notes";
import { isMarkupTool } from "./text-markup";
import { isInkTool } from "./ink";
import {
  ICON_PAGE_UP, ICON_PAGE_DOWN, ICON_ZOOM_OUT, ICON_ZOOM_IN, ICON_EDITOR_FREE_TEXT,
  ICON_RECT, ICON_CIRCLE, ICON_ALIGN_LEFT, ICON_ALIGN_CENTER, ICON_ALIGN_RIGHT,
  ICON_FIT_WIDTH, ICON_FIT_HEIGHT, ICON_ROTATE_CW,
  ICON_C_UNDO, ICON_C_REDO, ICON_C_SAVE, ICON_C_POINTER, ICON_C_EDIT_TEXT, ICON_C_BOLD, ICON_C_ITALIC,
  ICON_C_UNDERLINE, ICON_C_HIGHLIGHT, ICON_C_MARK_UNDERLINE, ICON_C_STRIKEOUT, ICON_C_DRAW, ICON_C_ERASER, ICON_C_NIB, ICON_C_NOTE, ICON_C_LAYER_UP, ICON_C_LAYER_DOWN, ICON_C_CHECK, ICON_C_STROKE_WIDTH, ICON_C_MORE,
} from "./icons";

export type { ToolbarEvent } from "./menus";
type EventHandler = (e: ToolbarEvent) => void;

/** Colour presets of annotate mode: [hex, translation key of its name]. */
export const COLOR_PRESETS: readonly [string, keyof Translations][] = [
  ["#b3133d", "colorCrimson"],
  ["#000000", "colorBlack"],
  ["#1f6fd1", "colorBlue"],
  ["#1e8a4c", "colorGreen"],
  ["#f2c200", "colorYellow"],
];

export class Toolbar {
  private state: ActiveToolState = defaultToolState();
  private handlers: EventHandler[] = [];

  private menuBarEl: HTMLElement;
  private contextEl: HTMLElement;

  // Menu bar state
  private activeMenuId: string | null = null;
  private dropdowns = new Map<string, HTMLElement>();
  private menuButtons = new Map<string, HTMLButtonElement>();
  private docMenuEntries: HTMLButtonElement[] = [];
  /** Menu entries only for a password-protected document. */
  private protectedMenuEntries: HTMLButtonElement[] = [];
  private loaded = false;
  private protectedDoc = false;

  // Context bar
  private readSection!: HTMLElement;
  private annotateSection!: HTMLElement;
  private isAnnotationMode = false;
  /** In the Edit section (#66): annotate mode with Edit text as its only tool. */
  private isEditMode = false;
  private toolsGroup!: HTMLElement;
  private editGroup!: HTMLElement;
  private pageInput!: HTMLInputElement;
  private pageTotal!: HTMLSpanElement;
  private pageNavSection!: HTMLElement;
  private zoomInput!: HTMLInputElement;
  private fitWidthBtn!: HTMLButtonElement;
  private fitHeightBtn!: HTMLButtonElement;
  private _lastScale = CSS_UNITS;
  private toolBtns: Partial<Record<ToolKind, HTMLButtonElement>> = {};
  private undoBtns: HTMLButtonElement[] = [];
  private redoBtns: HTMLButtonElement[] = [];
  private saveBtns: HTMLButtonElement[] = [];
  private dirty = false;
  private t: Partial<Translations> = {};

  private _i18nText  = new Map<HTMLElement, keyof Translations>();
  private _i18nTitle = new Map<HTMLElement, keyof Translations>();

  // Style controls (annotate mode)
  private colorGroup!: HTMLElement;
  private colorPicker!: HTMLInputElement;
  private presetBtns: HTMLButtonElement[] = [];
  private textStyleSection!: HTMLElement;
  private sizeInput!: HTMLInputElement;
  private boldBtn!: HTMLButtonElement;
  private italicBtn!: HTMLButtonElement;
  private underlineBtn!: HTMLButtonElement;
  private alignBtns: HTMLButtonElement[] = [];
  private shapeStyleSection!: HTMLElement;
  private markupStyleSection!: HTMLElement;
  private markupBtns: HTMLButtonElement[] = [];
  private shapeStrokeInput!: HTMLInputElement;
  private textVisible = false;
  private shapeVisible = false;
  /** The text markup whose colour the colour controls show and set (tool or selected mark). */
  private markupStyle: MarkupStyle | null = null;
  private inkStyleSection!: HTMLElement;
  private inkModeGroup!: HTMLElement;
  /** Switches the Draw tool to its eraser, and back to its pen. */
  private eraserBtn!: HTMLButtonElement;
  private inkWidthGroup!: HTMLElement;
  private inkWidthInput!: HTMLInputElement;
  private nibBtn!: HTMLButtonElement;
  /** What the Draw tool's controls are shown for: its pen, its eraser, a selected drawing (null), or nothing. */
  private inkShown: InkTool | null | undefined = undefined;

  // Narrow windows: what does not fit in the bar goes, step by step, into the
  // "More" (…) panel, or loses its label (see fitBar). Each section (read,
  // annotate) has its own "More" button; they share the panel.
  private moreBtns = new Map<HTMLElement, HTMLButtonElement>();
  private moreBtn: HTMLButtonElement | null = null;
  private morePanel!: HTMLElement;
  /** Controls that can go into the "More" panel, with their section and the step that moves them. */
  private collapsible: { el: HTMLElement; section: HTMLElement; step: number; home: Comment }[] = [];
  private fitQueued = false;

  constructor() {
    this.menuBarEl = document.getElementById("menubar-row")!;
    this.contextEl = document.getElementById("context-toolbar")!;
    this.buildMenuBar();
    this.buildContextToolbar();
    this.setupMenuInteraction();
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => this.queueFit()).observe(this.contextEl);
  }

  on(handler: EventHandler): void {
    this.handlers.push(handler);
  }

  applyTranslations(t: Translations): void {
    this.t = t;
    this._i18nText.forEach((key, el)  => { const v = t[key]; if (typeof v === "string") el.textContent = v; });
    this._i18nTitle.forEach((key, el) => {
      const v = t[key];
      if (typeof v !== "string") return;
      el.title = v;
      // Icon-only controls are named by their tooltip.
      if (!el.textContent?.trim() || el.tagName === "INPUT") el.setAttribute("aria-label", v);
    });
    if (t.annColorPresets) this.colorGroup.setAttribute("aria-label", t.annColorPresets);
    if (t.annMore) this.morePanel?.setAttribute("aria-label", t.annMore);
    COLOR_PRESETS.forEach(([, key], i) => {
      const v = t[key];
      if (typeof v === "string") { this.presetBtns[i].title = v; this.presetBtns[i].setAttribute("aria-label", v); }
    });
    this.renderSave();
    if (this.lastPage) this.updatePageInfo(...this.lastPage);
    this.queueFit();
  }

  private reg(el: HTMLElement, text?: keyof Translations, title?: keyof Translations): void {
    if (text)  this._i18nText.set(el, text);
    if (title) this._i18nTitle.set(el, title);
  }

  private emit(e: ToolbarEvent): void {
    this.handlers.forEach((h) => h(e));
  }

  updateZoom(scale: number): void {
    this._lastScale = scale;
    if (this.zoomInput && document.activeElement !== this.zoomInput) {
      this.zoomInput.value = `${Math.round(scale / CSS_UNITS * 100)}%`;
    }
  }

  updateFitMode(mode: "none" | "fit-width" | "fit-height"): void {
    this.setPressed(this.fitWidthBtn, mode === "fit-width");
    this.setPressed(this.fitHeightBtn, mode === "fit-height");
  }

  private lastPage: [number, number] | null = null;

  updatePageInfo(current: number, total: number): void {
    this.lastPage = [current, total];
    if (this.pageInput) { this.pageInput.value = String(current); this.pageInput.max = String(total); }
    if (this.pageTotal) this.pageTotal.textContent = `/ ${total}`;
    if (this.pageNavSection) {
      this.pageNavSection.style.display = total >= 2 ? "flex" : "none";
      this.queueFit();
    }
    const flag = document.getElementById("page-flag");
    if (flag) {
      const tmpl = this.t.pageFlag ?? "Page {n} of {total}";
      flag.textContent = tmpl.replace("{n}", String(current)).replace("{total}", String(total));
      flag.hidden = total < 1;
    }
  }

  setLoaded(loaded: boolean): void {
    this.contextEl.style.display = loaded ? "flex" : "none";
    if (!loaded) this.closeMore(false);
    this.loaded = loaded;
    this.refreshDocEntries();
  }

  /** The document in front is password-protected (File › Remove password applies). */
  setProtected(protectedDoc: boolean): void {
    this.protectedDoc = protectedDoc;
    this.refreshDocEntries();
  }

  private refreshDocEntries(): void {
    for (const btn of this.docMenuEntries) btn.disabled = !this.loaded;
    for (const btn of this.protectedMenuEntries) btn.disabled = !this.loaded || !this.protectedDoc;
  }

  /** Shows ● on Save while there are unsaved changes. */
  setDirty(dirty: boolean): void {
    this.dirty = dirty;
    this.renderSave();
  }

  setHistoryState(canUndo: boolean, canRedo: boolean): void {
    this.undoBtns.forEach(b => { b.disabled = !canUndo; });
    this.redoBtns.forEach(b => { b.disabled = !canRedo; });
  }

  get annotationMode(): boolean { return this.isAnnotationMode; }
  get editMode(): boolean { return this.isAnnotationMode && this.isEditMode; }

  getStyle(): ActiveToolState {
    return { ...this.state };
  }

  showTextStyles(state: Pick<ActiveToolState, "color" | "fontSize" | "bold" | "italic" | "underline" | "alignment">): void {
    this.state.color     = { ...state.color };
    this.state.fontSize  = state.fontSize;
    this.state.bold      = state.bold;
    this.state.italic    = state.italic;
    this.state.underline = state.underline;
    this.state.alignment = state.alignment;

    this.sizeInput.value = String(state.fontSize);
    this.setPressed(this.boldBtn, state.bold);
    this.setPressed(this.italicBtn, state.italic);
    this.setPressed(this.underlineBtn, state.underline);
    this.alignBtns.forEach(b => this.setPressed(b, b.dataset["align"] === state.alignment));

    // Refit only when the controls shown change: a refit moves them, which
    // would drop the caret of a field being edited in the "More" panel.
    const changed = this.textVisible !== true;
    this.textVisible = true;
    this.textStyleSection.style.display = "flex";
    this.refreshColor();
    if (changed) this.fitBar();
  }

  hideTextStyles(): void {
    // Refit only when the controls shown change: a refit moves them, which
    // would drop the caret of a field being edited in the "More" panel.
    const changed = this.textVisible !== false;
    this.textVisible = false;
    this.textStyleSection.style.display = "none";
    this.refreshColor();
    if (changed) this.fitBar();
  }

  showShapeStyles(state: Pick<ActiveToolState, "color" | "strokeWidth">): void {
    this.state.color       = { ...state.color };
    this.state.strokeWidth = state.strokeWidth;
    this.shapeStrokeInput.value = String(state.strokeWidth);
    // Refit only when the controls shown change: a refit moves them, which
    // would drop the caret of a field being edited in the "More" panel.
    const changed = this.shapeVisible !== true;
    this.shapeVisible = true;
    this.shapeStyleSection.style.display = "flex";
    this.refreshColor();
    if (changed) this.fitBar();
  }

  /**
   * Controls of the text markup tool in hand (its style: highlight,
   * underline, strike through; its colour), or of a selected mark (colour:
   * `withStyles` false).
   */
  showMarkupStyles(style: MarkupStyle, color: RgbColor, withStyles = true): void {
    this.state.markupColors = { ...this.state.markupColors, [style]: { ...color } };
    const display = withStyles ? "flex" : "none";
    const changed = this.markupStyle === null || this.markupStyleSection.style.display !== display;
    this.markupStyle = style;
    this.markupStyleSection.style.display = display;
    for (const b of this.markupBtns) this.setPressed(b, b.dataset["markup"] === style);
    this.refreshColor();
    if (changed) this.fitBar();
  }

  /**
   * Controls of the Draw tool: the eraser, and the pen's colour and width
   * (`mode` "ink"); the eraser only ("eraser"); or the colour and width of a
   * selected drawing (null).
   */
  showInkStyles(state: Pick<ActiveToolState, "color" | "inkWidth" | "inkNib">, mode: InkTool | null): void {
    this.state.color = { ...state.color };
    this.state.inkWidth = state.inkWidth;
    this.state.inkNib = state.inkNib;
    this.inkWidthInput.value = String(state.inkWidth);
    this.setPressed(this.nibBtn, state.inkNib === "calligraphy");
    const changed = this.inkShown !== mode;
    this.inkShown = mode;
    this.inkStyleSection.style.display = "flex";
    this.inkModeGroup.style.display = mode === null ? "none" : "flex";
    this.inkWidthGroup.style.display = mode === "eraser" ? "none" : "flex";
    this.setPressed(this.eraserBtn, mode === "eraser");
    this.refreshColor();
    if (changed) this.fitBar();
  }

  hideInkStyles(): void {
    const changed = this.inkShown !== undefined;
    this.inkShown = undefined;
    this.inkStyleSection.style.display = "none";
    this.refreshColor();
    if (changed) this.fitBar();
  }

  hideMarkupStyles(): void {
    const changed = this.markupStyle !== null;
    this.markupStyle = null;
    this.markupStyleSection.style.display = "none";
    this.refreshColor();
    if (changed) this.fitBar();
  }

  hideShapeStyles(): void {
    // Refit only when the controls shown change: a refit moves them, which
    // would drop the caret of a field being edited in the "More" panel.
    const changed = this.shapeVisible !== false;
    this.shapeVisible = false;
    this.shapeStyleSection.style.display = "none";
    this.refreshColor();
    if (changed) this.fitBar();
  }

  /**
   * Enters or leaves annotate mode (the rail's Read and Annotate tools, Done),
   * or, with `edit`, the Edit section: the same mode (undo, Done, Save) with
   * Edit text as its only tool, the annotation tools hidden.
   */
  setAnnotationMode(on: boolean, edit = false): void {
    edit = on && edit;
    if (on === this.isAnnotationMode && edit === this.isEditMode) return;
    this.isAnnotationMode = on;
    this.isEditMode = edit;
    this.contextEl.dataset["mode"] = !on ? "read" : edit ? "edit" : "annotate";
    this.readSection.style.display = on ? "none" : "flex";
    this.annotateSection.style.display = on ? "flex" : "none";
    this.toolsGroup.style.display = edit ? "none" : "";
    this.editGroup.style.display = edit ? "" : "none";
    if (!on) {
      this.clearActiveTool();
      this.hideTextStyles();
      this.hideShapeStyles();
      this.hideMarkupStyles();
      this.hideInkStyles();
    } else if (edit) {
      this.hideTextStyles();
      this.hideShapeStyles();
      this.hideMarkupStyles();
      this.hideInkStyles();
      this.setActiveTool("editText");
    } else if (this.state.tool === "editText") {
      this.setActiveTool("select");
    } else {
      this.markTool(this.state.tool);
    }
    this.fitBar();
  }

  // ── Small builders ──────────────────────────────────────────────────────────

  private sep(): HTMLElement {
    const d = document.createElement("div");
    d.className = "vsep";
    d.setAttribute("role", "separator");
    d.setAttribute("aria-orientation", "vertical");
    return d;
  }

  private spacer(): HTMLElement {
    const d = document.createElement("div");
    d.className = "ctx-spacer";
    return d;
  }

  private group(cls: string): HTMLElement {
    const d = document.createElement("div");
    d.className = cls;
    return d;
  }

  private iconBtn(icon: string, title: string, ttKey?: keyof Translations): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ib";
    b.innerHTML = icon;
    b.title = title;
    b.setAttribute("aria-label", title);
    this.reg(b, undefined, ttKey);
    return b;
  }

  private textBtn(cls: string, icon: string, label: string, key: keyof Translations): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.innerHTML = icon;
    const span = document.createElement("span");
    span.textContent = label;
    this.reg(span, key);
    b.append(span);
    return b;
  }

  private setPressed(b: HTMLButtonElement, on: boolean): void {
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  }

  // ── Menu Bar ────────────────────────────────────────────────────────────────

  private buildMenuBar(): void {
    this.menuBarEl.setAttribute("role", "menubar");
    for (const menu of MENUS) {
      const wrapper = document.createElement("div");
      wrapper.className = "menu-wrap";

      // Top-level menu button
      const menuBtn = document.createElement("button");
      menuBtn.type = "button";
      menuBtn.className = "menubar-item";
      menuBtn.dataset["menuId"] = menu.id;
      menuBtn.setAttribute("role", "menuitem");
      menuBtn.setAttribute("aria-haspopup", "menu");
      menuBtn.setAttribute("aria-expanded", "false");
      menuBtn.tabIndex = menu === MENUS[0] ? 0 : -1;
      menuBtn.id = `menu-btn-${menu.id}`;
      this.reg(menuBtn, menu.label);
      this.menuButtons.set(menu.id, menuBtn);

      // Dropdown panel (flyout)
      const dropdown = document.createElement("div");
      dropdown.className = "menu-dropdown flyout";
      dropdown.setAttribute("role", "menu");
      dropdown.setAttribute("aria-labelledby", menuBtn.id);

      for (const item of menu.items) {
        if (item === null) {
          const sep = document.createElement("div");
          sep.className = "menu-sep";
          sep.setAttribute("role", "separator");
          dropdown.append(sep);
          continue;
        }

        const entry = document.createElement("button");
        entry.type = "button";
        entry.className = "menu-entry";
        entry.dataset["event"] = item.event.type;
        entry.setAttribute("role", "menuitem");
        entry.tabIndex = -1;

        const icon = document.createElement("span");
        icon.className = "menu-icon";
        icon.setAttribute("aria-hidden", "true");
        if (item.icon) icon.innerHTML = item.icon;

        const labelSpan = document.createElement("span");
        labelSpan.className = "menu-label";
        this.reg(labelSpan, item.label);
        entry.append(icon, labelSpan);

        if (item.shortcut) {
          const shortcutSpan = document.createElement("span");
          shortcutSpan.className = "shortcut";
          shortcutSpan.textContent = item.shortcut;
          entry.setAttribute("aria-keyshortcuts", item.shortcut.replace("−", "-").replace("Ctrl++", "Control+Plus").replace(/Ctrl/g, "Control"));
          entry.append(shortcutSpan);
        }

        const ev = item.event;
        entry.addEventListener("click", () => {
          this.closeAllMenus(false);
          this.emit(ev);
        });

        if (item.requiresProtected) {
          entry.disabled = true; // disabled until a protected document is in front
          this.protectedMenuEntries.push(entry);
        } else if (item.requiresDoc) {
          entry.disabled = true; // disabled until setLoaded(true)
          this.docMenuEntries.push(entry);
        }

        dropdown.append(entry);
      }

      this.dropdowns.set(menu.id, dropdown);
      wrapper.append(menuBtn, dropdown);
      this.menuBarEl.append(wrapper);
    }
  }

  private setupMenuInteraction(): void {
    // Click on menu button: toggle
    this.menuBarEl.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest(".menubar-item") as HTMLButtonElement | null;
      if (!btn) return;
      const id = btn.dataset["menuId"]!;
      if (this.activeMenuId === id) {
        this.closeAllMenus(true);
      } else {
        this.openMenu(id);
      }
    });

    // Hover: switch when another menu is already open
    this.menuBarEl.addEventListener("mouseover", (e) => {
      if (!this.activeMenuId) return;
      const btn = (e.target as HTMLElement).closest(".menubar-item") as HTMLButtonElement | null;
      if (!btn) return;
      const id = btn.dataset["menuId"]!;
      if (id !== this.activeMenuId) {
        this.openMenu(id);
      }
    });

    // Click outside: close
    document.addEventListener("mousedown", (e) => {
      if (!this.activeMenuId) return;
      if (this.menuBarEl.contains(e.target as Node)) return;
      this.closeAllMenus(false);
    });

    // Keys on a closed menu bar: move between menus, open with Down/Enter/Space.
    this.menuBarEl.addEventListener("keydown", (e) => {
      if (this.activeMenuId) return;
      const btn = (e.target as HTMLElement).closest(".menubar-item") as HTMLButtonElement | null;
      if (!btn) return;
      const ids = Array.from(this.menuButtons.keys());
      const i = ids.indexOf(btn.dataset["menuId"]!);
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation(); // not a page turn
        const next = ids[(i + (e.key === "ArrowRight" ? 1 : ids.length - 1)) % ids.length];
        this.focusMenuButton(next);
      } else if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        this.openMenu(ids[i]);
      }
    });

    // Keyboard navigation in an open menu
    document.addEventListener("keydown", (e) => {
      if (!this.activeMenuId) return;

      const dropdown = this.dropdowns.get(this.activeMenuId)!;
      const entries = Array.from(dropdown.querySelectorAll<HTMLButtonElement>(".menu-entry:not(:disabled)"));
      const currentIdx = entries.indexOf(document.activeElement as HTMLButtonElement);

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        this.closeAllMenus(true);
      } else if (e.key === "Tab") {
        this.closeAllMenus(false);
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopImmediatePropagation();
        const next = currentIdx < entries.length - 1 ? currentIdx + 1 : 0;
        entries[next]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopImmediatePropagation();
        const prev = currentIdx > 0 ? currentIdx - 1 : entries.length - 1;
        entries[prev]?.focus();
      } else if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        e.stopImmediatePropagation();
        entries[e.key === "Home" ? 0 : entries.length - 1]?.focus();
      } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopImmediatePropagation();
        const menuIds = Array.from(this.menuButtons.keys());
        const curIdx = menuIds.indexOf(this.activeMenuId!);
        const nextIdx = e.key === "ArrowRight"
          ? (curIdx + 1) % menuIds.length
          : (curIdx - 1 + menuIds.length) % menuIds.length;
        this.openMenu(menuIds[nextIdx]);
      }
    });
  }

  private focusMenuButton(id: string): void {
    for (const [mid, b] of this.menuButtons) b.tabIndex = mid === id ? 0 : -1;
    this.menuButtons.get(id)?.focus();
  }

  private openMenu(id: string): void {
    // Close previous
    if (this.activeMenuId && this.activeMenuId !== id) {
      this.dropdowns.get(this.activeMenuId)?.classList.remove("open");
      const prev = this.menuButtons.get(this.activeMenuId);
      prev?.classList.remove("open");
      prev?.setAttribute("aria-expanded", "false");
    }

    this.activeMenuId = id;
    const dropdown = this.dropdowns.get(id)!;
    const btn = this.menuButtons.get(id)!;
    dropdown.classList.add("open");
    btn.classList.add("open");
    btn.setAttribute("aria-expanded", "true");
    for (const [mid, b] of this.menuButtons) b.tabIndex = mid === id ? 0 : -1;

    // Check if dropdown overflows right edge
    // (shifted just enough to stay whole in a small window)
    requestAnimationFrame(() => {
      dropdown.style.left = "0";
      dropdown.style.right = "auto";
      const rect = dropdown.getBoundingClientRect();
      const margin = 4;
      let shift = 0;
      if (rect.right > window.innerWidth - margin) shift = window.innerWidth - margin - rect.right;
      if (rect.left + shift < margin) shift = margin - rect.left;
      if (shift) dropdown.style.left = `${Math.round(shift)}px`;
    });

    // Focus first enabled entry
    const first = dropdown.querySelector<HTMLButtonElement>(".menu-entry:not(:disabled)");
    first?.focus();
  }

  /** Closes the open menu; with `refocus`, focus goes back to its menu button. */
  private closeAllMenus(refocus: boolean): void {
    if (!this.activeMenuId) return;
    const id = this.activeMenuId;
    this.dropdowns.get(id)?.classList.remove("open");
    const btn = this.menuButtons.get(id);
    btn?.classList.remove("open");
    btn?.setAttribute("aria-expanded", "false");
    this.activeMenuId = null;
    if (refocus) btn?.focus();
  }

  // ── Context bar ─────────────────────────────────────────────────────────────

  private buildContextToolbar(): void {
    const ctx = this.contextEl;
    ctx.setAttribute("role", "toolbar");
    ctx.dataset["mode"] = "read";

    this.readSection = this.group("ctx-section");
    this.annotateSection = this.group("ctx-section");
    this.annotateSection.style.display = "none";
    ctx.append(this.readSection, this.annotateSection);

    this.buildReadSection(this.readSection);
    this.buildAnnotateSection(this.annotateSection);
  }

  private buildReadSection(s: HTMLElement): void {
    // Page navigation
    const prevBtn = this.iconBtn(ICON_PAGE_UP, "Previous page", "ttPagePrev");
    prevBtn.addEventListener("click", () => this.emit({ type: "page-prev" }));

    this.pageInput = document.createElement("input");
    this.pageInput.type = "number";
    this.pageInput.className = "pill-input";
    this.pageInput.value = "1";
    this.pageInput.min = "1";
    this.pageInput.setAttribute("aria-label", "Page number");
    this.reg(this.pageInput, undefined, "ctxPageNumber");
    this.pageInput.addEventListener("change", () => {
      const n = parseInt(this.pageInput.value, 10);
      if (!isNaN(n)) this.emit({ type: "page-goto", page: n });
    });

    this.pageTotal = document.createElement("span");
    this.pageTotal.className = "pill-total";
    this.pageTotal.textContent = "/ –";

    const nextBtn = this.iconBtn(ICON_PAGE_DOWN, "Next page", "ttPageNext");
    nextBtn.addEventListener("click", () => this.emit({ type: "page-next" }));

    const nav = this.group("pill page-nav");
    nav.append(prevBtn, this.pageInput, this.pageTotal, nextBtn);

    this.pageNavSection = this.group("ctx-group");
    this.pageNavSection.style.display = "none";
    this.pageNavSection.append(nav, this.sep());
    s.append(this.pageNavSection);

    // Zoom
    const zoomOut = this.iconBtn(ICON_ZOOM_OUT, "Zoom out (Ctrl+−)", "ttZoomOut");
    zoomOut.addEventListener("click", () => this.emit({ type: "zoom-out" }));

    this.zoomInput = document.createElement("input");
    this.zoomInput.type = "text";
    this.zoomInput.className = "pill-input zoom-input";
    this.zoomInput.value = "100%";
    this.zoomInput.title = "Zoom (free input)";
    this.reg(this.zoomInput, undefined, "ttZoomInput");
    this.zoomInput.addEventListener("focus", () => this.zoomInput.select());
    this.zoomInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        this.commitZoomInput();
        this.zoomInput.blur();
      } else if (e.key === "Escape") {
        this.zoomInput.value = `${Math.round(this._lastScale / CSS_UNITS * 100)}%`;
        this.zoomInput.blur();
      }
    });
    this.zoomInput.addEventListener("blur", () => {
      this.zoomInput.value = `${Math.round(this._lastScale / CSS_UNITS * 100)}%`;
    });

    const zoomIn = this.iconBtn(ICON_ZOOM_IN, "Zoom in (Ctrl++)", "ttZoomIn");
    zoomIn.addEventListener("click", () => this.emit({ type: "zoom-in" }));

    const zoom = this.group("pill zoom");
    zoom.append(zoomOut, this.zoomInput, zoomIn);

    this.fitWidthBtn = this.iconBtn(ICON_FIT_WIDTH, "Fit to width", "ttFitWidth");
    this.fitWidthBtn.setAttribute("aria-pressed", "false");
    this.fitWidthBtn.addEventListener("click", () => this.emit({ type: "fit-width" }));
    this.fitHeightBtn = this.iconBtn(ICON_FIT_HEIGHT, "Fit to height", "ttFitHeight");
    this.fitHeightBtn.setAttribute("aria-pressed", "false");
    this.fitHeightBtn.addEventListener("click", () => this.emit({ type: "fit-height" }));
    const rotateBtn = this.iconBtn(ICON_ROTATE_CW, "Rotate 90° clockwise", "ttRotate");
    rotateBtn.addEventListener("click", () => this.emit({ type: "rotate" }));

    const fit = this.group("ctx-group");
    fit.append(this.fitWidthBtn, this.fitHeightBtn);
    s.append(zoom, fit, rotateBtn);
    this.buildMore(s);
    s.append(this.spacer());
    const history = this.group("ctx-group");
    history.append(...this.historyButtons());
    s.append(history, this.sep());

    const saveAs = this.textBtn("btn ghost", "", "Save As…", "btnSaveAs");
    saveAs.title = "Save PDF as…";
    this.reg(saveAs, undefined, "ttSaveAs");
    saveAs.addEventListener("click", () => this.emit({ type: "save-as" }));
    s.append(saveAs, this.saveButton());
    // The step (fitBar) at which each goes into "More". Rotate, Save As, undo,
    // redo and zoom are also in the title-bar menus and on shortcuts.
    this.collapse(s, rotateBtn, 1);
    this.collapse(s, fit, 2);
    this.collapse(s, saveAs, 3);
    this.collapse(s, history, 4);
    this.collapse(s, zoom, 5);
    this.collapse(s, this.pageNavSection, 6);
  }

  private collapse(section: HTMLElement, el: HTMLElement, step: number): void {
    this.collapsible.push({ el, section, step, home: document.createComment("") });
  }

  private historyButtons(): HTMLButtonElement[] {
    const undo = this.iconBtn(ICON_C_UNDO, "Undo (Ctrl+Z)", "menuUndo");
    undo.addEventListener("click", () => this.emit({ type: "undo" }));
    const redo = this.iconBtn(ICON_C_REDO, "Redo (Ctrl+Y)", "menuRedo");
    redo.addEventListener("click", () => this.emit({ type: "redo" }));
    undo.disabled = true;
    redo.disabled = true;
    this.undoBtns.push(undo);
    this.redoBtns.push(redo);
    return [undo, redo];
  }

  private saveButton(): HTMLButtonElement {
    const b = this.textBtn("btn brand save-btn", ICON_C_SAVE, "Save", "btnSave");
    const dot = document.createElement("span");
    dot.className = "dirty-dot";
    dot.setAttribute("aria-hidden", "true");
    dot.textContent = "●";
    b.append(dot);
    b.title = "Save PDF (Ctrl+S)";
    b.addEventListener("click", () => this.emit({ type: "save" }));
    this.saveBtns.push(b);
    return b;
  }

  private renderSave(): void {
    for (const b of this.saveBtns) {
      b.classList.toggle("dirty", this.dirty);
      const label = this.t.btnSave ?? "Save";
      b.setAttribute("aria-label", this.dirty ? `${label} (${this.t.ctxUnsaved ?? "Unsaved changes"})` : label);
    }
  }

  private buildAnnotateSection(s: HTMLElement): void {
    // Tools: Select, Rectangle, Ellipse, Text
    const tools = this.group("seg tools");
    this.toolsGroup = tools;
    tools.setAttribute("role", "group");
    const defs: [ToolKind, string, string, keyof Translations, (keyof Translations)?][] = [
      ["select",    ICON_C_POINTER,        "Select",         "annSelect"],
      ["rect",      ICON_RECT,             "Rectangle",      "ttRect"],
      ["circle",    ICON_CIRCLE,           "Circle",         "ttCircle"],
      ["text",      ICON_EDITOR_FREE_TEXT, "Text",           "ttText"],
      // Text markup: select text on the page with the tool (or before).
      // Underline and strike through are its styles (see buildMarkupStyleSection).
      ["highlight", ICON_C_HIGHLIGHT,      "Highlight",      "annHighlight",     "annHighlightHint"],
      // Freehand: pen and eraser (see buildInkStyleSection).
      ["ink",       ICON_C_DRAW,           "Draw",           "annDraw",          "annDrawHint"],
      // Sticky notes: click on the page to pin a comment (see notes.ts).
      ["note",      ICON_C_NOTE,           "Note",           "annNote",          "annNoteHint"],
    ];
    const hints: Record<string, string> = { ...MARKUP_EN, ...INK_EN, ...NOTES_EN };
    for (const [kind, icon, label, key, hint] of defs) {
      const b = this.textBtn("seg-btn", icon, label, key);
      if (hint) {
        b.title = hints[hint] ?? label;
        this.reg(b, undefined, hint);
      }
      b.dataset["tool"] = kind;
      b.setAttribute("aria-pressed", "false");
      b.addEventListener("click", (e) => {
        this.setActiveTool(kind);
        // From the keyboard (no pointer: detail 0), there is no spot to click
        // on: the note goes in view, its text box focused (main.ts).
        if (kind === "note" && e.detail === 0) this.emit({ type: "note-place" });
      });
      this.toolBtns[kind] = b;
      tools.append(b);
    }
    // Edit text (#66) changes the page's own text rather than adding to it:
    // the only tool of the Edit section, where the annotation tools are hidden.
    this.editGroup = this.group("seg edit-tools");
    this.editGroup.setAttribute("role", "group");
    this.editGroup.style.display = "none";
    const editText = this.textBtn("seg-btn", ICON_C_EDIT_TEXT, "Edit text", "ttEditText");
    editText.dataset["tool"] = "editText";
    editText.setAttribute("aria-pressed", "false");
    editText.addEventListener("click", () => this.setActiveTool("editText"));
    this.toolBtns["editText"] = editText;
    this.editGroup.append(editText);
    s.append(tools, this.editGroup, this.sep());
    // The narrowest bar has no room left for one more tool (see fitBar).
    this.collapse(s, this.toolBtns["note"]!, 9);

    // Colour: presets and a custom colour (text and shapes share it)
    this.colorGroup = this.group("ctx-group color-group");
    this.colorGroup.setAttribute("role", "group");
    this.colorGroup.setAttribute("aria-label", "Colour");
    for (const [hex, key] of COLOR_PRESETS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "swatch";
      b.style.setProperty("--swatch", hex);
      b.dataset["color"] = hex;
      b.setAttribute("aria-pressed", "false");
      b.title = RIDER_EN[key as keyof typeof RIDER_EN] ?? hex;
      b.setAttribute("aria-label", b.title);
      b.addEventListener("click", () => this.pickColor(hex));
      this.presetBtns.push(b);
      this.colorGroup.append(b);
    }
    this.colorPicker = document.createElement("input");
    this.colorPicker.type = "color";
    this.colorPicker.className = "color-picker";
    this.colorPicker.title = "Custom colour";
    this.reg(this.colorPicker, undefined, "annCustomColor");
    this.colorPicker.addEventListener("input", () => this.pickColor(this.colorPicker.value));
    this.colorGroup.append(this.colorPicker);
    this.colorGroup.style.display = "none";
    s.append(this.colorGroup);

    this.buildTextStyleSection(s);
    this.buildShapeStyleSection(s);
    this.buildMarkupStyleSection(s);
    this.buildInkStyleSection(s);
    this.buildMore(s);
    s.append(this.spacer());

    const [undo] = this.historyButtons();
    const done = this.textBtn("btn", ICON_C_CHECK, "Done", "annDone");
    done.addEventListener("click", () => this.emit({ type: "annotate-done" }));
    s.append(undo, done, this.saveButton());
    // Order in the bar; the step (fitBar) at which each goes into "More".
    this.collapse(s, this.colorGroup, 6);
    // Undo also stays in the Edit menu and on Ctrl+Z.
    this.collapse(s, undo, 8);
  }

  // ── "More" panel (narrow windows) ────────────────────────────────────────────

  private buildMore(s: HTMLElement): void {
    const btn = this.iconBtn(ICON_C_MORE, "More options", "annMore");
    btn.classList.add("ctx-more");
    btn.setAttribute("aria-haspopup", "true");
    btn.setAttribute("aria-expanded", "false");
    btn.setAttribute("aria-controls", "ctx-more-panel");
    btn.hidden = true;
    s.append(btn);
    this.moreBtns.set(s, btn);
    btn.addEventListener("click", () => {
      if (this.morePanel.hidden) this.openMore(); else this.closeMore(true);
    });
    if (this.morePanel) return;

    // In <body>, so that the bar (overflow: hidden) does not clip it.
    this.morePanel = document.createElement("div");
    this.morePanel.className = "ctx-more-panel flyout";
    this.morePanel.id = "ctx-more-panel";
    this.morePanel.setAttribute("role", "group");
    this.morePanel.setAttribute("aria-label", "More options");
    this.morePanel.hidden = true;
    document.body.append(this.morePanel);

    document.addEventListener("mousedown", (e) => {
      if (this.morePanel.hidden) return;
      const t = e.target as Node;
      if (this.morePanel.contains(t) || this.moreBtn?.contains(t)) return;
      this.closeMore(false);
    });
    document.addEventListener("keydown", (e) => {
      if (this.morePanel.hidden || e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.closeMore(true);
    });
    window.addEventListener("resize", () => { if (!this.morePanel.hidden) this.placeMore(); });
  }

  private openMore(): void {
    if (!this.moreBtn) return;
    this.morePanel.hidden = false;
    this.moreBtn.setAttribute("aria-expanded", "true");
    this.placeMore();
    this.morePanel.querySelector<HTMLElement>("button:not(:disabled), input")?.focus();
  }

  private closeMore(refocus: boolean): void {
    if (this.morePanel.hidden) return;
    this.morePanel.hidden = true;
    for (const b of this.moreBtns.values()) b.setAttribute("aria-expanded", "false");
    if (refocus) this.moreBtn?.focus();
  }

  /**
   * Under the "More" button, its right edge on the button's, shifted to stay
   * in the window; above it when there is no room below; scrolling inside
   * when the window is too short for it either way.
   */
  private placeMore(): void {
    if (!this.moreBtn) return;
    const margin = 8;
    const b = this.moreBtn.getBoundingClientRect();
    const p = this.morePanel;
    p.style.left = "0px";
    p.style.top = "0px";
    p.style.maxHeight = "";
    const w = p.offsetWidth;
    let h = p.offsetHeight;
    const left = Math.max(margin, Math.min(b.right - w, window.innerWidth - margin - w));
    const below = window.innerHeight - margin - (b.bottom + 6);
    const above = b.top - 6 - margin;
    let top = b.bottom + 6;
    if (h > below && above > below) {
      h = Math.min(h, above);
      top = b.top - 6 - h;
    } else {
      h = Math.min(h, Math.max(below, 0));
    }
    if (h < p.offsetHeight) p.style.maxHeight = `${Math.max(Math.floor(h), 0)}px`;
    p.style.left = `${Math.round(left)}px`;
    p.style.top = `${Math.round(top)}px`;
  }

  private queueFit(): void {
    if (this.fitQueued) return;
    this.fitQueued = true;
    requestAnimationFrame(() => { this.fitQueued = false; this.fitBar(); });
  }

  /** Whether a section's content is wider than the room it has. */
  private overflows(s: HTMLElement): boolean {
    const kids = Array.from(s.children) as HTMLElement[];
    const shown = kids.filter(k => k.offsetParent !== null);
    const gap = parseFloat(getComputedStyle(s).columnGap) || 0;
    let need = gap * Math.max(0, shown.length - 1);
    for (const k of shown) {
      const cs = getComputedStyle(k);
      const margins = parseFloat(cs.marginLeft) + parseFloat(cs.marginRight);
      need += (k.classList.contains("ctx-spacer") ? parseFloat(cs.minWidth) || 0 : k.getBoundingClientRect().width) + margins;
    }
    return need > s.clientWidth + 0.5;
  }

  /**
   * Fits the shown section of the bar to its width, giving up room in steps
   * until everything left fits (the wide layout is step 0).
   * Annotate mode:
   *   1 layer buttons into "More"     5 font size, line width into "More"
   *   2 text alignment into "More"    6 colours into "More"
   *   3 tighter tools, then tools     7 Done and Save without labels
   *     without labels                8 Undo into "More", no separator,
   *   4 bold, italic, underline,        tighter tools
   *     markup styles                 9 the Note tool into "More"
   * Read mode:
   *   1 rotate into "More"            5 zoom into "More"
   *   2 fit width, fit height         6 page navigation into "More"
   *   3 Save As into "More"           7 Save without its label, no separator
   *   4 undo and redo into "More"
   * Past the last step, the bar scrolls sideways.
   */
  private fitBar(): void {
    if (!this.annotateSection || !this.morePanel || this.contextEl.offsetParent === null) return;
    const bar = this.contextEl;
    const section = this.isAnnotationMode ? this.annotateSection : this.readSection;
    const wasOpen = !this.morePanel.hidden;
    const focused = document.activeElement;
    // Back to the wide layout
    for (const c of this.collapsible) if (c.home.parentNode) c.home.replaceWith(c.el);
    bar.classList.remove("ctx-tight-tools", "ctx-compact-tools", "ctx-compact-actions", "ctx-compact-max", "ctx-scroll");
    for (const b of this.moreBtns.values()) b.hidden = true;
    this.moreBtn = this.moreBtns.get(section) ?? null;

    const annotate = this.isAnnotationMode;
    const MAX = annotate ? 8 : 7;
    const LAST = annotate ? 9 : 7;
    let step = 0;
    while (step < LAST && this.overflows(section)) {
      step++;
      if (annotate && step === 3) {
        // Labels kept while tighter tools are enough.
        bar.classList.add("ctx-tight-tools");
        if (this.overflows(section)) bar.classList.add("ctx-compact-tools");
      }
      if (step === 7) bar.classList.add("ctx-compact-actions");
      if (step === MAX) bar.classList.add("ctx-compact-max");
      const moving = this.collapsible.filter(c => c.section === section && c.step === step && c.el.offsetParent !== null);
      for (const c of moving) c.el.replaceWith(c.home);
      if (this.moreBtn) this.moreBtn.hidden = !this.collapsible.some(c => c.home.parentNode);
    }
    if (this.overflows(section)) bar.classList.add("ctx-scroll");

    // The panel holds the moved controls in bar order.
    const moved = this.collapsible.filter(c => c.home.parentNode)
      .sort((a, b) => a.home.compareDocumentPosition(b.home) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)
      .map(c => c.el);
    this.morePanel.replaceChildren(...moved);
    if (!moved.length) this.closeMore(false);
    else if (wasOpen) this.placeMore();
    if (focused instanceof HTMLElement && focused !== document.activeElement && focused.isConnected) focused.focus();
  }

  private pickColor(hex: string): void {
    if (this.markupStyle) this.state.markupColors = { ...this.state.markupColors, [this.markupStyle]: hexToRgb(hex) };
    else this.state.color = hexToRgb(hex);
    this.refreshColor();
    this.emitStyleChange();
  }

  private refreshColor(): void {
    const visible = this.textVisible || this.shapeVisible || this.markupStyle !== null
      || (this.inkShown !== undefined && this.inkShown !== "eraser");
    this.colorGroup.style.display = visible ? "flex" : "none";
    const shown = this.markupStyle ? this.state.markupColors[this.markupStyle] : this.state.color;
    const hex = rgbToHex(shown).toLowerCase();
    this.colorPicker.value = hex;
    for (const b of this.presetBtns) this.setPressed(b, b.dataset["color"] === hex);
  }

  private buildTextStyleSection(container: HTMLElement): void {
    this.textStyleSection = this.group("ctx-group");
    this.textStyleSection.style.display = "none";

    // Font size
    this.sizeInput = document.createElement("input");
    this.sizeInput.type = "number";
    this.sizeInput.className = "field-input size-input";
    this.sizeInput.title = "Font size";
    this.reg(this.sizeInput, undefined, "annFontSize");
    this.sizeInput.value = String(this.state.fontSize);
    this.sizeInput.min = "6";
    this.sizeInput.max = "72";
    this.sizeInput.addEventListener("change", () => {
      const n = parseInt(this.sizeInput.value, 10);
      if (!isNaN(n) && n > 0) { this.state.fontSize = n; this.emitStyleChange(); }
    });

    // Bold / Italic / Underline
    this.boldBtn      = this.iconBtn(ICON_C_BOLD,      "Bold",      "ttBold");
    this.italicBtn    = this.iconBtn(ICON_C_ITALIC,    "Italic",    "ttItalic");
    this.underlineBtn = this.iconBtn(ICON_C_UNDERLINE, "Underline", "ttUnderline");
    ([
      [this.boldBtn,      "bold"]      as const,
      [this.italicBtn,    "italic"]    as const,
      [this.underlineBtn, "underline"] as const,
    ] as const).forEach(([b, key]) => {
      this.setPressed(b, false);
      b.addEventListener("click", () => {
        (this.state[key] as boolean) = !this.state[key];
        this.setPressed(b, this.state[key] as boolean);
        this.emitStyleChange();
      });
    });

    // Alignment
    const alignDefs: [TextAlignmentValue, string, string, keyof Translations][] = [
      ["left",   ICON_ALIGN_LEFT,   "Align left",   "ttAlignLeft"],
      ["center", ICON_ALIGN_CENTER, "Align center", "ttAlignCenter"],
      ["right",  ICON_ALIGN_RIGHT,  "Align right",  "ttAlignRight"],
    ];
    this.alignBtns = alignDefs.map(([val, icon, title, ttKey]) => {
      const b = this.iconBtn(icon, title, ttKey);
      b.dataset["align"] = val;
      this.setPressed(b, val === "left");
      b.addEventListener("click", () => {
        this.state.alignment = val;
        this.alignBtns.forEach(ab => this.setPressed(ab, ab === b));
        this.emitStyleChange();
      });
      return b;
    });

    const fmt = this.group("ctx-group");
    fmt.append(this.boldBtn, this.italicBtn, this.underlineBtn);
    const align = this.group("ctx-group");
    align.append(...this.alignBtns);
    const layers = this.group("ctx-group");
    layers.append(...this.layerButtons());
    this.textStyleSection.append(this.sizeInput, fmt, align, layers);
    container.append(this.textStyleSection);
    this.collapse(this.annotateSection, this.sizeInput, 5);
    this.collapse(this.annotateSection, fmt, 4);
    this.collapse(this.annotateSection, align, 2);
    this.collapse(this.annotateSection, layers, 1);
  }

  private layerButtons(): HTMLButtonElement[] {
    const frontBtn = this.iconBtn(ICON_C_LAYER_UP,   "Bring to front", "ttBringFront");
    const backBtn  = this.iconBtn(ICON_C_LAYER_DOWN, "Send to back",   "ttSendBack");
    frontBtn.addEventListener("click", () => this.emit({ type: "layer-change", dir: "front" }));
    backBtn.addEventListener ("click", () => this.emit({ type: "layer-change", dir: "back"  }));
    return [frontBtn, backBtn];
  }

  private buildShapeStyleSection(container: HTMLElement): void {
    this.shapeStyleSection = this.group("ctx-group");
    this.shapeStyleSection.style.display = "none";

    const strokeIcon = document.createElement("span");
    strokeIcon.className = "field-icon";
    strokeIcon.setAttribute("aria-hidden", "true");
    strokeIcon.innerHTML = ICON_C_STROKE_WIDTH;

    this.shapeStrokeInput = document.createElement("input");
    this.shapeStrokeInput.type = "number";
    this.shapeStrokeInput.className = "field-input size-input";
    this.shapeStrokeInput.title = "Line width";
    this.reg(this.shapeStrokeInput, undefined, "annStrokeWidth");
    this.shapeStrokeInput.value = String(this.state.strokeWidth);
    this.shapeStrokeInput.min = "0.5";
    this.shapeStrokeInput.max = "20";
    this.shapeStrokeInput.step = "0.5";
    this.shapeStrokeInput.addEventListener("change", () => {
      const sw = parseFloat(this.shapeStrokeInput.value);
      if (!isNaN(sw) && sw > 0) { this.state.strokeWidth = sw; this.emitStyleChange(); }
    });

    const stroke = this.group("ctx-group");
    stroke.append(strokeIcon, this.shapeStrokeInput);
    const layers = this.group("ctx-group");
    layers.append(...this.layerButtons());
    this.shapeStyleSection.append(stroke, layers);
    container.append(this.shapeStyleSection);
    this.collapse(this.annotateSection, stroke, 5);
    this.collapse(this.annotateSection, layers, 1);
  }

  /** Highlight, underline or strike through: the styles of the Highlight tool. */
  private buildMarkupStyleSection(container: HTMLElement): void {
    this.markupStyleSection = this.group("ctx-group");
    this.markupStyleSection.setAttribute("role", "group");
    this.markupStyleSection.style.display = "none";
    const defs: [MarkupStyle, string, string, keyof Translations][] = [
      ["highlight", ICON_C_HIGHLIGHT,      "Highlight",      "annHighlight"],
      ["underline", ICON_C_MARK_UNDERLINE, "Underline",      "annUnderlineText"],
      ["strikeout", ICON_C_STRIKEOUT,      "Strike through", "annStrikeout"],
    ];
    this.markupBtns = defs.map(([style, icon, label, key]) => {
      const b = this.iconBtn(icon, label, key);
      b.dataset["markup"] = style;
      this.setPressed(b, false);
      b.addEventListener("click", () => this.setActiveTool(style));
      return b;
    });
    this.markupStyleSection.append(...this.markupBtns);
    container.append(this.markupStyleSection);
    this.collapse(this.annotateSection, this.markupStyleSection, 4);
  }

  /**
   * The Draw tool's eraser (pressed: erasing; pressed again: the pen back;
   * the Draw tool itself is the pen), the pen's width and its nib.
   */
  private buildInkStyleSection(container: HTMLElement): void {
    this.inkStyleSection = this.group("ctx-group");
    this.inkStyleSection.style.display = "none";
    this.inkModeGroup = this.group("ctx-group");
    this.eraserBtn = this.iconBtn(ICON_C_ERASER, INK_EN.annEraser, "annEraser");
    this.eraserBtn.dataset["ink"] = "eraser";
    this.setPressed(this.eraserBtn, false);
    this.eraserBtn.addEventListener("click", () => this.setActiveTool(this.state.tool === "eraser" ? "ink" : "eraser"));
    this.inkModeGroup.append(this.eraserBtn);

    this.inkWidthInput = document.createElement("input");
    this.inkWidthInput.type = "number";
    this.inkWidthInput.className = "field-input size-input";
    this.inkWidthInput.dataset["inkWidth"] = "";
    this.inkWidthInput.title = INK_EN.annPenWidth;
    this.inkWidthInput.setAttribute("aria-label", INK_EN.annPenWidth);
    this.reg(this.inkWidthInput, undefined, "annPenWidth");
    this.inkWidthInput.value = String(this.state.inkWidth);
    this.inkWidthInput.min = "0.5";
    this.inkWidthInput.max = "20";
    this.inkWidthInput.step = "0.5";
    this.inkWidthInput.addEventListener("change", () => {
      const w = parseFloat(this.inkWidthInput.value);
      if (!isNaN(w) && w > 0) { this.state.inkWidth = w; this.emitStyleChange(); }
    });
    // The signature's calligraphy nib instead of the round tip.
    this.nibBtn = this.iconBtn(ICON_C_NIB, INK_EN.annNibCalligraphy, "annNibCalligraphy");
    this.nibBtn.dataset["inkNib"] = "";
    this.setPressed(this.nibBtn, this.state.inkNib === "calligraphy");
    this.nibBtn.addEventListener("click", () => {
      this.state.inkNib = this.state.inkNib === "calligraphy" ? "round" : "calligraphy";
      this.setPressed(this.nibBtn, this.state.inkNib === "calligraphy");
      this.emitStyleChange();
    });
    // The nib before the width, where the shapes show a width icon: the pen
    // and its width (the bar has no room for both at 1280 px).
    this.inkWidthGroup = this.group("ctx-group");
    this.inkWidthGroup.append(this.nibBtn, this.inkWidthInput);

    this.inkStyleSection.append(this.inkModeGroup, this.inkWidthGroup);
    container.append(this.inkStyleSection);
    this.collapse(this.annotateSection, this.inkModeGroup, 4);
    this.collapse(this.annotateSection, this.inkWidthGroup, 5);
  }

  // ── Shared logic ────────────────────────────────────────────────────────────

  private commitZoomInput(): void {
    const raw = this.zoomInput.value.replace("%", "").trim();
    const pct = parseFloat(raw);
    if (!isNaN(pct) && pct >= 10 && pct <= 500) {
      const scale = Math.round(pct) / 100 * CSS_UNITS;
      this._lastScale = scale;
      this.zoomInput.value = `${Math.round(scale / CSS_UNITS * 100)}%`;
      this.emit({ type: "zoom-set", scale });
    }
  }

  private emitStyleChange(): void {
    this.emit({ type: "style-change", style: this.getStyle() });
  }

  private markTool(tool: ToolKind): void {
    for (const [kind, btn] of Object.entries(this.toolBtns) as [ToolKind, HTMLButtonElement][]) {
      // The Highlight tool is in hand whatever its style, the Draw tool with its pen or its eraser.
      this.setPressed(btn, kind === tool || (kind === "highlight" && isMarkupTool(tool)) || (kind === "ink" && isInkTool(tool)));
    }
    for (const b of this.markupBtns) this.setPressed(b, b.dataset["markup"] === tool);
    if (this.eraserBtn) this.setPressed(this.eraserBtn, tool === "eraser");
  }

  private setActiveTool(tool: ToolKind): void {
    this.state.tool = tool;
    this.markTool(tool);
    this.emit({ type: "tool-change", tool });
  }

  clearActiveTool(): void {
    this.state.tool = "select";
    this.markTool("select");
    this.emit({ type: "tool-change", tool: "select" });
  }
}
