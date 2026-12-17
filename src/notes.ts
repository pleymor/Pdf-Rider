// Sticky notes (the Note tool): a comment pinned to a spot on the page,
// shown as a small icon that opens to show it. Each page's notes are buttons
// and text boxes over the page (NoteLayer), so that they are reached from the
// keyboard and read by screen readers; CanvasOverlay places them and tells
// the document what changed. Saved as standard PDF /Text annotations by the
// Rust writer (src-tauri/src/pdf/note.rs), not printed.
import { rgbToCss, type NoteAnnotation, type RgbColor } from "./models";
import { NOTES_EN, type NoteStrings } from "./i18n-notes";

/** Side of a note's icon, in points (as most readers draw one). */
export const NOTE_SIZE = 20;
/** A new note's colour: the yellow of a sticky note. */
export const NOTE_COLOR: RgbColor = { r: 0xf2, g: 0xc2, b: 0x00 };
/** The colours a note can take (its comment's colour buttons), yellow first. */
export const NOTE_COLORS: readonly { key: "noteYellow" | "noteGreen" | "noteBlue" | "notePink" | "notePurple"; color: RgbColor }[] = [
  { key: "noteYellow", color: NOTE_COLOR },
  { key: "noteGreen", color: { r: 0x6c, g: 0xc2, b: 0x4a } },
  { key: "noteBlue", color: { r: 0x4d, g: 0xa3, b: 0xe8 } },
  { key: "notePink", color: { r: 0xf0, g: 0x62, b: 0x92 } },
  { key: "notePurple", color: { r: 0xa7, g: 0x7b, b: 0xdb } },
];
/** The colour last picked: the next note takes it. */
let lastColor: RgbColor = NOTE_COLOR;
/** Width of an open comment, and its gap to the icon (room for its pointer), in px. */
const POPUP_W = 248;
const GAP = 10;
/** A pointer moved this far (px) on an icon drags it instead of clicking it. */
const DRAG_START = 3;

