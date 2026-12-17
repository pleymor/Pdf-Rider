import type { PDFDocumentProxy } from "pdfjs-dist";
import { fill, plural, type Translations } from "./i18n";
import type { PageOperation, PagePlacement } from "./tauri-bridge";
import { ICON_DELETE, ICON_ROTATE_CW, ICON_C_CHECK, ICON_C_UNDO, ICON_C_FILE_PDF, ICON_C_PLUS } from "./icons";
import { RIDER_EN } from "./i18n-rider";
import { REORDER_EN } from "./i18n-reorder";
import { INSERT_EN } from "./i18n-insert";
import { moveBlock, dropStart, movedItems } from "./page-order";
import { parseRanges } from "./split-modal";
import { Sheet } from "./sheet";

interface PageState {
  /** Names its thumbnail (page numbers repeat once pages of other files come in). */
  id: number;
  /** Its number in its file; 0 for a blank page. */
  page: number;
  rotation: number;
  deleted: boolean;
  /** Moved by the user (names it, rather than its neighbour, in the pending changes). */
  moved?: boolean;
  /** Inserted from `sources[source]`. */
  source?: number;
  /** Inserted blank, of this size in points. */
  blank?: { width: number; height: number };
}

/** A PDF whose pages may be inserted: read by the app (its unlocked copy when protected). */
export interface InsertSource {
  /** The file to read the pages from. */
  path: string;
  /** Its name, as the user knows it. */
  name: string;
  pageCount: number;
  /** For its thumbnails and page sizes. */
  doc: PDFDocumentProxy;
  /** Lets go of `doc` (and anything the app opened for it). */
  close?: () => void;
}

/** The pages to write when some were inserted: in order, from the document, `sources`, or blank. */
export interface PagePlacements {
  pages: PagePlacement[];
  sources: string[];
}

/** `operations`: the document's own pages; `placement`, when pages were inserted, the whole result. */
type ConfirmHandler = (operations: PageOperation[], placement?: PagePlacements) => void;

/** A press on a thumbnail, which becomes a drag once the mouse travels. */
interface Press {
  card: HTMLElement;
  x: number;
  y: number;
  /** Pressed on a page of a multi-page selection: a click (no drag) selects that page alone. */
  keepGroup: boolean;
  dragging: boolean;
  /** Where the pages would land: in front of the thumbnail at this index (cards.length: at the end). */
  slot: number | null;
}

/** Mouse travel (px) that turns a press into a drag. */
const DRAG_THRESHOLD = 6;

const RENDER_WIDTH_CSS = 800;
const THUMB_WIDTH_MIN = 120;
const THUMB_WIDTH_MAX = 800;
const THUMB_WIDTH_DEFAULT = 220;
const THUMB_WIDTH_STORAGE_KEY = "pdf-rider:page-manager-thumb-width";

/**
 * Manage pages (direction C): a page of the work area, not a dialog. A bar
 * acts on the selected pages (Rotate, Delete, Undo) next to the thumbnail
 * size; thumbnails show a check badge when selected and a tag when rotated or
 * deleted (never colour alone), and are dragged, or moved with Ctrl+arrow
 * keys, to a new place; a footer lists the pending changes with Discard and
 * Apply changes.
 */
export class PageManagerModal {
  private selCount!: HTMLElement;
  private barRotate!: HTMLButtonElement;
  private barDelete!: HTMLButtonElement;
  private barUndo!: HTMLButtonElement;
  private barInsert!: HTMLButtonElement;
  private barBlank!: HTMLButtonElement;
  private pdfDoc: PDFDocumentProxy | null = null;
  /** Files pages were taken from (until Manage pages closes). */
  private sources: InsertSource[] = [];
  /** Every thumbnail made since Manage pages opened, so that Undo and Redo find them again. */
  private cardById = new Map<number, HTMLElement>();
  private nextId = 1;
  private insertRequestHandlers: (() => void)[] = [];
  private insertSheet!: Sheet;
  /** The file the insert sheet asks about, and how to answer. */
  private choice: { source: InsertSource; resolve: (inserted: boolean) => void } | null = null;
  private live!: HTMLElement;
  private undoStack: PageState[][] = [];
  private redoStack: PageState[][] = [];
  private press: Press | null = null;
  private _pressMove = (e: MouseEvent) => this.handlePressMove(e);
  private _pressUp = (e: MouseEvent) => this.handlePressUp(e);
  private closeHandlers: (() => void)[] = [];
  private backdrop: HTMLElement;
  private container: HTMLElement;
  private grid: HTMLElement;
  private titleEl: HTMLElement;
  private cancelBtn: HTMLButtonElement;
  private applyBtn: HTMLButtonElement;
  private zoomSlider: HTMLInputElement;
  private zoomLabel: HTMLElement;
  private deletedCounter: HTMLElement;
  private pageStates: PageState[] = [];
  private cards: HTMLElement[] = [];
  private selectedIndices = new Set<number>();
  private anchorIndex: number | null = null;
  private focusedIndex: number | null = null;
  private confirmHandlers: ConfirmHandler[] = [];
  private _i18nText = new Map<HTMLElement, keyof Translations>();
  private _i18nTitle = new Map<HTMLElement, keyof Translations>();
  private _i18nAttr: [HTMLElement, string, keyof Translations][] = [];
  private _translations: Translations | null = null;
  private _keydownHandler = (e: KeyboardEvent) => this.handleKeydown(e);

  constructor() {
    const built = this.buildDOM();
    this.backdrop = built.backdrop;
    this.container = built.container;
    this.grid = built.grid;
    this.titleEl = built.titleEl;
    this.cancelBtn = built.cancelBtn;
    this.applyBtn = built.applyBtn;
    this.zoomSlider = built.zoomSlider;
    this.zoomLabel = built.zoomLabel;
    this.deletedCounter = built.deletedCounter;
    const work = document.getElementById("work") ?? document.body;
    work.appendChild(this.backdrop);
    const sheetEl = this.buildInsertSheet();
    work.appendChild(sheetEl);
    this.insertSheet = new Sheet(sheetEl);
    // Esc, Cancel, or another sheet opened over it: nothing inserted.
    this.insertSheet.onClose(() => this.cancelChoice());

    const initialWidth = this.readStoredWidth();
    this.applyThumbnailWidth(initialWidth);
    this.zoomSlider.value = String(initialWidth);
  }

  onConfirm(cb: ConfirmHandler): void {
    this.confirmHandlers.push(cb);
  }

  onClose(cb: () => void): void {
    this.closeHandlers.push(cb);
  }

  isOpen(): boolean {
    return !this.backdrop.classList.contains("hidden");
  }

  /** "Insert pages…" was pressed: the app picks a file and calls `chooseInsertion`. */
  onInsertRequest(cb: () => void): void {
    this.insertRequestHandlers.push(cb);
  }

  /** Pages rotated, marked for deletion, moved or inserted, and not applied yet. */
  hasChanges(): boolean {
    return this.pageStates.some(s => isInserted(s) ? !s.deleted : s.deleted || s.rotation !== 0) || this.movedPages().size > 0;
  }

