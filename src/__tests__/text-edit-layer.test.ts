// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { buildTextEditLayer, type LayerPage } from "../text-edit-layer";
import { makeTextEdit, type PageText } from "../text-edit";
import { getTranslations } from "../i18n";
import type { TextEditAnnotation } from "../models";

const text: PageText = {
  signed: false,
  fonts: [{ name: "Helvetica", chars: "ITotaln:0123456789.EURvice -", fallback: "Helvetica" }],
  runs: [
    { id: 4, font: 0, text: "Invoice 2025", x: 72, y: 700, width: 80, size: 12, color: { r: 0, g: 0, b: 0 }, invisible: false },
    { id: 9, font: 0, text: "Total: 120.00 EUR", x: 72, y: 680, width: 99, size: 12, color: { r: 0, g: 0, b: 0 }, invisible: true },
  ],
};

/** A page of 842 pt drawn at scale 2: PDF (x, y) → CSS (2x, 2(842 − y)). */
function page(): LayerPage {
  const wrapper = document.createElement("div");
  document.body.append(wrapper);
  return {
    pageNum: 3,
    wrapper,
    viewport: {
      scale: 2,
      convertToViewportRectangle: ([x1, y1, x2, y2]: number[]) => [2 * x1, 2 * (842 - y1), 2 * x2, 2 * (842 - y2)],
    },
    colorAround: () => ({ r: 250, g: 250, b: 240 }),
  };
}

function setup(edits: TextEditAnnotation[] = []) {
  const pv = page();
  const onCommit = vi.fn();
  const onRefused = vi.fn();
  const onNotice = vi.fn();
  const layer = buildTextEditLayer(pv, text, { t: getTranslations("en"), edits, onCommit, onRefused, onNotice });
  const buttons = () => [...layer.querySelectorAll<HTMLButtonElement>("button.text-run")];
  const input = () => layer.querySelector<HTMLInputElement>("input.text-run-input");
  return { pv, layer, buttons, input, onCommit, onRefused, onNotice };
}

const key = (el: HTMLElement, k: string) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));

describe("the Edit text layer of a page", () => {
  beforeEach(() => { document.body.innerHTML = ""; });

  it("offers each line as a button, in reading order, over its text", () => {
    const { pv, layer, buttons } = setup();
    expect(pv.wrapper.contains(layer)).toBe(true);
    expect(layer.getAttribute("role")).toBe("group");
    expect(layer.getAttribute("aria-label")).toBe("Text you can edit, page 3");
    expect(buttons().map(b => b.getAttribute("aria-label"))).toEqual(["Edit: Invoice 2025", "Edit: Total: 120.00 EUR"]);
    const b = buttons()[0];
    // x 72 → 144 px; top = 700 + 12 (em above the baseline) → 2 × 130 = 260 px.
    expect([b.style.left, b.style.top, b.style.width]).toEqual(["144px", "260px", "160px"]);
  });

  it("shows a line's pending new text", () => {
    const pending = makeTextEdit(3, text.runs[0], text.fonts[0], "Invoice 2026", { r: 255, g: 255, b: 255 });
    const { buttons } = setup([pending]);
    expect(buttons()[0].getAttribute("aria-label")).toBe("Edit: Invoice 2026");
    expect(buttons()[0].classList.contains("edited")).toBe(true);
  });

  it("edits a line in place: Enter keeps the new text", () => {
    const { buttons, input, onCommit, onNotice } = setup();
    buttons()[0].click();
    const field = input()!;
    expect(field).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("Invoice 2025");
    expect(field.getAttribute("aria-label")).toBe("New text for this line. Enter to keep, Escape to cancel.");
    expect(field.style.fontSize).toBe("24px");
    field.value = "Invoice 2026";
    key(field, "Enter");
    expect(onCommit).toHaveBeenCalledTimes(1);
    const edit = onCommit.mock.calls[0][0] as TextEditAnnotation;
    expect(edit).toMatchObject({ page: 3, run: 4, content: "Invoice 2026", fallback: false, background: { r: 250, g: 250, b: 240 } });
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("Escape gives up and puts the focus back on the line", () => {
    const { buttons, input, onCommit } = setup();
    buttons()[0].click();
    input()!.value = "nope";
    key(input()!, "Escape");
    expect(onCommit).not.toHaveBeenCalled();
    expect(input()).toBeNull();
    expect(document.activeElement).toBe(buttons()[0]);
  });

  it("tells when a similar font is used, and when the text is invisible", () => {
    const { buttons, input, onNotice, onCommit } = setup();
    buttons()[1].click();
    input()!.value = "Total: 135,50 €";
    key(input()!, "Enter");
    expect(onCommit.mock.calls[0][0].fallback).toBe(true);
    expect(onNotice.mock.calls.map(c => c[0]).sort()).toEqual(["fallback", "invisible"]);
  });

  it("refuses characters no font can write, naming them, and keeps the field open", () => {
    const { buttons, input, onRefused, onCommit } = setup();
    buttons()[0].click();
    input()!.value = "Счёт 2026";
    key(input()!, "Enter");
    expect(onCommit).not.toHaveBeenCalled();
    expect(onRefused).toHaveBeenCalledWith("Счёт");
    expect(input()).toBeTruthy();
  });

  it("an unchanged line is left as it was", () => {
    const { buttons, input, onCommit } = setup();
    buttons()[0].click();
    key(input()!, "Enter");
    expect(onCommit).not.toHaveBeenCalled();
    expect(input()).toBeNull();
  });

  it("replaces the page's previous layer", () => {
    const { pv } = setup();
    buildTextEditLayer(pv, text, { t: getTranslations("en"), edits: [], onCommit: () => {}, onRefused: () => {}, onNotice: () => {} });
    expect(pv.wrapper.querySelectorAll(".text-edit-layer")).toHaveLength(1);
  });
});
