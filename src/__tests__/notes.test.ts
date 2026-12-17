// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NoteLayer, NOTE_SIZE, NOTE_COLOR, NOTE_COLORS, newNote, noteSummary, noteSpotInView, setNoteStrings, type NoteHost } from "../notes";
import { NOTES_EN, NOTES_TRANSLATIONS } from "../i18n-notes";
import { drawAnnotation, type AnnotationGeometry } from "../annotation-draw";
import type { NoteAnnotation } from "../models";

/** A page of 595 × 842 pt shown at scale 2, upright. */
const SCALE = 2;
const PAGE_H = 842;

function host(): NoteHost & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    box: (a) => ({ left: a.x * SCALE, top: (PAGE_H - a.y - a.height) * SCALE, size: a.width * SCALE }),
    toPdf: (x, y) => [x / SCALE, PAGE_H - y / SCALE],
    pageWidth: () => 595 * SCALE,
    beforeModify: () => calls.push("before"),
    changed: (a) => calls.push(`changed:${a.contents}`),
    removed: (a) => calls.push(`removed:${a.contents}`),
  };
}

const note = (over: Partial<NoteAnnotation> = {}): NoteAnnotation => ({
  ...newNote(1, 100, 700), open: false, contents: "Check this figure", ...over,
});

const key = (el: Element, k: string, init: KeyboardEventInit = {}) =>
  el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init }));

describe("a new note", () => {
  afterEach(() => vi.useRealTimers());

  it("puts its icon's upper-left corner at the point, empty, dated now and open to be typed in", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-17T14:03:00Z"));
    const n = newNote(3, 100, 700, NOTE_COLOR);
    expect(n).toEqual({
      kind: "note", page: 3, x: 100, y: 700 - NOTE_SIZE, width: NOTE_SIZE, height: NOTE_SIZE,
      color: NOTE_COLOR, contents: "", open: true, modified: "2026-12-17T14:03:00.000Z",
    });
    expect(n.color).not.toBe(NOTE_COLOR);
  });

  it("offers the colours of sticky notes, yellow first", () => {
    expect(NOTE_COLORS.length).toBe(5);
    expect(NOTE_COLORS[0].color).toEqual(NOTE_COLOR);
    expect(new Set(NOTE_COLORS.map(c => c.key)).size).toBe(5);
  });
});

describe("a note's summary", () => {
  it("is its first line, cut to a short label", () => {
    expect(noteSummary("Check this figure\nand the next one")).toBe("Check this figure");
    expect(noteSummary("   ")).toBe("");
    const long = "word ".repeat(30);
    expect(noteSummary(long).length).toBeLessThanOrEqual(61);
    expect(noteSummary(long).endsWith("…")).toBe(true);
  });
});

