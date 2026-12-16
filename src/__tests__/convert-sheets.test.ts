// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ImagesSheet, type ImagesRequest } from "../images-sheet";
import { ExportImagesSheet, type ExportRequest } from "../export-images-sheet";
import { getTranslations } from "../i18n";
import { Sheet } from "../sheet";

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const $$ = <T extends HTMLElement>(sel: string) => [...document.querySelectorAll<T>(sel)];
const flush = () => new Promise((r) => setTimeout(r, 0));
const click = (sel: string) => $<HTMLElement>(sel).click();
const choose = (name: string, value: string) => {
  const r = $<HTMLInputElement>(`input[name="${name}"][value="${value}"]`);
  r.checked = true;
  r.dispatchEvent(new Event("change", { bubbles: true }));
};

function markup(...ids: string[]): string {
  const html = readFileSync(resolve(__dirname, "../../index.html"), "utf8");
  const doc = new DOMParser().parseFromString(html, "text/html");
  return ids.map((id) => {
    const el = doc.getElementById(id);
    if (!el) throw new Error(`#${id} is not in index.html`);
    return el.outerHTML;
  }).join("");
}

const t = getTranslations("en");

describe("Create PDF from images", () => {
  let sheet: ImagesSheet;
  let pages: Record<string, number | Error>;
  let picked: string[];
  let requests: ImagesRequest[];

  beforeEach(() => {
    Sheet.closeCurrent();
    document.body.innerHTML = `<button id="opener">open</button>${markup("images-modal")}`;
    $("#opener").focus();
    pages = {};
    picked = [];
    requests = [];
    sheet = new ImagesSheet($("#images-modal"), {
      info: async (p) => {
        const v = pages[p] ?? 1;
        if (v instanceof Error) throw v;
        return { pages: v };
      },
      pick: async () => picked,
    });
    sheet.applyTranslations(t);
    sheet.setConfirmHandler(async (req) => { requests.push(req); return true; });
  });

  const names = () => $$(".merge-row .merge-name").map((e) => e.textContent);

  it("is an accessible dialog with labelled choices, and starts on its Add button", async () => {
    sheet.open([]);
    const d = $("#images-modal");
    expect(d.classList.contains("hidden")).toBe(false);
    expect(d.getAttribute("role")).toBe("dialog");
    expect(d.getAttribute("aria-modal")).toBe("true");
    expect($(`#${d.getAttribute("aria-labelledby")}`).textContent).toBe("Create PDF from images");
    for (const g of $$("#images-modal [role=radiogroup]")) {
      expect($(`#${g.getAttribute("aria-labelledby")}`).textContent?.trim(), g.outerHTML).toBeTruthy();
    }
    expect(document.activeElement).toBe($("#images-add-btn"));
    expect($<HTMLButtonElement>("#images-run-btn").disabled).toBe(true);
    expect($("#images-summary").textContent).toBe("Add at least one image.");
    expect($("#images-summary").getAttribute("aria-live")).toBe("polite");
  });

  it("adds nothing while the PDF is being written (the rows would be lost when it closes)", async () => {
    let finish: (v: boolean) => void = () => {};
    sheet.setConfirmHandler(() => new Promise<boolean>((r) => { finish = r; }));
    sheet.open(["C:\\s\\a.png"]);
    await flush();
    click("#images-run-btn");
    await flush();
    sheet.addFiles(["C:\\s\\late.jpg"]);
    await flush();
    expect(names()).toEqual(["a.png"]);
    finish(false);
    await flush();
    sheet.addFiles(["C:\\s\\late.jpg"]);
    await flush();
    expect(names()).toEqual(["a.png", "late.jpg"]);
  });

  it("lists the images in order, shows a TIFF's pages, and creates the PDF from them as listed", async () => {
    pages["C:\\s\\scans.tif"] = 3;
    sheet.open(["C:\\s\\b.jpg", "C:\\s\\scans.tif", "C:\\s\\a.png"]);
    expect($<HTMLButtonElement>("#images-run-btn").disabled).toBe(true); // still checking
    await flush();
    expect(names()).toEqual(["b.jpg", "scans.tif", "a.png"]);
    expect($$(".merge-row .merge-meta")[1].textContent).toContain("3 pages");
    expect($("#images-total").textContent).toContain("5");
    // Move the first one down, from the keyboard (its button keeps the focus).
    const down = $$<HTMLButtonElement>('.merge-row button[data-role="down"]')[0];
    expect(down.getAttribute("aria-label")).toBe("Move down");
    down.click();
    expect(names()).toEqual(["scans.tif", "b.jpg", "a.png"]);
    expect(document.activeElement?.getAttribute("data-role")).toBe("down");
    click("#images-run-btn");
    await flush();
    expect(requests).toEqual([{ paths: ["C:\\s\\scans.tif", "C:\\s\\b.jpg", "C:\\s\\a.png"], pageSize: "fit", orientation: "auto", ocr: false }]);
    expect($("#images-modal").classList.contains("hidden")).toBe(true);
  });

  it("offers an orientation for A4 and Letter only, and passes the choices on", async () => {
    sheet.open(["photo.jpg"]);
    await flush();
    const orient = $$<HTMLInputElement>('input[name="images-orient"]');
    expect(orient.every((r) => r.disabled)).toBe(true);
    expect($("#images-fit-note").hidden).toBe(false);
    choose("images-size", "a4");
    expect(orient.every((r) => !r.disabled)).toBe(true);
    expect($("#images-fit-note").hidden).toBe(true);
    choose("images-orient", "landscape");
    $<HTMLInputElement>("#images-ocr").click();
    click("#images-run-btn");
    await flush();
    expect(requests[0]).toEqual({ paths: ["photo.jpg"], pageSize: "a4", orientation: "landscape", ocr: true });
  });

  it("names a file it cannot read and waits until it is removed", async () => {
    pages["notes.txt"] = new Error("IMAGE_UNREADABLE:notes.txt: not an image");
    sheet.open(["ok.png", "notes.txt"]);
    await flush();
    const meta = $$(".merge-row .merge-meta")[1];
    expect(meta.textContent).toBe("Cannot be read as an image");
    expect($("#images-summary").textContent).toBe("Remove the files that cannot be read.");
    expect($<HTMLButtonElement>("#images-run-btn").disabled).toBe(true);
    $$<HTMLButtonElement>('.merge-row button[data-role="remove"]')[1].click();
    expect($<HTMLButtonElement>("#images-run-btn").disabled).toBe(false);
  });

  it("adds the images chosen in the file picker, and those dropped while it is open", async () => {
    sheet.open(["one.jpg"]);
    picked = ["two.png", "three.tiff"];
    click("#images-add-btn");
    await flush();
    sheet.addFiles(["four.webp"]);
    await flush();
    expect(names()).toEqual(["one.jpg", "two.png", "three.tiff", "four.webp"]);
  });

  it("stays open while the PDF is written, and Esc does not close it then", async () => {
    let finish!: (v: boolean) => void;
    sheet.setConfirmHandler(() => new Promise((r) => { finish = r; }));
    sheet.open(["a.jpg"]);
    await flush();
    click("#images-run-btn");
    expect($("#images-summary").textContent).toBe("Creating the PDF…");
    expect($<HTMLButtonElement>("#images-run-btn").disabled).toBe(true);
    $("#images-modal").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(sheet.isOpen()).toBe(true);
    finish(false); // e.g. Save As cancelled: the list stays
    await flush();
    expect(sheet.isOpen()).toBe(true);
    expect(names()).toEqual(["a.jpg"]);
  });
});

