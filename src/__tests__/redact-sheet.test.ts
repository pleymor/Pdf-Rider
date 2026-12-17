// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { RedactSheet } from "../redact-sheet";
import { getTranslations, applyTranslationsToDOM } from "../i18n";
import type { RedactMark } from "../redact";

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

/** The sheet as index.html ships it. */
function markup(): string {
  const html = readFileSync(resolve(__dirname, "../../index.html"), "utf8");
  const doc = new DOMParser().parseFromString(html, "text/html");
  return doc.getElementById("redact-modal")!.outerHTML;
}

const mark = (id: number, page: number, text?: string): RedactMark => ({ id, page, x: 0, y: 0, width: 10, height: 10, ...(text ? { text } : {}) });

describe("RedactSheet", () => {
  let sheet: RedactSheet;
  beforeEach(() => {
    document.body.innerHTML = markup();
    sheet = new RedactSheet();
    sheet.setTranslations(getTranslations("en"));
  });

  it("is a labelled dialog whose controls all have names", () => {
    const el = $("#redact-modal");
    expect(el.getAttribute("role")).toBe("dialog");
    expect(document.getElementById(el.getAttribute("aria-labelledby")!)!.textContent).toBe("Redact");
    expect($<HTMLInputElement>("#redact-find").labels!.length).toBe(1);
    expect(el.querySelectorAll('input[name="redact-mode"]').length).toBe(2);
    expect($("#redact-status").getAttribute("aria-live")).toBe("polite");
  });

  it("starts with areas, and says how to mark in each mode", () => {
    sheet.open();
    expect(sheet.mode()).toBe("area");
    expect($("#redact-hint").textContent).toBe("Drag a box over the page.");
    const modes: string[] = [];
    sheet.onModeChange(m => modes.push(m));
    const text = $<HTMLInputElement>('input[name="redact-mode"][value="text"]');
    text.checked = true;
    text.dispatchEvent(new Event("change", { bubbles: true }));
    expect(modes).toEqual(["text"]);
    expect($("#redact-hint").textContent).toBe("Select text on the page: it is marked when you let go.");
  });

  it("lists the marks, each with a button that removes it", () => {
    const removed: number[] = [];
    sheet.onRemove(id => removed.push(id));
    sheet.setMarks([mark(1, 1), mark(2, 3, "Jean Dupont")]);
    const rows = [...document.querySelectorAll("#redact-list li")];
    expect(rows.map(r => r.querySelector(".redact-mark-label")!.textContent)).toEqual(["Page 1 · Area", "Page 3 · Jean Dupont"]);
    const btn = rows[1].querySelector("button")!;
    expect(btn.getAttribute("aria-label")).toBe("Remove Page 3 · Jean Dupont");
    btn.click();
    expect(removed).toEqual([2]);
    expect($("#redact-count").textContent).toBe("2 marks");
  });

  it("can only apply or clear once something is marked", () => {
    sheet.setMarks([]);
    expect($<HTMLButtonElement>("#redact-apply-btn").disabled).toBe(true);
    expect($<HTMLButtonElement>("#redact-clear-btn").disabled).toBe(true);
    expect($("#redact-list").textContent).toContain("No marks yet.");
    sheet.setMarks([mark(1, 1)]);
    expect($<HTMLButtonElement>("#redact-apply-btn").disabled).toBe(false);
    expect($("#redact-count").textContent).toBe("1 mark");
  });

  it("finds text from the field (Enter or Mark all), and marks a whole page", () => {
    const found: string[] = [];
    let pages = 0, cleared = 0, applied = 0;
    sheet.onFind(q => found.push(q));
    sheet.onMarkPage(() => pages++);
    sheet.onClear(() => cleared++);
    sheet.onApply(() => applied++);
    $<HTMLInputElement>("#redact-find").value = "Dupont";
    $("#redact-find").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    $<HTMLButtonElement>("#redact-find-btn").click();
    $<HTMLButtonElement>("#redact-page-btn").click();
    sheet.setMarks([mark(1, 1)]);
    $<HTMLButtonElement>("#redact-clear-btn").click();
    $<HTMLButtonElement>("#redact-apply-btn").click();
    expect(found).toEqual(["Dupont", "Dupont"]);
    expect([pages, cleared, applied]).toEqual([1, 1, 1]);
  });

  it("announces results and holds its controls while applying", () => {
    sheet.announce("2 matches marked.");
    expect($("#redact-status").textContent).toBe("2 matches marked.");
    sheet.setMarks([mark(1, 1)]);
    sheet.setBusy(true);
    expect($<HTMLButtonElement>("#redact-apply-btn").disabled).toBe(true);
    expect($<HTMLButtonElement>("#redact-find-btn").disabled).toBe(true);
    sheet.setBusy(false);
    expect($<HTMLButtonElement>("#redact-apply-btn").disabled).toBe(false);
  });

  it("speaks the interface language", () => {
    const fr = getTranslations("fr");
    applyTranslationsToDOM(fr);
    sheet.setTranslations(fr);
    sheet.setMarks([mark(1, 2)]);
    expect($("#redact-modal h2").textContent).toBe("Caviarder");
    expect($("#redact-list .redact-mark-label").textContent).toBe("Page 2 · Zone");
    expect($("#redact-hint").textContent).toBe(fr.redactAreaHint);
  });
});