// Same speech bubble as the Note tool's icon (ICON_C_NOTE), in a 20-unit box.
const NOTE_GLYPH = `<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path class="note-fill" d="M3 3.5h14a1.5 1.5 0 0 1 1.5 1.5v8.5a1.5 1.5 0 0 1-1.5 1.5H9l-4 3.5V15H3a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 3 3.5Z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><path d="M5 7.5h10M5 11h6.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>`;
const ICON_DELETE = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_CLOSE = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`;

let strings: NoteStrings = NOTES_EN;
/** The interface language, for dates. */
let locale = "en";
/** The note layers on screen, relabelled when the language changes. */
const layers = new Set<NoteLayer>();

/** The language of the notes' labels (main.ts, with the rest of the app). */
export function setNoteStrings(t: Partial<NoteStrings> & { lang?: string }): void {
  strings = { ...NOTES_EN, ...t };
  locale = t.lang ?? "en";
  for (const l of layers) l.relabel();
}

/** A new, empty note, open to be typed in, its icon's upper-left corner at (x, y) in PDF user space. */
export function newNote(page: number, x: number, y: number, color: RgbColor = lastColor): NoteAnnotation {
  return {
    kind: "note", page, x, y: y - NOTE_SIZE, width: NOTE_SIZE, height: NOTE_SIZE,
    color: { ...color }, contents: "", open: true, modified: new Date().toISOString(),
  };
}

const sameColor = (a: RgbColor, b: RgbColor) => a.r === b.r && a.g === b.g && a.b === b.b;

/** Who wrote a note and when, as its comment's header shows it. */
function noteMeta(a: NoteAnnotation): string {
  const who = a.author?.trim() || (a.ref ? "" : strings.noteYou);
  const when = a.modified ? new Date(a.modified) : null;
  let date = "";
  if (when && !isNaN(when.getTime())) {
    try {
      date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(when);
    } catch {
      date = when.toLocaleString();
    }
  }
  return [who, date].filter(Boolean).join(" · ");
}

/**
 * A new note whose icon's upper-left corner is at (left, top) on screen:
 * upright, whatever the page's rotation. `scale`: px per point.
 */
export function noteAtScreen(
  page: number, left: number, top: number, scale: number,
  toPdf: (x: number, y: number) => [number, number],
): NoteAnnotation {
  const s = NOTE_SIZE * scale;
  const [cx, cy] = toPdf(left + s / 2, top + s / 2);
  return newNote(page, cx - NOTE_SIZE / 2, cy + NOTE_SIZE / 2);
}

/** A rectangle on screen (a DOMRect's sides). */
export interface ScreenRect { left: number; top: number; right: number; bottom: number }

/**
 * Where a note pinned from the keyboard goes: near the upper-left corner of
 * the part of the page in view (`page`, within `view`), in px from the
 * page's upper-left corner. Null when none of the page is in view.
 */
export function noteSpotInView(page: ScreenRect, view: ScreenRect, margin = 24): [number, number] | null {
  const left = Math.max(page.left, view.left), top = Math.max(page.top, view.top);
  const right = Math.min(page.right, view.right), bottom = Math.min(page.bottom, view.bottom);
  if (right - left < 2 * margin || bottom - top < 2 * margin) return null;
  return [left - page.left + margin, top - page.top + margin];
}

/** The first line of a comment, cut to a short label. */
export function noteSummary(contents: string, max = 60): string {
  const line = contents.trim().split(/\r?\n/)[0].trim();
  return line.length > max ? `${line.slice(0, max).trimEnd()}…` : line;
}

function noteLabel(a: NoteAnnotation): string {
  const s = noteSummary(a.contents);
  return s ? strings.noteLabel.replace("{text}", s) : strings.noteEmpty;
}

/** The note changed now. */
function touch(a: NoteAnnotation): void {
  a.modified = new Date().toISOString();
}

/** A comment's box as tall as its text (the paper's CSS caps it). */
function fit(text: HTMLTextAreaElement): void {
  text.style.height = "auto";
  if (text.scrollHeight) text.style.height = `${text.scrollHeight}px`;
}

/** A note's icon on screen, in px from the page's upper-left corner. */
export interface NoteBox { left: number; top: number; size: number }

/** What a page's note layer needs from its page (see CanvasOverlay). */
export interface NoteHost {
  box(a: NoteAnnotation): NoteBox;
  /** PDF user-space point at a px point of the page. */
  toPdf(x: number, y: number): [number, number];
  /** The page's width on screen, px. */
  pageWidth(): number;
  /** Before a note changes or goes: one undo step. */
  beforeModify(): void;
  changed(a: NoteAnnotation): void;
  removed(a: NoteAnnotation): void;
}

interface NoteItem {
  icon: HTMLButtonElement;
  popup: HTMLElement;
  meta: HTMLElement;
  text: HTMLTextAreaElement;
  colors: HTMLElement;
  swatches: HTMLButtonElement[];
  buttons: { del: HTMLButtonElement; close: HTMLButtonElement };
}

/** The notes of one page: an icon each (a button), and its comment when open. */
export class NoteLayer {
  readonly el: HTMLElement;
  private notes: NoteAnnotation[] = [];
  private items = new Map<NoteAnnotation, NoteItem>();
  /** The comment being typed took its undo step (one per visit to its box). */
  private stepTaken = false;
  /** An icon being dragged. */
  private drag: { a: NoteAnnotation; pointerId: number; x: number; y: number; box: NoteBox; moved: boolean } | null = null;
  /** The click that ends a drag does not open the note. */
  private swallowClick = false;

  constructor(container: HTMLElement, private host: NoteHost) {
    this.el = document.createElement("div");
    this.el.className = "note-layer";
    container.append(this.el);
    layers.add(this);
  }

  /** Shows these notes (the same objects keep their elements: focus and caret stay). */
  render(notes: readonly NoteAnnotation[]): void {
    this.notes = [...notes];
    for (const [a, item] of this.items) {
      if (!this.notes.includes(a)) { item.icon.remove(); item.popup.remove(); this.items.delete(a); }
    }
    for (const a of this.notes) {
      const item = this.items.get(a) ?? this.build(a);
      // In the page's order, each comment right after its icon (Tab goes into it).
      this.el.append(item.icon, item.popup);
      this.update(a);
    }
  }

  /** Opens a note (one just placed: its text box takes the focus). */
  open(a: NoteAnnotation, focus = true): void {
    a.open = true;
    this.update(a);
    if (focus) this.items.get(a)?.text.focus();
  }

  /** Labels in the current language. */
  relabel(): void {
    for (const a of this.notes) this.update(a);
  }

  destroy(): void {
    this.el.remove();
    this.items.clear();
    this.notes = [];
    layers.delete(this);
  }

  private build(a: NoteAnnotation): NoteItem {
    const icon = document.createElement("button");
    icon.type = "button";
    icon.className = "note-icon";
    icon.innerHTML = NOTE_GLYPH;

    // A sheet of the note's paper: who and when, the comment, then its
    // colours and Delete; Close in its corner.
    const popup = document.createElement("div");
    popup.className = "note-popup";
    popup.setAttribute("role", "group");
    const meta = document.createElement("div");
    meta.className = "note-meta";
    const text = document.createElement("textarea");
    text.className = "note-text";
    text.rows = 3;
    text.value = a.contents;
    const foot = document.createElement("div");
    foot.className = "note-foot";
    const colors = document.createElement("div");
    colors.className = "note-colors";
    colors.dataset["noteColors"] = "";
    colors.setAttribute("role", "group");
    const swatches = NOTE_COLORS.map(({ color }) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "note-swatch";
      b.dataset["noteColor"] = "";
      b.style.setProperty("--swatch", rgbToCss(color));
      b.addEventListener("click", () => this.recolor(a, color));
      return b;
    });
    colors.append(...swatches);
    const del = document.createElement("button");
    del.type = "button";
    del.className = "note-popup-btn";
    del.dataset["noteDelete"] = "";
    del.innerHTML = ICON_DELETE;
    foot.append(colors, del);
    const close = document.createElement("button");
    close.type = "button";
    close.className = "note-popup-btn note-close";
    close.dataset["noteClose"] = "";
    close.innerHTML = ICON_CLOSE;
    // The text before the buttons: Shift+Tab from it goes back to the icon.
    popup.append(meta, text, foot, close);

    const item: NoteItem = { icon, popup, meta, text, colors, swatches, buttons: { del, close } };
    this.items.set(a, item);

    icon.addEventListener("click", () => {
      if (this.swallowClick) { this.swallowClick = false; return; }
      a.open = !a.open;
      this.update(a);
    });
    icon.addEventListener("keydown", (e) => this.onIconKey(e, a));
    icon.addEventListener("pointerdown", (e) => this.onPointerDown(e, a));
    icon.addEventListener("pointermove", this.onPointerMove);
    icon.addEventListener("pointerup", this.onPointerUp);
    icon.addEventListener("pointercancel", this.onPointerCancel);

    text.addEventListener("focus", () => { this.stepTaken = false; });
    text.addEventListener("input", () => {
      if (!this.stepTaken) { this.host.beforeModify(); this.stepTaken = true; }
      a.contents = text.value;
      touch(a);
      this.host.changed(a);
      this.label(a);
      meta.textContent = noteMeta(a);
      fit(text);
    });
    popup.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      this.close(a);
    });
    close.addEventListener("click", () => this.close(a));
    del.addEventListener("click", () => this.remove(a));
    return item;
  }

  /** Gives the note another colour (one undo step); the next note takes it. */
  private recolor(a: NoteAnnotation, color: RgbColor): void {
    if (sameColor(a.color, color)) return;
    this.host.beforeModify();
    a.color = { ...color };
    lastColor = a.color;
    touch(a);
    this.host.changed(a);
    this.update(a);
  }

  /** Closes a note's comment; the focus goes back to its icon. */
  private close(a: NoteAnnotation): void {
    a.open = false;
    this.update(a);
    this.items.get(a)?.icon.focus();
  }

  private remove(a: NoteAnnotation): void {
    const item = this.items.get(a);
    if (!item) return;
    const hadFocus = item.icon.contains(document.activeElement) || item.popup.contains(document.activeElement);
    this.host.beforeModify();
    item.icon.remove();
    item.popup.remove();
    this.items.delete(a);
    const i = this.notes.indexOf(a);
    if (i !== -1) this.notes.splice(i, 1);
    this.host.removed(a);
    // The focus does not fall out of the page: the next note, or the document.
    if (hadFocus) {
      const next = this.notes[Math.min(i, this.notes.length - 1)];
      const target = next ? this.items.get(next)?.icon : this.el.closest<HTMLElement>("[tabindex]");
      target?.focus();
    }
  }

  private onIconKey(e: KeyboardEvent, a: NoteAnnotation): void {
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      this.remove(a);
      return;
    }
    const dir: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const d = dir[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    // A point at a time on screen (ten with Shift), whatever the page's rotation.
    const b = this.host.box(a);
    const step = (e.shiftKey ? 10 : 1) * (b.size / a.width);
    this.host.beforeModify();
    this.moveTo(a, b.left + d[0] * step, b.top + d[1] * step, b.size);
    touch(a);
    this.host.changed(a);
  }

  /** Puts the note's icon at (left, top) on screen. */
  private moveTo(a: NoteAnnotation, left: number, top: number, size: number): void {
    const [cx, cy] = this.host.toPdf(left + size / 2, top + size / 2);
    a.x = cx - a.width / 2;
    a.y = cy - a.height / 2;
    this.update(a);
  }

  private onPointerDown(e: PointerEvent, a: NoteAnnotation): void {
    if (e.button !== 0 || this.drag) return;
    this.drag = { a, pointerId: e.pointerId, x: e.clientX, y: e.clientY, box: this.host.box(a), moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  }

  private onPointerMove = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < DRAG_START) return;
      d.moved = true;
      this.host.beforeModify();
    }
    this.moveTo(d.a, d.box.left + dx, d.box.top + dy, d.box.size);
  };

  private onPointerUp = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    this.drag = null;
    if (d.moved) {
      this.swallowClick = true;
      touch(d.a);
      this.host.changed(d.a);
    }
  };

  private onPointerCancel = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    this.drag = null;
    if (d.moved) { touch(d.a); this.host.changed(d.a); }
  };

  private label(a: NoteAnnotation): void {
    const item = this.items.get(a);
    if (!item) return;
    const name = noteLabel(a);
    item.icon.setAttribute("aria-label", name);
    item.icon.title = noteSummary(a.contents) || strings.annNote;
  }

  /** Puts a note's elements where it is, in its state and language. */
  private update(a: NoteAnnotation): void {
    const item = this.items.get(a);
    if (!item) return;
    const { icon, popup, meta, text, colors, swatches, buttons } = item;
    const b = this.host.box(a);
    const color = rgbToCss(a.color);
    icon.style.left = `${b.left}px`;
    icon.style.top = `${b.top}px`;
    icon.style.width = icon.style.height = `${b.size}px`;
    icon.style.setProperty("--note-color", color);
    icon.setAttribute("aria-expanded", String(a.open));
    this.label(a);

    // Beside the icon, on its right, its pointer at the icon's middle; on
    // its left near the page's right edge.
    let left = b.left + b.size + GAP;
    const onLeft = left + POPUP_W > this.host.pageWidth();
    if (onLeft) left = Math.max(0, b.left - GAP - POPUP_W);
    popup.classList.toggle("note-popup--left", onLeft);
    popup.style.left = `${left}px`;
    popup.style.top = `${b.top}px`;
    popup.style.setProperty("--note-color", color);
    popup.style.setProperty("--note-tail", `${b.size / 2}px`);
    popup.setAttribute("aria-label", strings.annNote);
    popup.hidden = !a.open;
    meta.textContent = noteMeta(a);
    if (document.activeElement !== text) text.value = a.contents;
    text.setAttribute("aria-label", strings.noteText);
    text.placeholder = strings.notePlaceholder;
    colors.setAttribute("aria-label", strings.noteColor);
    NOTE_COLORS.forEach(({ key, color: c }, i) => {
      swatches[i].setAttribute("aria-label", strings[key]);
      swatches[i].title = strings[key];
      swatches[i].setAttribute("aria-pressed", String(sameColor(a.color, c)));
    });
    if (a.open) fit(text);
    buttons.del.setAttribute("aria-label", strings.noteDelete);
    buttons.del.title = strings.noteDelete;
    buttons.close.setAttribute("aria-label", strings.noteClose);
    buttons.close.title = strings.noteClose;
  }
}