  applyTranslations(t: Translations): void {
    this._translations = t;
    this._i18nText.forEach((key, el) => {
      const v = t[key];
      if (v !== undefined) el.textContent = v;
    });
    this._i18nTitle.forEach((key, el) => {
      const v = t[key];
      if (v !== undefined) el.title = v;
    });
    for (const [el, attr, key] of this._i18nAttr) {
      const v = t[key];
      if (v !== undefined) el.setAttribute(attr, String(v));
    }
    this.pageStates.forEach((s, i) => this.refreshCardLabel(s, this.cards[i]));
    this.updateDeletedCounter();
    this.refreshSelectionBar();
  }

  async open(pdfDoc: PDFDocumentProxy, pageCount: number): Promise<void> {
    this.pageStates = [];
    this.cards = [];
    this.selectedIndices.clear();
    this.anchorIndex = null;
    this.focusedIndex = null;
    this.undoStack = [];
    this.redoStack = [];
    this.live.textContent = "";
    this.grid.innerHTML = "";
    this.pdfDoc = pdfDoc;
    this.cardById.clear();

    for (let i = 1; i <= pageCount; i++) {
      this.pageStates.push({ id: this.nextId++, page: i, rotation: 0, deleted: false });
    }

    this.backdrop.classList.remove("hidden");
    document.getElementById("app")?.classList.add("page-open");
    document.addEventListener("keydown", this._keydownHandler);

    for (let i = 0; i < pageCount; i++) {
      const state = this.pageStates[i];
      const card = this.createCard(state);
      this.cards.push(card);
      this.grid.appendChild(card);
    }

    this.updateDeleteButtons();
    this.updateDeletedCounter();
    this.refreshSelectionBar();
    this.refreshUndo();
    this.grid.focus();
  }

  close(): void {
    if (!this.isOpen()) return;
    this.endPress();
    this.cancelChoice();
    this.insertSheet.close(false);
    for (const s of this.sources) s.close?.();
    this.sources = [];
    this.cardById.clear();
    this.pdfDoc = null;
    this.undoStack = [];
    this.redoStack = [];
    this.backdrop.classList.add("hidden");
    document.getElementById("app")?.classList.remove("page-open");
    document.removeEventListener("keydown", this._keydownHandler);
    this.grid.innerHTML = "";
    this.cards = [];
    this.pageStates = [];
    this.selectedIndices.clear();
    this.anchorIndex = null;
    this.focusedIndex = null;
    this.closeHandlers.forEach(h => h());
  }