describe("the notes of a page", () => {
  let container: HTMLElement;
  let h: ReturnType<typeof host>;
  let layer: NoteLayer;

  beforeEach(() => {
    setNoteStrings(NOTES_EN);
    document.body.innerHTML = "";
    container = document.createElement("div");
    document.body.append(container);
    h = host();
    layer = new NoteLayer(container, h);
  });

  const icon = () => container.querySelector<HTMLButtonElement>("button.note-icon")!;
  const popup = () => container.querySelector<HTMLElement>(".note-popup")!;
  const text = () => popup().querySelector<HTMLTextAreaElement>("textarea")!;

  it("shows each note as an icon on its spot, a button named by its comment", () => {
    const a = note();
    layer.render([a, note({ x: 300, contents: "" })]);
    const icons = container.querySelectorAll<HTMLButtonElement>("button.note-icon");
    expect(icons).toHaveLength(2);
    expect(icons[0].style.left).toBe("200px");
    expect(icons[0].style.top).toBe(`${(PAGE_H - 700) * SCALE}px`);
    expect(icons[0].style.width).toBe(`${NOTE_SIZE * SCALE}px`);
    expect(icons[0].getAttribute("aria-label")).toBe("Note: Check this figure");
    expect(icons[1].getAttribute("aria-label")).toBe(NOTES_EN.noteEmpty);
    expect(icons[0].getAttribute("aria-expanded")).toBe("false");
    // Closed: the comment does not cover the page.
    expect(popup().hidden).toBe(true);
  });

  it("opens and closes on a click on its icon", () => {
    const a = note();
    layer.render([a]);
    icon().click();
    expect(a.open).toBe(true);
    expect(icon().getAttribute("aria-expanded")).toBe("true");
    expect(popup().hidden).toBe(false);
    expect(text().value).toBe("Check this figure");
    expect(text().getAttribute("aria-label")).toBe(NOTES_EN.noteText);
    icon().click();
    expect(a.open).toBe(false);
    expect(popup().hidden).toBe(true);
    // Showing or hiding a comment changes nothing in the document.
    expect(h.calls).toEqual([]);
  });

  it("opens from the keyboard too, and Escape closes it back to its icon", () => {
    const a = note();
    layer.render([a]);
    icon().focus();
    icon().click(); // Enter and Space press a button
    text().focus();
    key(text(), "Escape");
    expect(a.open).toBe(false);
    expect(popup().hidden).toBe(true);
    expect(document.activeElement).toBe(icon());
  });

  it("edits the comment as one undo step per edit, and names the icon after it", () => {
    const a = note({ open: true });
    layer.render([a]);
    text().focus();
    text().value = "Check this table";
    text().dispatchEvent(new Event("input"));
    text().value = "Check this table!";
    text().dispatchEvent(new Event("input"));
    expect(a.contents).toBe("Check this table!");
    expect(h.calls).toEqual(["before", "changed:Check this table", "changed:Check this table!"]);
    expect(icon().getAttribute("aria-label")).toBe("Note: Check this table!");
    // Left and come back to: another undo step.
    text().blur();
    text().focus();
    text().value = "x";
    text().dispatchEvent(new Event("input"));
    expect(h.calls.filter(c => c === "before")).toHaveLength(2);
  });

  it("is deleted with Delete on its icon, or the delete button of its comment", () => {
    const a = note(), b = note({ x: 300, contents: "Second", open: true });
    layer.render([a, b]);
    key(icon(), "Delete");
    expect(h.calls).toEqual(["before", "removed:Check this figure"]);
    expect(container.querySelectorAll("button.note-icon")).toHaveLength(1);
    const del = popup().querySelector<HTMLButtonElement>("button[data-note-delete]")!;
    expect(del.getAttribute("aria-label")).toBe(NOTES_EN.noteDelete);
    del.click();
    expect(h.calls.slice(2)).toEqual(["before", "removed:Second"]);
    expect(container.querySelectorAll("button.note-icon")).toHaveLength(0);
  });

  it("moves with the arrow keys, a point at a time (ten with Shift)", () => {
    const a = note();
    layer.render([a]);
    key(icon(), "ArrowRight");
    expect(a.x).toBeCloseTo(101);
    expect(a.y).toBeCloseTo(700 - NOTE_SIZE);
    key(icon(), "ArrowDown", { shiftKey: true });
    expect(a.y).toBeCloseTo(690 - NOTE_SIZE);
    expect(h.calls).toEqual(["before", "changed:Check this figure", "before", "changed:Check this figure"]);
    expect(icon().style.left).toBe(`${101 * SCALE}px`);
  });

  it("opens its comment beside the icon, on the left near the page's right edge", () => {
    const a = note({ open: true });
    layer.render([a]);
    expect(parseFloat(popup().style.left)).toBeGreaterThan(parseFloat(icon().style.left));
    const b = note({ x: 580, open: true });
    layer.render([b]);
    expect(parseFloat(popup().style.left)).toBeLessThan(parseFloat(icon().style.left));
  });

  it("opens a note just placed with its text to type in", () => {
    const a = newNote(1, 100, 700);
    layer.render([a]);
    layer.open(a);
    expect(popup().hidden).toBe(false);
    expect(document.activeElement).toBe(text());
  });

  it("speaks the app's language", () => {
    setNoteStrings({ ...NOTES_EN, ...NOTES_TRANSLATIONS.fr });
    layer.render([note({ open: true })]);
    expect(icon().getAttribute("aria-label")).toBe(NOTES_TRANSLATIONS.fr.noteLabel!.replace("{text}", "Check this figure"));
    expect(text().getAttribute("aria-label")).toBe(NOTES_TRANSLATIONS.fr.noteText);
    // Already on screen: relabelled too.
    setNoteStrings(NOTES_EN);
    expect(icon().getAttribute("aria-label")).toBe("Note: Check this figure");
  });

  const swatches = () => [...popup().querySelectorAll<HTMLButtonElement>("button[data-note-color]")];
  const header = () => popup().querySelector<HTMLElement>(".note-meta")!;
  const fmt = (iso: string) => new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

  it("heads its comment with who wrote it and when: \"You\" for one's own", () => {
    const own = note({ open: true, modified: "2026-12-17T14:03:00Z" });
    layer.render([own]);
    expect(header().textContent).toBe(`${NOTES_EN.noteYou} · ${fmt("2026-12-17T14:03:00Z")}`);
    const theirs = note({ open: true, author: "Ana", modified: "2026-03-02T09:30:00+01:00", ref: [12, 0] });
    layer.render([theirs]);
    expect(header().textContent).toBe(`Ana · ${fmt("2026-03-02T09:30:00+01:00")}`);
    // No date in the file: the author alone.
    layer.render([note({ open: true, author: "Ana", ref: [12, 0], modified: undefined })]);
    expect(header().textContent).toBe("Ana");
  });

  it("dates the note again when it changes", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T08:00:00Z"));
    const a = note({ open: true, modified: "2026-12-17T14:03:00Z" });
    layer.render([a]);
    text().focus();
    text().value = "Edited";
    text().dispatchEvent(new Event("input"));
    expect(a.modified).toBe("2026-12-18T08:00:00.000Z");
    expect(header().textContent).toContain(fmt("2026-12-18T08:00:00Z"));
    vi.useRealTimers();
  });

  it("invites typing in an empty comment, which grows with its text instead of a resize handle", () => {
    layer.render([note({ open: true, contents: "" })]);
    expect(text().placeholder).toBe(NOTES_EN.notePlaceholder);
    expect(text().rows).toBeLessThanOrEqual(3);
  });

  it("changes colour from its comment, as one undo step, and new notes take that colour", () => {
    const a = note({ open: true });
    layer.render([a]);
    const group = popup().querySelector<HTMLElement>("[data-note-colors]")!;
    expect(group.getAttribute("role")).toBe("group");
    expect(group.getAttribute("aria-label")).toBe(NOTES_EN.noteColor);
    expect(swatches()).toHaveLength(NOTE_COLORS.length);
    expect(swatches().map(b => b.getAttribute("aria-pressed"))).toEqual(["true", "false", "false", "false", "false"]);
    expect(swatches()[1].getAttribute("aria-label")).toBe(NOTES_EN[NOTE_COLORS[1].key]);
    swatches()[1].click();
    expect(a.color).toEqual(NOTE_COLORS[1].color);
    expect(h.calls).toEqual(["before", "changed:Check this figure"]);
    expect(swatches().map(b => b.getAttribute("aria-pressed"))).toEqual(["false", "true", "false", "false", "false"]);
    expect(icon().style.getPropertyValue("--note-color")).toBe(popup().style.getPropertyValue("--note-color"));
    expect(icon().style.getPropertyValue("--note-color")).not.toBe("");
    // The colour it already has: nothing to undo.
    swatches()[1].click();
    expect(h.calls).toHaveLength(2);
    expect(newNote(1, 10, 10).color).toEqual(NOTE_COLORS[1].color);
    swatches()[0].click();
  });

  it("points its comment at its icon, from whichever side it opens", () => {
    layer.render([note({ open: true })]);
    expect(popup().classList.contains("note-popup--left")).toBe(false);
    layer.render([note({ x: 580, open: true })]);
    expect(popup().classList.contains("note-popup--left")).toBe(true);
  });

  it("gives everything back when the page goes", () => {
    layer.render([note()]);
    layer.destroy();
    expect(container.querySelector(".note-layer")).toBeNull();
  });
});

