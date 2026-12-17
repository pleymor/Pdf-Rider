// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import indexHtml from "../../index.html?raw";
import { Toolbar, type ToolbarEvent, COLOR_PRESETS } from "../toolbar";
import { getTranslations } from "../i18n";

function mount(): void {
  const doc = new DOMParser().parseFromString(indexHtml, "text/html");
  document.body.innerHTML = "";
  document.body.appendChild(document.importNode(doc.getElementById("app")!, true));
}

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const $$ = <T extends HTMLElement>(sel: string) => Array.from(document.querySelectorAll<T>(sel));
const key = (k: string, target: EventTarget = document.activeElement ?? document) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
const menuBtn = (id: string) => $<HTMLButtonElement>(`.menubar-item[data-menu-id="${id}"]`);
const visibleEntries = (id: string) => $$<HTMLButtonElement>(`#menu-btn-${id} + .menu-dropdown .menu-entry`);

describe("title-bar menus", () => {
  let bar: Toolbar;
  let events: ToolbarEvent[];

  // Each Toolbar listens on document: close what a test left open.
  afterEach(() => { key("Escape", document); });

  beforeEach(() => {
    mount();
    bar = new Toolbar();
    bar.applyTranslations(getTranslations("en"));
    events = [];
    bar.on(e => events.push(e));
  });

  it("lives in the title bar as a menubar of four menus", () => {
    const menubar = $("#titlebar #menubar-row");
    expect(menubar.getAttribute("role")).toBe("menubar");
    expect($$(".menubar-item").map(b => b.textContent)).toEqual(["File", "Edit", "View", "Pages"]);
    expect($$(".menu-dropdown").every(d => d.getAttribute("role") === "menu")).toBe(true);
  });

  it("opens on click, focuses the first entry and reports it as expanded", () => {
    menuBtn("file").click();
    expect(menuBtn("file").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement?.textContent).toContain("Open");
  });

  it("disables entries that need a document until one is loaded", () => {
    const save = visibleEntries("file").find(b => b.textContent?.includes("Save"))!;
    expect(save.disabled).toBe(true);
    bar.setLoaded(true);
    expect(save.disabled).toBe(false);
  });

  it("offers Sign with a certificate for any document", () => {
    const entry = $<HTMLButtonElement>(`.menu-entry[data-event="cert-sign"]`);
    expect(entry.textContent).toContain("Sign with a certificate…");
    expect(entry.disabled).toBe(true);
    bar.setLoaded(true);
    expect(entry.disabled).toBe(false);
  });

  it("offers Protect with password for any document, Remove password only for a protected one", () => {
    const entry = (ev: string) => $<HTMLButtonElement>(`.menu-entry[data-event="${ev}"]`);
    expect(entry("add-password").textContent).toContain("Protect with password…");
    expect(entry("remove-password").textContent).toContain("Remove password…");
    expect([entry("add-password").disabled, entry("remove-password").disabled]).toEqual([true, true]);
    bar.setLoaded(true);
    expect([entry("add-password").disabled, entry("remove-password").disabled]).toEqual([false, true]);
    bar.setProtected(true);
    expect(entry("remove-password").disabled).toBe(false);
    bar.setLoaded(false);
    expect(entry("remove-password").disabled).toBe(true);
    bar.setLoaded(true);
    bar.setProtected(false);
    expect(entry("remove-password").disabled).toBe(true);
    entry("add-password").click();
    expect(events).toContainEqual({ type: "add-password" });
  });

  it("moves through entries and menus with the arrow keys", () => {
    bar.setLoaded(true);
    menuBtn("file").click();
    key("ArrowDown");
    expect(document.activeElement?.textContent).toMatch(/^Close tab/);
    key("ArrowDown");
    expect(document.activeElement?.textContent).toMatch(/^Save/);
    key("ArrowUp");
    key("ArrowUp");
    key("ArrowUp");
    expect(document.activeElement?.textContent).toMatch(/^Settings/);
    key("ArrowRight");
    expect(menuBtn("edit").getAttribute("aria-expanded")).toBe("true");
    expect(menuBtn("file").getAttribute("aria-expanded")).toBe("false");
    key("ArrowLeft");
    key("ArrowLeft");
    expect(menuBtn("pages").getAttribute("aria-expanded")).toBe("true");
  });

  it("closes on Escape and gives focus back to the menu button", () => {
    menuBtn("view").click();
    key("Escape");
    expect(menuBtn("view").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(menuBtn("view"));
  });

  it("opens from the keyboard on a closed menu bar", () => {
    menuBtn("file").focus();
    key("ArrowRight");
    expect(document.activeElement).toBe(menuBtn("edit"));
    key("ArrowDown");
    expect(menuBtn("edit").getAttribute("aria-expanded")).toBe("true");
  });

  it("sends the entry's event and closes", () => {
    bar.setLoaded(true);
    menuBtn("file").click();
    visibleEntries("file").find(b => b.textContent?.startsWith("Print"))!.click();
    expect(events).toEqual([{ type: "print" }]);
    expect(menuBtn("file").getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps the shortcut hints next to the entries", () => {
    expect(visibleEntries("file").map(b => b.querySelector(".shortcut")?.textContent ?? "")).toEqual(
      ["Ctrl+O", "Ctrl+W", "Ctrl+S", "Ctrl+Shift+S", "", "", "", "", "", "Ctrl+Shift+E", "", "", "", "", "", "", "Ctrl+P", ""]);
  });
});

describe("context bar", () => {
  let bar: Toolbar;
  let events: ToolbarEvent[];

  beforeEach(() => {
    mount();
    bar = new Toolbar();
    bar.applyTranslations(getTranslations("en"));
    bar.setLoaded(true);
    events = [];
    bar.on(e => events.push(e));
  });

  const ctx = () => $("#context-toolbar");
  const visible = (el: HTMLElement) => {
    for (let e: HTMLElement | null = el; e && e !== ctx(); e = e.parentElement) if (e.style.display === "none") return false;
    return true;
  };
  const button = (label: string) =>
    $$<HTMLButtonElement>("#context-toolbar button").filter(visible)
      .find(b => b.textContent?.trim() === label || b.getAttribute("aria-label") === label)!;

  it("redraws the page flag in the new language", () => {
    bar.updatePageInfo(2, 6);
    expect($("#page-flag").textContent).toBe("Page 2 of 6");
    bar.applyTranslations(getTranslations("fr"));
    expect($("#page-flag").textContent).toBe(getTranslations("fr").pageFlag!.replace("{n}", "2").replace("{total}", "6"));
  });

  it("offers Save as… and a crimson Save in read mode", () => {
    expect(button("Save As…")).toBeTruthy();
    expect(button("Save").classList.contains("brand")).toBe(true);
    button("Save").click();
    button("Save As…").click();
    expect(events).toEqual([{ type: "save" }, { type: "save-as" }]);
  });

  it("marks unsaved changes with a dot and in the accessible name", () => {
    bar.setDirty(true);
    const save = $$<HTMLButtonElement>(".save-btn")[0];
    expect(save.classList.contains("dirty")).toBe(true);
    expect(save.getAttribute("aria-label")).toBe("Save (Unsaved changes)");
    bar.setDirty(false);
    expect(save.getAttribute("aria-label")).toBe("Save");
  });

  it("enables undo and redo from the history", () => {
    const undo = button("Undo");
    expect(undo.disabled).toBe(true);
    bar.setHistoryState(true, false);
    expect(undo.disabled).toBe(false);
    expect(button("Redo").disabled).toBe(true);
  });

  it("swaps to the annotation tools in annotate mode, with an explicit Select", () => {
    bar.setAnnotationMode(true);
    expect(ctx().dataset["mode"]).toBe("annotate");
    expect(button("Save As…")).toBeUndefined();
    expect(button("Select").getAttribute("aria-pressed")).toBe("true");
    button("Rectangle").click();
    expect(button("Rectangle").getAttribute("aria-pressed")).toBe("true");
    expect(button("Select").getAttribute("aria-pressed")).toBe("false");
    expect(events).toEqual([{ type: "tool-change", tool: "rect" }]);
  });

  it("has Edit text as the only tool of the Edit section (#66), not among the annotation tools", () => {
    // `button` finds visible buttons only.
    bar.setAnnotationMode(true);
    expect(button("Edit text")).toBeUndefined();
    expect(button("Rectangle")).toBeDefined();

    bar.setAnnotationMode(true, true);
    expect(ctx().dataset["mode"]).toBe("edit");
    expect(bar.editMode).toBe(true);
    expect(button("Edit text").getAttribute("aria-pressed")).toBe("true");
    expect(button("Rectangle")).toBeUndefined();
    expect(button("Done") && button("Save")).toBeDefined();
    expect(events).toEqual([{ type: "tool-change", tool: "editText" }]);

    // Back to Annotate: the annotation tools, Select in hand.
    bar.setAnnotationMode(true);
    expect(bar.editMode).toBe(false);
    expect(button("Rectangle")).toBeDefined();
    expect(events.at(-1)).toEqual({ type: "tool-change", tool: "select" });
  });

  it("Done asks to leave annotate mode; leaving resets the tool", () => {
    bar.setAnnotationMode(true);
    button("Done").click();
    expect(events).toEqual([{ type: "annotate-done" }]);
    bar.setAnnotationMode(false);
    expect(events.at(-1)).toEqual({ type: "tool-change", tool: "select" });
    expect(ctx().dataset["mode"]).toBe("read");
  });

  it("applies a colour preset to the current style", () => {
    bar.setAnnotationMode(true);
    bar.showTextStyles({ color: { r: 0, g: 0, b: 0 }, fontSize: 18, bold: false, italic: false, underline: false, alignment: "left" });
    const [crimson] = COLOR_PRESETS[0];
    const swatch = $<HTMLButtonElement>(`.swatch[data-color="${crimson}"]`);
    expect(swatch.getAttribute("aria-label")).toBe("Crimson");
    expect($<HTMLButtonElement>('.swatch[data-color="#000000"]').getAttribute("aria-pressed")).toBe("true");
    swatch.click();
    const last = events.at(-1)!;
    expect(last.type).toBe("style-change");
    expect(last.type === "style-change" && last.style.color).toEqual({ r: 0xb3, g: 0x13, b: 0x3d });
    expect(swatch.getAttribute("aria-pressed")).toBe("true");
  });

  it("offers a Highlight tool, explained in its tooltip, with underline and strike through as its styles", () => {
    bar.setAnnotationMode(true);
    expect(button("Underline")).toBeUndefined();
    const tool = button("Highlight");
    expect(tool.title).toMatch(/select/i);
    tool.click();
    expect(tool.getAttribute("aria-pressed")).toBe("true");
    expect(events.at(-1)).toEqual({ type: "tool-change", tool: "highlight" });
    // main.ts shows the tool's controls on tool-change.
    bar.showMarkupStyles("highlight", { r: 0xf2, g: 0xc2, b: 0x00 });
    const styles = $$<HTMLButtonElement>("[data-markup]");
    expect(styles.map(b => b.getAttribute("aria-label"))).toEqual(["Highlight", "Underline", "Strike through"]);
    expect(styles.map(b => b.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    button("Strike through").click();
    expect(events.at(-1)).toEqual({ type: "tool-change", tool: "strikeout" });
    expect(tool.getAttribute("aria-pressed")).toBe("true");
    expect(styles.map(b => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"]);
    expect(button("Select").getAttribute("aria-pressed")).toBe("false");
    // A selected mark: its colour only.
    bar.showMarkupStyles("underline", { r: 0, g: 0, b: 0 }, false);
    expect(button("Underline")).toBeUndefined();
    expect($(".color-group").style.display).toBe("flex");
  });

  it("keeps a colour per markup tool, apart from the colour of shapes and text", () => {
    bar.setAnnotationMode(true);
    bar.showMarkupStyles("highlight", { r: 0xf2, g: 0xc2, b: 0x00 });
    expect($<HTMLButtonElement>('.swatch[data-color="#f2c200"]').getAttribute("aria-pressed")).toBe("true");
    $<HTMLButtonElement>('.swatch[data-color="#1e8a4c"]').click();
    const last = events.at(-1)!;
    expect(last.type === "style-change" && last.style.markupColors.highlight).toEqual({ r: 0x1e, g: 0x8a, b: 0x4c });
    expect(last.type === "style-change" && last.style.color).toEqual({ r: 0, g: 0, b: 0 });
    bar.hideMarkupStyles();
    expect($(".color-group").style.display).toBe("none");
  });

  it("offers a Draw tool, explained in its tooltip, with an eraser to switch to and back", () => {
    bar.setAnnotationMode(true);
    expect(button("Eraser")).toBeUndefined();
    const tool = button("Draw");
    expect(tool.title).toMatch(/pen|finger/i);
    tool.click();
    expect(tool.getAttribute("aria-pressed")).toBe("true");
    expect(events.at(-1)).toEqual({ type: "tool-change", tool: "ink" });
    // main.ts shows the tool's controls on tool-change.
    bar.showInkStyles({ color: { r: 0, g: 0, b: 0 }, inkWidth: 2, inkNib: "round" }, "ink");
    const eraser = button("Eraser");
    expect(eraser.getAttribute("aria-pressed")).toBe("false");
    expect($(".color-group").style.display).toBe("flex");
    const width = $<HTMLInputElement>("input[data-ink-width]");
    expect(width.value).toBe("2");
    expect(width.getAttribute("aria-label")).toBe("Pen width");
    eraser.click();
    expect(events.at(-1)).toEqual({ type: "tool-change", tool: "eraser" });
    expect(tool.getAttribute("aria-pressed")).toBe("true");
    expect(eraser.getAttribute("aria-pressed")).toBe("true");
    // The eraser has no colour nor width.
    bar.showInkStyles({ color: { r: 0, g: 0, b: 0 }, inkWidth: 2, inkNib: "round" }, "eraser");
    expect($(".color-group").style.display).toBe("none");
    expect(width.closest<HTMLElement>(".ctx-group")!.style.display).toBe("none");
    // Pressed again: back to the pen.
    eraser.click();
    expect(events.at(-1)).toEqual({ type: "tool-change", tool: "ink" });
    expect(eraser.getAttribute("aria-pressed")).toBe("false");
    // A selected drawing: its colour and width only.
    bar.showInkStyles({ color: { r: 0, g: 0, b: 0 }, inkWidth: 4, inkNib: "round" }, null);
    expect(button("Eraser")).toBeUndefined();
    expect($(".color-group").style.display).toBe("flex");
    expect(width.value).toBe("4");
    bar.hideInkStyles();
    expect($(".color-group").style.display).toBe("none");
  });

  it("offers a Note tool, explained in its tooltip", () => {
    bar.setAnnotationMode(true);
    const tool = button("Note");
    expect(tool.title).toMatch(/comment/i);
    // With the mouse: the tool, to click on the page with.
    tool.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(tool.getAttribute("aria-pressed")).toBe("true");
    expect(events.at(-1)).toEqual({ type: "tool-change", tool: "note" });
  });

  it("pins a note on the page right away when the Note tool is pressed from the keyboard", () => {
    bar.setAnnotationMode(true);
    // Enter or Space on a button: a click without a pointer (detail 0).
    button("Note").click();
    expect(events.slice(-2)).toEqual([{ type: "tool-change", tool: "note" }, { type: "note-place" }]);
  });

  it("sets the pen's width apart from the line width of shapes", () => {
    bar.setAnnotationMode(true);
    bar.showInkStyles({ color: { r: 0, g: 0, b: 0 }, inkWidth: 2, inkNib: "round" }, "ink");
    const width = $<HTMLInputElement>("input[data-ink-width]");
    width.value = "5";
    width.dispatchEvent(new Event("change"));
    const last = events.at(-1)!;
    expect(last.type === "style-change" && last.style.inkWidth).toBe(5);
    expect(last.type === "style-change" && last.style.strokeWidth).toBe(1.5);
  });

  it("switches the pen between a round tip and a calligraphy nib, for the pen and for a selected drawing", () => {
    bar.setAnnotationMode(true);
    bar.showInkStyles({ color: { r: 0, g: 0, b: 0 }, inkWidth: 2, inkNib: "round" }, "ink");
    const nib = $<HTMLButtonElement>("button[data-ink-nib]");
    expect(nib.getAttribute("aria-label")).toBe("Calligraphy nib");
    expect(nib.getAttribute("aria-pressed")).toBe("false");
    nib.click();
    const last = events.at(-1)!;
    expect(last.type === "style-change" && last.style.inkNib).toBe("calligraphy");
    expect(nib.getAttribute("aria-pressed")).toBe("true");
    // A selected drawing shows its own nib.
    bar.showInkStyles({ color: { r: 0, g: 0, b: 0 }, inkWidth: 2, inkNib: "round" }, null);
    expect(nib.getAttribute("aria-pressed")).toBe("false");
    // Erasing: no nib to choose.
    bar.showInkStyles({ color: { r: 0, g: 0, b: 0 }, inkWidth: 2, inkNib: "round" }, "eraser");
    expect(nib.closest<HTMLElement>(".ctx-group")!.style.display).toBe("none");
  });

  it("names every icon-only control for screen readers", () => {
    bar.setAnnotationMode(true);
    bar.showTextStyles({ color: { r: 0, g: 0, b: 0 }, fontSize: 18, bold: false, italic: false, underline: false, alignment: "left" });
    bar.setAnnotationMode(false);
    for (const b of $$<HTMLButtonElement>("#context-toolbar button")) {
      const name = b.getAttribute("aria-label") ?? b.textContent?.trim();
      expect(name, b.outerHTML.slice(0, 80)).toBeTruthy();
    }
  });
});