describe("Export pages as images", () => {
  let sheet: ExportImagesSheet;
  let requests: ExportRequest[];

  beforeEach(() => {
    Sheet.closeCurrent();
    document.body.innerHTML = `<button id="opener">open</button>${markup("export-modal")}`;
    $("#opener").focus();
    requests = [];
    sheet = new ExportImagesSheet($("#export-modal"));
    sheet.applyTranslations(t);
    sheet.onConfirm(async (req) => { requests.push(req); return true; });
  });

  it("is an accessible dialog: titled, its choices labelled, PNG at 150 dpi of every page with annotations by default", () => {
    sheet.open(12, 5);
    const d = $("#export-modal");
    expect(d.getAttribute("role")).toBe("dialog");
    expect($(`#${d.getAttribute("aria-labelledby")}`).textContent).toBe("Export pages as images");
    for (const g of $$("#export-modal [role=radiogroup]")) {
      expect($(`#${g.getAttribute("aria-labelledby")}`).textContent?.trim(), g.outerHTML).toBeTruthy();
    }
    expect($<HTMLInputElement>('input[name="export-format"]:checked').value).toBe("png");
    expect($<HTMLInputElement>('input[name="export-dpi"]:checked').value).toBe("150");
    expect($<HTMLInputElement>('input[name="export-range"]:checked').value).toBe("all");
    expect($<HTMLInputElement>("#export-annotations").checked).toBe(true);
    expect($("#export-current-label").textContent).toBe("Current page (5)");
    expect($<HTMLInputElement>("#export-range-input").disabled).toBe(true);
    expect($("#export-range-error").getAttribute("role")).toBe("alert");
  });

  it("exports the pages chosen, in the format and resolution chosen, with or without annotations", async () => {
    sheet.open(4, 2);
    click("#export-run-btn");
    await flush();
    expect(requests.at(-1)).toEqual({ format: "png", dpi: 150, pages: [1, 2, 3, 4], annotations: true });
    sheet.open(4, 2);
    choose("export-format", "jpeg");
    choose("export-dpi", "300");
    choose("export-range", "current");
    $<HTMLInputElement>("#export-annotations").click();
    click("#export-run-btn");
    await flush();
    expect(requests.at(-1)).toEqual({ format: "jpeg", dpi: 300, pages: [2], annotations: false });
  });

  it("says a wrong range in an alert, marks the field, and exports nothing", async () => {
    sheet.open(4, 1);
    choose("export-range", "range");
    const input = $<HTMLInputElement>("#export-range-input");
    expect(input.disabled).toBe(false);
    expect(document.activeElement).toBe(input);
    input.value = "3-9";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    click("#export-run-btn");
    await flush();
    expect(requests).toEqual([]);
    expect($("#export-range-error").hidden).toBe(false);
    expect($("#export-range-error").textContent).toBe("Enter pages of this document, for example 1-3, 5.");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    input.value = "3-4, 1";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect($("#export-range-error").hidden).toBe(true);
    click("#export-run-btn");
    await flush();
    expect(requests).toEqual([{ format: "png", dpi: 150, pages: [3, 4, 1], annotations: true }]);
  });

  it("shows its progress while exporting; Cancel stops it instead of closing", async () => {
    let finish!: (v: boolean) => void;
    sheet.onConfirm(() => new Promise((r) => { finish = r; }));
    const stop = vi.fn();
    sheet.onCancel(stop);
    sheet.open(3, 1);
    click("#export-run-btn");
    sheet.setProgress(1, 3, "Exporting page 2 of 3…");
    expect($("#export-progress-row").hidden).toBe(false);
    expect($("#export-progress-text").textContent).toBe("Exporting page 2 of 3…");
    expect($<HTMLButtonElement>("#export-run-btn").disabled).toBe(true);
    click("#export-cancel-btn");
    expect(stop).toHaveBeenCalledOnce();
    expect(sheet.isOpen()).toBe(true);
    finish(false);
    await flush();
    expect($("#export-progress-row").hidden).toBe(true);
    expect($<HTMLButtonElement>("#export-run-btn").disabled).toBe(false);
  });
});