describe("drawing annotations on a canvas", () => {
  it("leaves notes out: their icons are on the page, and they are not printed", () => {
    const ctx = { save: vi.fn(), restore: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(), beginPath: vi.fn(), stroke: vi.fn(), fill: vi.fn(), fillText: vi.fn() };
    const geo: AnnotationGeometry = { toCanvas: (x, y) => [x, y], scale: 1, rotation: 0, lineScale: 1 };
    drawAnnotation(ctx as unknown as CanvasRenderingContext2D, note(), geo);
    for (const f of Object.values(ctx)) expect(f).not.toHaveBeenCalled();
  });
});

describe("a note pinned from the keyboard", () => {
  it("goes near the upper-left corner of the part of the page in view", () => {
    // The page scrolled up by 300 px and left by 50 px within the view.
    const page = { left: -50, top: -300, right: 1140, bottom: 1384 };
    const view = { left: 0, top: 0, right: 900, bottom: 700 };
    expect(noteSpotInView(page, view)).toEqual([74, 324]);
    // The whole page in view: its own corner.
    expect(noteSpotInView({ left: 100, top: 40, right: 700, bottom: 900 }, { left: 0, top: 0, right: 900, bottom: 1000 })).toEqual([24, 24]);
    // Out of view.
    expect(noteSpotInView({ left: 0, top: 800, right: 600, bottom: 1600 }, view)).toBeNull();
  });
});