  private buildDOM() {
    const backdrop = document.createElement("section");
    backdrop.className = "pm-page hidden";
    backdrop.setAttribute("aria-labelledby", "pm-title");

    const container = backdrop;

    // Selection bar
    const header = document.createElement("div");
    header.className = "ctxbar pm-bar";
    header.setAttribute("role", "toolbar");

    const titleEl = document.createElement("h2");
    titleEl.id = "pm-title";
    titleEl.className = "sr-only";
    titleEl.textContent = "Manage Pages";
    this._i18nText.set(titleEl, "pmTitle");

    this.selCount = document.createElement("span");
    this.selCount.className = "chip pm-count";
    this.selCount.setAttribute("aria-live", "polite");

    const barButton = (icon: string, label: string, key: keyof Translations, action: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn ghost";
      b.innerHTML = icon;
      const span = document.createElement("span");
      span.textContent = label;
      this._i18nText.set(span, key);
      b.append(span);
      b.addEventListener("click", action);
      return b;
    };
    this.barRotate = barButton(ICON_ROTATE_CW, "Rotate", "menuRotate", () => this.rotateFromKeyboard());
    this.barDelete = barButton(ICON_DELETE, "Delete", "pmDeleteTag", () => this.deleteFromKeyboard());
    this.barUndo = barButton(ICON_C_UNDO, REORDER_EN.pmUndo, "pmUndo", () => this.undo());
    this.barUndo.classList.add("pm-undo");
    this.barUndo.setAttribute("aria-keyshortcuts", "Control+Z");
    this.barUndo.disabled = true;
    this.barInsert = barButton(ICON_C_FILE_PDF, INSERT_EN.pmInsertFile, "pmInsertFile", () => this.insertRequestHandlers.forEach(h => h()));
    this.barInsert.classList.add("pm-insert");
    this.barBlank = barButton(ICON_C_PLUS, INSERT_EN.pmInsertBlank, "pmInsertBlank", () => void this.insertBlank());
    this.barBlank.classList.add("pm-blank-btn");
    this.barBlank.title = INSERT_EN.pmInsertBlankTitle;
    this._i18nTitle.set(this.barBlank, "pmInsertBlankTitle");

    // Said to screen readers after a move ("Page 3 moved to position 1.").
    this.live = document.createElement("span");
    this.live.className = "sr-only pm-live";
    this.live.setAttribute("role", "status");

    const sep = document.createElement("div");
    sep.className = "vsep";
    const spacer = document.createElement("div");
    spacer.className = "ctx-spacer";

    // Thumbnail size
    const zoomGroup = document.createElement("label");
    zoomGroup.className = "page-manager-zoom";

    const zoomLabel = document.createElement("span");
    zoomLabel.className = "page-manager-zoom-label";
    zoomLabel.textContent = "Size";
    this._i18nText.set(zoomLabel, "pmZoom");

    const zoomSlider = document.createElement("input");
    zoomSlider.type = "range";
    zoomSlider.min = String(THUMB_WIDTH_MIN);
    zoomSlider.max = String(THUMB_WIDTH_MAX);
    zoomSlider.step = "10";
    zoomSlider.value = String(THUMB_WIDTH_DEFAULT);
    zoomSlider.className = "page-manager-zoom-slider";
    zoomSlider.addEventListener("input", () => {
      const w = Number(zoomSlider.value);
      this.applyThumbnailWidth(w);
    });
    zoomSlider.addEventListener("change", () => {
      const w = Number(zoomSlider.value);
      this.writeStoredWidth(w);
    });

    zoomGroup.append(zoomLabel, zoomSlider);
    const sep2 = document.createElement("div");
    sep2.className = "vsep";
    header.append(titleEl, this.selCount, sep, this.barRotate, this.barDelete, this.barUndo, sep2, this.barInsert, this.barBlank, spacer, zoomGroup);

    // How to move pages, for screen readers.
    const hint = document.createElement("p");
    hint.id = "pm-move-hint";
    hint.className = "sr-only";
    hint.textContent = REORDER_EN.pmMoveHint;
    this._i18nText.set(hint, "pmMoveHint");

    // Grid
    const grid = document.createElement("div");
    grid.className = "page-manager-grid";
    grid.tabIndex = -1;
    grid.setAttribute("role", "listbox");
    grid.setAttribute("aria-multiselectable", "true");
    grid.setAttribute("aria-labelledby", "pm-title");
    grid.setAttribute("aria-describedby", hint.id);
    grid.addEventListener("mousedown", (e) => {
      if (e.target === grid) {
        this.clearSelection();
      }
    });

    // Footer: pending changes
    const footer = document.createElement("div");
    footer.className = "pm-footer";

    const deletedCounter = document.createElement("p");
    deletedCounter.className = "pm-pending";
    deletedCounter.setAttribute("aria-live", "polite");

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn";
    cancelBtn.textContent = "Discard";
    this._i18nText.set(cancelBtn, "pmDiscard");
    cancelBtn.addEventListener("click", () => this.close());

    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "btn brand";
    applyBtn.innerHTML = ICON_C_CHECK;
    const applyLabel = document.createElement("span");
    applyLabel.textContent = "Apply changes";
    this._i18nText.set(applyLabel, "pmApplyChanges");
    applyBtn.append(applyLabel);
    applyBtn.addEventListener("click", () => this.handleApply());

    footer.append(deletedCounter, cancelBtn, applyBtn);
    container.append(header, hint, this.live, grid, footer);

    container.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const step = 20;
        this.adjustZoom(e.deltaY < 0 ? step : -step);
      },
      { passive: false },
    );

    return {
      backdrop,
      container,
      grid,
      titleEl,
      cancelBtn,
      applyBtn,
      zoomSlider,
      zoomLabel,
      deletedCounter,
    };
  }

  private createCard(state: PageState): HTMLElement {
    const card = document.createElement("div");
    // Thumbnails move: actions look up where the card is now.
    const index = () => this.cards.indexOf(card);
    card.className = "page-thumbnail-card";
    card.tabIndex = 0;
    card.setAttribute("role", "option");
    card.setAttribute("aria-selected", "false");

    const canvasWrapper = document.createElement("div");
    canvasWrapper.className = "page-thumbnail-canvas-wrapper";

    const canvas = document.createElement("canvas");
    canvasWrapper.appendChild(canvas);

    const frame = document.createElement("div");
    frame.className = "pm-frame";
    const badge = document.createElement("span");
    badge.className = "pm-badge";
    badge.setAttribute("aria-hidden", "true");
    badge.innerHTML = ICON_C_CHECK;
    const tag = document.createElement("span");
    tag.className = "pm-tag";
    frame.append(canvasWrapper, badge, tag);

    // Render thumbnail async at high resolution; CSS controls displayed size
    if (state.blank) drawBlank(canvas, state.blank);
    else void this.renderThumbnail(state.page, canvas, this.docOf(state));

    // Selection: clicking on the canvas area selects the card; pressing and
    // moving drags it (with the rest of the selection when it is part of it).
    canvasWrapper.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const i = index();
      const keepGroup = !e.shiftKey && !e.ctrlKey && !e.metaKey
        && this.selectedIndices.has(i) && this.selectedIndices.size > 1;
      if (keepGroup) {
        card.focus();
        this.focusedIndex = i;
      } else {
        this.handleCardClick(i, e);
      }
      this.beginPress(card, e, keepGroup);
    });
    card.addEventListener("focus", () => {
      this.focusedIndex = index();
    });

    // Controls
    const controls = document.createElement("div");
    controls.className = "page-thumbnail-controls";

    const pageNum = document.createElement("span");
    pageNum.className = "page-number";
    pageNum.textContent = state.blank ? "" : String(state.page);

    // Mouse shortcuts on hover, not controls: an option must not contain
    // interactive elements. Keyboard users act on the selection (R, Delete,
    // or the bar), which screen readers reach too.
    const rotateBtn = document.createElement("span");
    rotateBtn.className = "icon-btn";
    rotateBtn.innerHTML = ICON_ROTATE_CW;
    rotateBtn.title = "Rotate page";
    this._i18nTitle.set(rotateBtn, "pmRotatePage");
    rotateBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.rotateTargets(index());
    });

    const deleteBtn = document.createElement("span");
    deleteBtn.className = "icon-btn delete-btn";
    deleteBtn.innerHTML = ICON_DELETE;
    deleteBtn.title = "Delete page";
    this._i18nTitle.set(deleteBtn, "pmDeletePage");
    deleteBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (deleteBtn.classList.contains("disabled")) return;
      this.toggleDeleteTargets(index());
    });

    const actions = document.createElement("span");
    actions.className = "pm-card-actions";
    actions.setAttribute("aria-hidden", "true");
    actions.append(rotateBtn, deleteBtn);
    if (isInserted(state)) {
      // Where the page comes from, in words (not only the thumbnail's look).
      const origin = document.createElement("span");
      origin.className = "pm-origin";
      card.classList.add("inserted");
      controls.append(pageNum, origin, actions);
    } else {
      controls.append(pageNum, actions);
    }
    card.append(frame, controls);
    this.cardById.set(state.id, card);
    this.refreshCardLabel(state, card);

    return card;
  }

  /** The document a page is drawn from. */
  private docOf(state: PageState): PDFDocumentProxy {
    return state.source !== undefined ? this.sources[state.source].doc : this.pdfDoc!;
  }

  /** What screen readers call a thumbnail: "3", "annex.pdf, page 2", "Blank page". */
  private cardName(state: PageState): string {
    const t: Partial<Translations> = this._translations ?? {};
    if (state.blank) return t.pmBlankPage ?? INSERT_EN.pmBlankPage;
    if (state.source !== undefined) {
      return fill(t.pmInsertedOption ?? INSERT_EN.pmInsertedOption, { name: this.sources[state.source].name, n: state.page });
    }
    return String(state.page);
  }

  private refreshCardLabel(state: PageState, card: HTMLElement): void {
    card.setAttribute("aria-label", this.cardName(state));
    const origin = card.querySelector<HTMLElement>(".pm-origin");
    if (origin) {
      const t: Partial<Translations> = this._translations ?? {};
      origin.textContent = state.blank ? (t.pmBlankPage ?? INSERT_EN.pmBlankPage) : this.sources[state.source!].name;
      origin.title = origin.textContent;
    }
  }

  private async renderThumbnail(
    pageNum: number,
    canvas: HTMLCanvasElement,
    pdfDoc: PDFDocumentProxy,
  ): Promise<void> {
    const page = await pdfDoc.getPage(pageNum);
    const dpr = window.devicePixelRatio || 1;
    const baseViewport = page.getViewport({ scale: 1.0 });
    const scale = (RENDER_WIDTH_CSS * dpr) / baseViewport.width;
    const viewport = page.getViewport({ scale });

    canvas.width = viewport.width;
    canvas.height = viewport.height;
    // Aspect ratio for CSS-driven sizing
    canvas.style.aspectRatio = `${viewport.width} / ${viewport.height}`;

    const ctx = canvas.getContext("2d")!;
    await page.render({ canvasContext: ctx, viewport }).promise;
  }

  // ── Sizing ──────────────────────────────────────────────────────────────

  private applyThumbnailWidth(width: number): void {
    const w = Math.max(THUMB_WIDTH_MIN, Math.min(THUMB_WIDTH_MAX, width));
    this.container.style.setProperty("--pm-thumb-width", `${w}px`);
  }

  private adjustZoom(delta: number): void {
    const current = Number(this.zoomSlider.value);
    const next = Math.max(
      THUMB_WIDTH_MIN,
      Math.min(THUMB_WIDTH_MAX, current + delta),
    );
    if (next === current) return;
    this.zoomSlider.value = String(next);
    this.applyThumbnailWidth(next);
    this.writeStoredWidth(next);
  }

  private readStoredWidth(): number {
    try {
      const raw = localStorage.getItem(THUMB_WIDTH_STORAGE_KEY);
      if (!raw) return THUMB_WIDTH_DEFAULT;
      const n = Number(raw);
      if (!Number.isFinite(n)) return THUMB_WIDTH_DEFAULT;
      return Math.max(THUMB_WIDTH_MIN, Math.min(THUMB_WIDTH_MAX, n));
    } catch {
      return THUMB_WIDTH_DEFAULT;
    }
  }

  private writeStoredWidth(width: number): void {
    try {
      localStorage.setItem(THUMB_WIDTH_STORAGE_KEY, String(width));
    } catch {
      /* storage unavailable */
    }
  }

  // ── Selection ───────────────────────────────────────────────────────────

  private handleCardClick(index: number, e: MouseEvent): void {
    const card = this.cards[index];
    card.focus();
    if (e.shiftKey && this.anchorIndex !== null) {
      this.selectRange(this.anchorIndex, index);
    } else if (e.ctrlKey || e.metaKey) {
      this.toggleSelection(index);
      this.anchorIndex = index;
    } else {
      this.setSelection([index]);
      this.anchorIndex = index;
    }
  }

  private setSelection(indices: number[]): void {
    this.selectedIndices.clear();
    for (const i of indices) this.selectedIndices.add(i);
    this.refreshSelectionClasses();
  }

  private toggleSelection(index: number): void {
    if (this.selectedIndices.has(index)) {
      this.selectedIndices.delete(index);
    } else {
      this.selectedIndices.add(index);
    }
    this.refreshSelectionClasses();
  }

  private selectRange(a: number, b: number): void {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    this.selectedIndices.clear();
    for (let i = lo; i <= hi; i++) this.selectedIndices.add(i);
    this.refreshSelectionClasses();
  }

  private selectAll(): void {
    this.selectedIndices.clear();
    for (let i = 0; i < this.cards.length; i++) this.selectedIndices.add(i);
    this.refreshSelectionClasses();
  }

  private clearSelection(): void {
    this.selectedIndices.clear();
    this.anchorIndex = null;
    this.refreshSelectionClasses();
  }

  private refreshSelectionClasses(): void {
    for (let i = 0; i < this.cards.length; i++) {
      this.cards[i].classList.toggle("selected", this.selectedIndices.has(i));
      this.cards[i].setAttribute("aria-selected", String(this.selectedIndices.has(i)));
    }
    this.refreshSelectionBar();
  }

  /** "2 of 6 selected"; Rotate and Delete act on the selection. */
  private refreshSelectionBar(): void {
    const n = this.selectedIndices.size;
    const t = this._translations;
    this.selCount.textContent = fill(t?.pmSelected ?? RIDER_EN.pmSelected, { n, total: this.pageStates.length });
    const targets = this.targetsFromKeyboard();
    this.barRotate.disabled = targets.length === 0;
    const alive = this.pageStates.filter(s => !s.deleted).length;
    const wouldDelete = targets.filter(i => !this.pageStates[i]?.deleted).length;
    this.barDelete.disabled = targets.length === 0 || (wouldDelete > 0 && alive - wouldDelete < 1);
  }

  /** Tag on a thumbnail: "↻ 90°" when rotated, "Delete" when deleted. */
  private refreshCardState(index: number): void {
    const state = this.pageStates[index];
    const card = this.cards[index];
    const tag = card.querySelector<HTMLElement>(".pm-tag")!;
    const t = this._translations;
    if (state.deleted) {
      tag.innerHTML = ICON_DELETE;
      tag.append(t?.pmDeleteTag ?? RIDER_EN.pmDeleteTag);
    } else if (state.rotation) {
      tag.innerHTML = ICON_ROTATE_CW;
      tag.append(`${state.rotation}\u00b0`);
    } else {
      tag.replaceChildren();
    }
    tag.hidden = !state.deleted && !state.rotation;
  }

  /** Returns indices the action should apply to: full selection if `index` is part of it,
   *  otherwise just the single index. */
  private resolveTargets(index: number): number[] {
    if (this.selectedIndices.has(index) && this.selectedIndices.size > 1) {
      return [...this.selectedIndices].sort((a, b) => a - b);
    }
    return [index];
  }

  // ── Actions ─────────────────────────────────────────────────────────────

  private rotateTargets(index: number): void {
    const targets = this.resolveTargets(index);
    if (targets.length === 0) return;
    this.record();
    for (const i of targets) this.rotateOne(i);
  }

  private rotateOne(index: number): void {
    const state = this.pageStates[index];
    state.rotation = (state.rotation + 90) % 360;
    this.showRotation(index);
    this.refreshCardState(index);
    this.updateDeletedCounter();
  }

  /** Turns the thumbnail at `index` to its page's pending rotation. */
  private showRotation(index: number): void {
    const state = this.pageStates[index];
    const wrapper = this.cards[index].querySelector(
      ".page-thumbnail-canvas-wrapper",
    ) as HTMLElement | null;
    if (wrapper) {
      // A quarter turn swaps width and height: scale down so the page stays in its slot.
      const canvas = wrapper.querySelector("canvas");
      const quarter = state.rotation % 180 !== 0;
      const ratio = quarter && canvas && canvas.height > 0 ? Math.min(1, canvas.width / canvas.height) : 1;
      wrapper.style.transform = state.rotation
        ? `rotate(${state.rotation}deg)${ratio < 1 ? ` scale(${ratio.toFixed(3)})` : ""}`
        : "";
    }
  }

  private toggleDeleteTargets(index: number): void {
    const targets = this.resolveTargets(index);
    // Decide direction by the clicked card's current state so the action feels predictable
    const goingToDelete = !this.pageStates[index].deleted;
    const aliveCount = this.pageStates.filter((s) => !s.deleted).length;

    if (goingToDelete) {
      // Block deleting all pages: leave at least one alive
      const wouldDelete = targets.filter((i) => !this.pageStates[i].deleted).length;
      if (aliveCount - wouldDelete < 1) return;
    }

    this.record();
    for (const i of targets) {
      this.pageStates[i].deleted = goingToDelete;
      this.cards[i].classList.toggle("deleted", goingToDelete);
      this.refreshCardState(i);
    }
    this.refreshSelectionBar();
    this.updateDeleteButtons();
    this.updateDeletedCounter();
  }

  // ── Order ───────────────────────────────────────────────────────────────

  /** Pages of the result that were moved (deleted pages left out). */
  private movedPages(): Set<number> {
    // The document's own pages: inserted ones are listed as inserted, not moved.
    const kept = this.pageStates.filter(s => !s.deleted && !isInserted(s));
    return movedItems(kept.map(s => s.page), new Set(kept.filter(s => s.moved).map(s => s.page)));
  }

  /** Moves the selected (or focused) pages by `delta` places: Ctrl+arrow keys. */
  private moveTargetsBy(delta: number): void {
    const targets = this.targetsFromKeyboard();
    if (targets.length === 0) return;
    this.moveTargets(targets, targets[0] + delta);
  }

  /**
   * Moves the pages at `targets` (ascending) as one block starting at
   * position `start`, keeps them selected, the focused one focused, and says
   * where they went. At an end already, says so.
   */
  private moveTargets(targets: number[], start: number, sayEdge = true): void {
    const n = this.pageStates.length;
    const at = Math.max(0, Math.min(n - targets.length, start));
    const t: Partial<Translations> = this._translations ?? {};
    const unchanged = targets.every((i, k) => i === at + k);
    if (unchanged) {
      if (sayEdge) this.announce(start <= targets[0] ? (t.pmAtStart ?? REORDER_EN.pmAtStart) : (t.pmAtEnd ?? REORDER_EN.pmAtEnd));
      return;
    }
    this.record();
    const focusedCard = this.focusedIndex !== null ? this.cards[this.focusedIndex] : null;
    for (const i of targets) this.pageStates[i].moved = true;
    const pages = targets.map(i => this.cardName(this.pageStates[i]));
    this.pageStates = moveBlock(this.pageStates, targets, at);
    this.cards = moveBlock(this.cards, targets, at);
    this.grid.append(...this.cards);
    this.setSelection(targets.map((_, k) => at + k));
    this.anchorIndex = at;
    this.restoreFocus(focusedCard ?? this.cards[at]);
    this.updateDeletedCounter();
    // Positions in the saved document, as the footer gives them: pages marked for deletion do not count.
    const first = this.pageStates.slice(0, at).filter(s => !s.deleted).length + 1;
    const kept = this.pageStates.slice(at, at + pages.length).filter(s => !s.deleted).length;
    const last = first + Math.max(kept, 1) - 1;
    this.announce(pages.length === 1
      ? fill(t.pmMovedOne ?? REORDER_EN.pmMovedOne, { n: pages[0], pos: first })
      : fill(t.pmMovedMany ?? REORDER_EN.pmMovedMany, { list: pages.join(", "), first, last }));
  }

  /** Focus back on `card` after the thumbnails were put in a new order. */
  private restoreFocus(card: HTMLElement): void {
    const i = this.cards.indexOf(card);
    if (i < 0) return;
    this.focusedIndex = i;
    card.focus();
    card.scrollIntoView?.({ block: "nearest" });
  }

  private announce(message: string): void {
    this.live.textContent = message;
  }

  // ── Undo ────────────────────────────────────────────────────────────────

  private snapshot(): PageState[] {
    return this.pageStates.map(s => ({ ...s }));
  }

  /** Called before each change, so that Undo can bring the pages back. */
  private record(): void {
    this.undoStack.push(this.snapshot());
    this.redoStack = [];
    this.refreshUndo();
  }

  private undo(): void {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(this.snapshot());
    this.restore(prev);
  }

  private redo(): void {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(this.snapshot());
    this.restore(next);
  }

  private refreshUndo(): void {
    this.barUndo.disabled = this.undoStack.length === 0;
  }

  /** Puts the pages (order, rotation, deletion) as in `states`; the selection follows its pages. */
  private restore(states: PageState[]): void {
    const selected = new Set([...this.selectedIndices].map(i => this.cards[i]));
    const focusedCard = this.focusedIndex !== null ? this.cards[this.focusedIndex] : null;
    this.pageStates = states.map(s => ({ ...s }));
    // Inserted pages come and go with Undo and Redo.
    this.cards = this.pageStates.map(s => this.cardById.get(s.id)!);
    this.grid.replaceChildren(...this.cards);
    this.cards.forEach((card, i) => {
      card.classList.toggle("deleted", this.pageStates[i].deleted);
      this.showRotation(i);
      this.refreshCardState(i);
    });
    this.setSelection(this.cards.flatMap((c, i) => selected.has(c) ? [i] : []));
    if (focusedCard && this.cards.includes(focusedCard)) this.restoreFocus(focusedCard);
    else if (focusedCard) { this.focusedIndex = null; this.grid.focus(); }
    this.updateDeleteButtons();
    this.updateDeletedCounter();
    this.refreshUndo();
  }

  // ── Drag ────────────────────────────────────────────────────────────────

  private beginPress(card: HTMLElement, e: MouseEvent, keepGroup: boolean): void {
    this.endPress();
    this.press = { card, x: e.clientX, y: e.clientY, keepGroup, dragging: false, slot: null };
    document.addEventListener("mousemove", this._pressMove);
    document.addEventListener("mouseup", this._pressUp);
  }

  /** The pages a drag carries: the selection when the pressed page is part of it. */
  private dragTargets(): number[] {
    if (!this.press) return [];
    const i = this.cards.indexOf(this.press.card);
    return this.selectedIndices.has(i) ? [...this.selectedIndices].sort((a, b) => a - b) : [i];
  }

  private handlePressMove(e: MouseEvent): void {
    const press = this.press;
    if (!press) return;
    // Released outside the window (no mouseup came): the drag is over, nothing moves.
    if ((e.buttons & 1) === 0) {
      this.endPress();
      return;
    }
    if (!press.dragging) {
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < DRAG_THRESHOLD) return;
      press.dragging = true;
      this.backdrop.classList.add("pm-dragging");
      for (const i of this.dragTargets()) this.cards[i].classList.add("drag-source");
    }
    e.preventDefault();
    // Near the top or bottom edge, scroll to reach pages out of view.
    const g = this.grid.getBoundingClientRect();
    const edge = 48;
    if (e.clientY < g.top + edge) this.grid.scrollTop -= 24;
    else if (e.clientY > g.bottom - edge) this.grid.scrollTop += 24;
    this.showDropSlot(this.slotAt(e.clientX, e.clientY));
  }

  /** The slot under the pointer: in front of the nearest thumbnail, or after it past its middle. */
  private slotAt(x: number, y: number): number | null {
    let best = -1;
    let bestDist = Infinity;
    let after = false;
    this.cards.forEach((card, i) => {
      const r = card.getBoundingClientRect();
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      // Rows first: a pointer between two rows belongs to the nearer one.
      const d = dy * 4 + dx;
      if (d < bestDist) {
        bestDist = d;
        best = i;
        after = x > r.left + r.width / 2;
      }
    });
    return best < 0 ? null : best + (after ? 1 : 0);
  }

  /** The insertion mark: a bar in front of (or after) a thumbnail. */
  private showDropSlot(slot: number | null): void {
    if (!this.press) return;
    this.press.slot = slot;
    for (const c of this.cards) c.classList.remove("drop-before", "drop-after");
    if (slot === null) return;
    if (slot < this.cards.length) this.cards[slot].classList.add("drop-before");
    else this.cards[this.cards.length - 1]?.classList.add("drop-after");
  }

  private handlePressUp(e: MouseEvent): void {
    const press = this.press;
    if (!press) return;
    if (press.dragging) {
      e.preventDefault();
      const targets = this.dragTargets();
      const slot = press.slot;
      this.endPress();
      if (slot !== null && targets.length > 0) this.moveTargets(targets, dropStart(targets, slot), false);
      return;
    }
    // A click on a page of the selection, without a drag: that page alone.
    if (press.keepGroup) {
      const i = this.cards.indexOf(press.card);
      this.setSelection([i]);
      this.anchorIndex = i;
    }
    this.endPress();
  }

  /** Ends a press or drag; a drag ended this way (Esc) moves nothing. */
  private endPress(): void {
    document.removeEventListener("mousemove", this._pressMove);
    document.removeEventListener("mouseup", this._pressUp);
    if (!this.press) return;
    this.press = null;
    this.backdrop.classList.remove("pm-dragging");
    for (const c of this.cards) c.classList.remove("drag-source", "drop-before", "drop-after");
  }

  // ── Keyboard ────────────────────────────────────────────────────────────

  private handleKeydown(e: KeyboardEvent): void {
    if (this.backdrop.classList.contains("hidden")) return;
    // A sheet over Manage pages (Insert pages, a password) keeps its keys.
    if ((e.target as HTMLElement | null)?.closest?.(".sheet")) return;

    // Don't intercept while editing form fields (we don't have any here, but be safe)
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") {
      if (e.key === "Escape") {
        e.preventDefault();
        this.close();
      }
      return;
    }

    // Enter and Space on a focused button press that button.
    if (tag === "BUTTON" && (e.key === "Enter" || e.key === " ")) return;

    // Esc during a drag drops nothing and keeps the page open.
    if (e.key === "Escape" && this.press?.dragging) {
      e.preventDefault();
      this.endPress();
      return;
    }

    // Ctrl+arrow keys, Ctrl+Home, Ctrl+End move the selected pages; Ctrl+Z, Ctrl+Y undo and redo.
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      const step: Record<string, () => number> = {
        ArrowLeft: () => -1,
        ArrowRight: () => 1,
        ArrowUp: () => -this.computeRowSize(),
        ArrowDown: () => this.computeRowSize(),
      };
      const k = e.key;
      if (k in step && !e.shiftKey) {
        e.preventDefault();
        this.moveTargetsBy(step[k]());
        return;
      }
      if ((k === "Home" || k === "End") && !e.shiftKey) {
        e.preventDefault();
        const targets = this.targetsFromKeyboard();
        if (targets.length) this.moveTargets(targets, k === "Home" ? 0 : this.pageStates.length);
        return;
      }
      if (k === "z" || k === "Z") {
        e.preventDefault();
        if (e.shiftKey) this.redo(); else this.undo();
        return;
      }
      if (k === "y" || k === "Y") {
        e.preventDefault();
        this.redo();
        return;
      }
    }

    switch (e.key) {
      case "Escape":
        e.preventDefault();
        this.close();
        return;
      case "Enter":
        e.preventDefault();
        this.handleApply();
        return;
      case "Delete":
      case "Backspace":
        e.preventDefault();
        this.deleteFromKeyboard();
        return;
      case "r":
      case "R":
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        this.rotateFromKeyboard();
        return;
      case "a":
      case "A":
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          this.selectAll();
        }
        return;
      case "+":
      case "=":
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          this.adjustZoom(20);
        }
        return;
      case "-":
      case "_":
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          this.adjustZoom(-20);
        }
        return;
      case "ArrowLeft":
        e.preventDefault();
        this.moveFocus(-1, e.shiftKey);
        return;
      case "ArrowRight":
        e.preventDefault();
        this.moveFocus(1, e.shiftKey);
        return;
      case "ArrowUp":
        e.preventDefault();
        this.moveFocus(-this.computeRowSize(), e.shiftKey);
        return;
      case "ArrowDown":
        e.preventDefault();
        this.moveFocus(this.computeRowSize(), e.shiftKey);
        return;
      case "Home":
        e.preventDefault();
        this.focusIndex(0, e.shiftKey);
        return;
      case "End":
        e.preventDefault();
        this.focusIndex(this.cards.length - 1, e.shiftKey);
        return;
    }
  }

  private deleteFromKeyboard(): void {
    const targets = this.targetsFromKeyboard();
    if (targets.length === 0) return;
    // Reuse toggle logic: pick first target as the "clicked" reference
    this.toggleDeleteTargets(targets[0]);
  }

  private rotateFromKeyboard(): void {
    const targets = this.targetsFromKeyboard();
    if (targets.length === 0) return;
    this.record();
    for (const i of targets) this.rotateOne(i);
  }

  private targetsFromKeyboard(): number[] {
    if (this.selectedIndices.size > 0) {
      return [...this.selectedIndices].sort((a, b) => a - b);
    }
    if (this.focusedIndex !== null) return [this.focusedIndex];
    return [];
  }

  private moveFocus(delta: number, extend: boolean): void {
    const base =
      this.focusedIndex ?? (this.cards.length > 0 ? 0 : null);
    if (base === null) return;
    let next = base + delta;
    next = Math.max(0, Math.min(this.cards.length - 1, next));
    this.focusIndex(next, extend);
  }

  private focusIndex(index: number, extend: boolean): void {
    if (index < 0 || index >= this.cards.length) return;
    const card = this.cards[index];
    card.focus();
    this.focusedIndex = index;
    if (extend && this.anchorIndex !== null) {
      this.selectRange(this.anchorIndex, index);
    } else {
      this.setSelection([index]);
      this.anchorIndex = index;
    }
    card.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  private computeRowSize(): number {
    if (this.cards.length < 2) return 1;
    const firstTop = this.cards[0].getBoundingClientRect().top;
    for (let i = 1; i < this.cards.length; i++) {
      if (this.cards[i].getBoundingClientRect().top !== firstTop) {
        return i;
      }
    }
    return this.cards.length;
  }

  // ── Footer counter ──────────────────────────────────────────────────────

  /** "3 changes waiting: page 4 moved to position 1, page 5 rotated, page 6 deleted." */
  private updateDeletedCounter(): void {
    const t: Partial<Translations> = this._translations ?? {};
    const changes: string[] = [];
    // Moves first, at their place in the saved document.
    const moved = this.movedPages();
    const kept = this.pageStates.filter(s => !s.deleted);
    kept.forEach((s, i) => {
      if (!isInserted(s) && moved.has(s.page)) changes.push(fill(t.pmMovedPage ?? REORDER_EN.pmMovedPage, { n: s.page, pos: i + 1 }));
    });
    changes.push(...this.insertedChanges(kept));
    for (const s of this.pageStates) {
      if (isInserted(s)) continue;
      if (s.deleted) changes.push(fill(t.pmDeletedPage ?? RIDER_EN.pmDeletedPage, { n: s.page }));
      else if (s.rotation) changes.push(fill(t.pmRotatedPage ?? RIDER_EN.pmRotatedPage, { n: s.page }));
    }
    this.deletedCounter.replaceChildren();
    if (changes.length === 0) {
      this.deletedCounter.textContent = t.pmNoChangesInsert ?? INSERT_EN.pmNoChangesInsert;
      return;
    }
    const lead = document.createElement("b");
    lead.textContent = plural(t, "pmChangesOne", "pmChangesOther", changes.length);
    this.deletedCounter.append(lead, ` ${changes.join(", ")}.`);
  }

  private updateDeleteButtons(): void {
    const aliveCount = this.pageStates.filter((s) => !s.deleted).length;
    for (let i = 0; i < this.cards.length; i++) {
      const state = this.pageStates[i];
      const deleteBtn = this.cards[i].querySelector<HTMLElement>(".page-thumbnail-controls .delete-btn");
      deleteBtn?.classList.toggle("disabled", !state.deleted && aliveCount <= 1);
    }
  }

  /** "pages 1 to 3 of annex.pdf inserted at positions 5 to 7": runs of pages that follow each other. */
  private insertedChanges(kept: PageState[]): string[] {
    const t: Partial<Translations> = this._translations ?? {};
    const out: string[] = [];
    for (let i = 0; i < kept.length; i++) {
      const s = kept[i];
      if (s.blank) {
        out.push(fill(t.pmInsertedBlank ?? INSERT_EN.pmInsertedBlank, { pos: i + 1 }));
        continue;
      }
      if (s.source === undefined) continue;
      let j = i;
      while (j + 1 < kept.length && kept[j + 1].source === s.source && kept[j + 1].page === kept[j].page + 1) j++;
      const name = this.sources[s.source].name;
      out.push(j === i
        ? fill(t.pmInsertedOne ?? INSERT_EN.pmInsertedOne, { n: s.page, name, pos: i + 1 })
        : fill(t.pmInsertedMany ?? INSERT_EN.pmInsertedMany, { first: s.page, last: kept[j].page, name, from: i + 1, to: j + 1 }));
      i = j;
    }
    return out;
  }

  /**
   * Sends the document's pages, in their new order (the page numbers
   * ascending when none moved), and, when pages were inserted, every page
   * of the result in order.
   */
  private handleApply(): void {
    const own = this.pageStates.filter(s => !isInserted(s));
    const states = this.movedPages().size > 0 ? own : [...own].sort((a, b) => a.page - b.page);
    const operations: PageOperation[] = states.map((s) => ({
      page: s.page,
      rotation: s.rotation,
      delete: s.deleted,
    }));
    const kept = this.pageStates.filter(s => !s.deleted);
    const placement = kept.some(isInserted) ? this.placements(kept) : undefined;
    for (const cb of this.confirmHandlers) cb(operations, placement);
    this.close();
  }

  private placements(kept: PageState[]): PagePlacements {
    const used = [...new Set(kept.flatMap(s => s.source !== undefined && !s.blank ? [s.source] : []))].sort((a, b) => a - b);
    const pages = kept.map((s): PagePlacement => {
      if (s.blank) return { page: 0, rotation: s.rotation, blank: { ...s.blank } };
      if (s.source !== undefined) return { page: s.page, rotation: s.rotation, source: used.indexOf(s.source) };
      return { page: s.page, rotation: s.rotation };
    });
    return { pages, sources: used.map(i => this.sources[i].path) };
  }

  // ── Insert ──────────────────────────────────────────────────────────────

  /**
   * Asks which pages of `source` to insert, and where: before or after a
   * page, by default after the selected (or focused) page, or the last one;
   * `slot` (from a drop, see `slotAtPoint`) puts them in front of that
   * thumbnail instead. Resolves true once inserted, false when cancelled;
   * either way Manage pages looks after `source` from then on.
   */
  chooseInsertion(source: InsertSource, slot?: number | null): Promise<boolean> {
    this.cancelChoice();
    const t: Partial<Translations> = this._translations ?? {};
    const q = <T extends HTMLElement>(sel: string) => this.insertSheet.el.querySelector<T>(sel)!;
    q("#pm-insert-lede").textContent = plural(t, "pmInsertLedeOne", "pmInsertLedeOther", source.pageCount, { name: source.name });
    q<HTMLInputElement>('input[value="all"]').checked = true;
    const range = q<HTMLInputElement>("#pm-insert-range");
    range.value = "";
    range.disabled = true;
    this.setInsertError("");
    const target = q<HTMLSelectElement>("#pm-insert-target");
    target.replaceChildren(...this.pageStates.map((s, i) => {
      const o = document.createElement("option");
      o.value = String(i);
      o.textContent = isInserted(s) ? this.cardName(s) : fill(t.pmPageOption ?? INSERT_EN.pmPageOption, { n: s.page });
      return o;
    }));
    const n = this.cards.length;
    let side = "after";
    let at = n - 1;
    if (slot !== undefined && slot !== null) {
      if (slot < n) { side = "before"; at = Math.max(0, slot); }
    } else {
      const targets = this.targetsFromKeyboard();
      if (targets.length) at = targets[targets.length - 1];
    }
    q<HTMLSelectElement>("#pm-insert-side").value = side;
    target.value = String(at);
    return new Promise((resolve) => {
      this.choice = { source, resolve };
      this.insertSheet.open(q('input[value="all"]'));
    });
  }

  /** The thumbnail slot under a point of the window (a drop): null when not over the thumbnails. */
  slotAtPoint(x: number, y: number): number | null {
    const g = this.grid.getBoundingClientRect();
    if (!this.isOpen() || x < g.left || x > g.right || y < g.top || y > g.bottom) return null;
    return this.slotAt(x, y);
  }

  /** Inserts a blank page after the selected (or focused) page, or at the end, of that page's size as it will be. */
  async insertBlank(): Promise<void> {
    if (!this.isOpen() || this.cards.length === 0) return;
    const targets = this.targetsFromKeyboard();
    const after = targets.length ? targets[targets.length - 1] : this.cards.length - 1;
    const size = await this.pageSize(this.pageStates[after]);
    if (!this.isOpen()) return;
    this.insertStates([{ id: this.nextId++, page: 0, rotation: 0, deleted: false, blank: size }], after + 1);
  }

  /** A page's size in points as it shows, its pending rotation included. */
  private async pageSize(state: PageState): Promise<{ width: number; height: number }> {
    let size = state.blank ? { ...state.blank } : { width: 612, height: 792 };
    if (!state.blank) {
      const vp = (await this.docOf(state).getPage(state.page)).getViewport({ scale: 1 });
      size = { width: round2(vp.width), height: round2(vp.height) };
    }
    return state.rotation % 180 !== 0 ? { width: size.height, height: size.width } : size;
  }

  /** The insert sheet's answer: checks the pages asked for, then inserts them. */
  private confirmChoice(): void {
    const c = this.choice;
    if (!c) return;
    const t: Partial<Translations> = this._translations ?? {};
    const q = <T extends HTMLElement>(sel: string) => this.insertSheet.el.querySelector<T>(sel)!;
    const count = c.source.pageCount;
    let pages: number[] = Array.from({ length: count }, (_, i) => i + 1);
    if (q<HTMLInputElement>('input[value="some"]').checked) {
      const range = q<HTMLInputElement>("#pm-insert-range");
      const ranges = parseRanges(range.value, count);
      if (!ranges || ranges.length === 0) {
        this.setInsertError(fill(t.pmInsertRangeInvalid ?? INSERT_EN.pmInsertRangeInvalid, { n: count }));
        range.focus();
        return;
      }
      const seen = new Set<number>();
      pages = [];
      for (const r of ranges) for (let p = r.start; p <= r.end; p++) if (!seen.has(p)) { seen.add(p); pages.push(p); }
    }
    const target = Number(q<HTMLSelectElement>("#pm-insert-target").value);
    const at = q<HTMLSelectElement>("#pm-insert-side").value === "before" ? target : target + 1;
    this.choice = null;
    this.insertSheet.close(false);
    const source = this.sources.push(c.source) - 1;
    this.insertStates(pages.map(page => ({ id: this.nextId++, page, rotation: 0, deleted: false, source })), at);
    c.resolve(true);
  }

  /** The insert sheet closed without inserting: lets go of the file. */
  private cancelChoice(): void {
    const c = this.choice;
    if (!c) return;
    this.choice = null;
    c.source.close?.();
    c.resolve(false);
  }

  private setInsertError(message: string): void {
    const error = this.insertSheet.el.querySelector<HTMLElement>("#pm-insert-error")!;
    error.textContent = message;
    error.classList.toggle("hidden", !message);
    this.insertSheet.el.querySelector("#pm-insert-range")!.setAttribute("aria-invalid", message ? "true" : "false");
  }

  /** Puts `states` (new pages) at position `at`, selected, and says so. */
  private insertStates(states: PageState[], at: number): void {
    this.record();
    const cards = states.map(s => this.createCard(s));
    this.pageStates.splice(at, 0, ...states);
    this.cards.splice(at, 0, ...cards);
    this.grid.replaceChildren(...this.cards);
    this.setSelection(states.map((_, k) => at + k));
    this.anchorIndex = at;
    this.restoreFocus(cards[0]);
    this.updateDeleteButtons();
    this.updateDeletedCounter();
    const t: Partial<Translations> = this._translations ?? {};
    const from = this.pageStates.slice(0, at).filter(s => !s.deleted).length + 1;
    const first = states[0];
    if (first.blank) {
      this.announce(fill(t.pmBlankSaid ?? INSERT_EN.pmBlankSaid, { pos: from }));
    } else {
      const name = this.sources[first.source!].name;
      this.announce(states.length === 1
        ? fill(t.pmInsertedSaidOne ?? INSERT_EN.pmInsertedSaidOne, { n: first.page, name, pos: from })
        : fill(t.pmInsertedSaidMany ?? INSERT_EN.pmInsertedSaidMany, { count: states.length, name, from, to: from + states.length - 1 }));
    }
  }

  private buildInsertSheet(): HTMLElement {
    const root = document.createElement("div");
    root.id = "pm-insert-sheet";
    root.className = "sheet hidden";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-labelledby", "pm-insert-title");
    root.setAttribute("aria-describedby", "pm-insert-lede");
    root.innerHTML = `
      <header class="sheet-head">
        <h2 id="pm-insert-title"></h2>
        <button type="button" id="pm-insert-close" class="ib sheet-close"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 3.5l9 9m0-9-9 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      </header>
      <p id="pm-insert-lede" class="sheet-lede"></p>
      <form id="pm-insert-form" class="sheet-body" novalidate>
        <fieldset class="group">
          <legend class="field-label" id="pm-insert-pages-legend"></legend>
          <label class="radio"><input type="radio" name="pm-insert-pages" value="all" checked /><span id="pm-insert-all-label"></span></label>
          <label class="radio"><input type="radio" name="pm-insert-pages" value="some" /><span id="pm-insert-some-label"></span></label>
          <input type="text" id="pm-insert-range" class="field-input wide-input indent" autocomplete="off" spellcheck="false" aria-labelledby="pm-insert-some-label" aria-describedby="pm-insert-error" aria-invalid="false" disabled />
        </fieldset>
        <fieldset class="group">
          <legend class="field-label" id="pm-insert-where-legend"></legend>
          <div class="pm-insert-where">
            <select id="pm-insert-side" class="field-input"><option value="before"></option><option value="after"></option></select>
            <select id="pm-insert-target" class="field-input"></select>
          </div>
        </fieldset>
        <p id="pm-insert-error" class="note error hidden" role="alert"></p>
      </form>
      <footer class="sheet-foot">
        <button type="button" id="pm-insert-cancel" class="btn"></button>
        <button type="button" id="pm-insert-ok" class="btn brand">${ICON_C_CHECK}<span></span></button>
      </footer>`;
    const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
    const text: [string, keyof Translations][] = [
      ["#pm-insert-title", "pmInsertTitle"],
      ["#pm-insert-pages-legend", "pmInsertPages"],
      ["#pm-insert-all-label", "pmInsertAll"],
      ["#pm-insert-some-label", "pmInsertSome"],
      ["#pm-insert-where-legend", "pmInsertWhere"],
      ['#pm-insert-side option[value="before"]', "pmInsertBefore"],
      ['#pm-insert-side option[value="after"]', "pmInsertAfter"],
      ["#pm-insert-cancel", "pmInsertCancel"],
      ["#pm-insert-ok span", "pmInsertConfirm"],
    ];
    for (const [sel, k] of text) {
      const el = q(sel);
      el.textContent = String(INSERT_EN[k as keyof typeof INSERT_EN]);
      this._i18nText.set(el, k);
    }
    const attrs: [string, string, keyof Translations][] = [
      ["#pm-insert-range", "placeholder", "pmInsertRangeExample"],
      ["#pm-insert-side", "aria-label", "pmInsertSide"],
      ["#pm-insert-target", "aria-label", "pmInsertTarget"],
      ["#pm-insert-close", "aria-label", "pmInsertCancel"],
      ["#pm-insert-close", "title", "pmInsertCancel"],
    ];
    for (const [sel, attr, k] of attrs) {
      const el = q(sel);
      el.setAttribute(attr, String(INSERT_EN[k as keyof typeof INSERT_EN]));
      this._i18nAttr.push([el, attr, k]);
    }

    const range = q<HTMLInputElement>("#pm-insert-range");
    root.querySelectorAll<HTMLInputElement>('input[name="pm-insert-pages"]').forEach(r => r.addEventListener("change", () => {
      range.disabled = !q<HTMLInputElement>('input[value="some"]').checked;
      this.setInsertError("");
      if (!range.disabled) range.focus();
    }));
    range.addEventListener("input", () => this.setInsertError(""));
    range.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      this.confirmChoice();
    });
    q("#pm-insert-form").addEventListener("submit", (e) => { e.preventDefault(); this.confirmChoice(); });
    q("#pm-insert-ok").addEventListener("click", () => this.confirmChoice());
    q("#pm-insert-cancel").addEventListener("click", () => this.insertSheet.close());
    q("#pm-insert-close").addEventListener("click", () => this.insertSheet.close());
    return root;
  }
}

/** A page that comes from another file, or a blank one. */
function isInserted(state: PageState): boolean {
  return state.source !== undefined || state.blank !== undefined;
}

/** A blank page's thumbnail: white, in the page's proportions. */
function drawBlank(canvas: HTMLCanvasElement, size: { width: number; height: number }): void {
  canvas.width = 200;
  canvas.height = Math.max(1, Math.round((200 * size.height) / size.width));
  canvas.style.aspectRatio = `${size.width} / ${size.height}`;
  canvas.classList.add("pm-blank");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}
