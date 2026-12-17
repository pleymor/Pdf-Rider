// The Edit text layer of a page (#66): one button over each run of the
// page's text, in reading order, so that a line can be picked with the
// mouse or reached with Tab; activating it turns it into a field in place.
// Enter keeps the new text, Escape gives up (focus back on the line).

import type { RgbColor, TextEditAnnotation } from "./models";
import type { Translations } from "./i18n";
import { checkEdit, editFontFamily, fontStyle, makeTextEdit, type PageText, type TextRun } from "./text-edit";
import { textEditFont } from "./annotation-draw";

/** What the layer needs of a page view (PdfPageView). */
export interface LayerPage {
  pageNum: number;
  wrapper: HTMLElement;
  viewport: { scale: number; convertToViewportRectangle(rect: number[]): number[] } | null;
  colorAround(left: number, top: number, right: number, bottom: number): RgbColor;
}

export interface LayerOptions {
  t: Translations;
  /** The page's pending edits. */
  edits: TextEditAnnotation[];
  /** A line got new text (back to its original text: its edit is dropped). */
  onCommit: (edit: TextEditAnnotation) => void;
  /** Characters no font can write here: the field stays open. */
  onRefused: (chars: string) => void;
  /** Something the user should know about the edit just made. */
  onNotice: (kind: "fallback" | "invisible") => void;
  /** Run to put the focus on once built (after an edit). */
  focusRun?: number;
}


/** The run's box on the page as drawn, in CSS pixels. */
function box(pv: LayerPage, run: TextRun): { left: number; top: number; width: number; height: number } | null {
  if (!pv.viewport) return null;
  const [x1, y1, x2, y2] = pv.viewport.convertToViewportRectangle([run.x, run.y - run.size * 0.3, run.x + run.width, run.y + run.size]);
  return { left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
}

let measureCtx: CanvasRenderingContext2D | null | undefined;

/** The width of an edit's new text as its preview draws it, in CSS pixels (0 if it cannot be measured). */
function editWidth(edit: TextEditAnnotation, scale: number): number {
  if (measureCtx === undefined) measureCtx = document.createElement("canvas").getContext("2d");
  if (!measureCtx) return 0;
  measureCtx.font = textEditFont(edit, scale);
  return measureCtx.measureText(edit.content).width;
}

export function removeTextEditLayer(wrapper: HTMLElement): void {
  wrapper.querySelector(":scope > .text-edit-layer")?.remove();
}

/** Builds (or rebuilds) the layer of `pv` from its text. Returns it. */
export function buildTextEditLayer(pv: LayerPage, text: PageText, opts: LayerOptions): HTMLElement {
  removeTextEditLayer(pv.wrapper);
  const { t } = opts;
  const layer = document.createElement("div");
  layer.className = "text-edit-layer";
  layer.setAttribute("role", "group");
  layer.setAttribute("aria-label", (t.editTextLayer ?? "Text you can edit, page {page}").replace("{page}", String(pv.pageNum)));

  for (const run of text.runs) {
    const b = box(pv, run);
    const font = text.fonts[run.font];
    if (!b || !font) continue;
    const pending = opts.edits.find(e => e.run === run.id);
    const current = pending ? pending.content : run.text;
    const label = (t.editTextRun ?? "Edit: {text}").replace("{text}", current);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "text-run";
    btn.classList.toggle("edited", !!pending);
    btn.classList.toggle("invisible-text", run.invisible);
    btn.dataset.run = String(run.id);
    btn.setAttribute("aria-label", label);
    btn.title = label;
    // An edited line is as wide as its new text, as the preview draws it.
    const width = pending ? Math.max(b.width, editWidth(pending, pv.viewport?.scale ?? 1)) : b.width;
    Object.assign(btn.style, { left: `${b.left}px`, top: `${b.top}px`, width: `${width}px`, height: `${b.height}px` });
    btn.addEventListener("click", () => openField(btn));
    layer.append(btn);

    const openField = (anchor: HTMLButtonElement): void => {
      const look = pending ?? { ...fontStyle(font.fallback), similar: font.similar };
      const input = document.createElement("input");
      input.type = "text";
      input.className = "text-run-input";
      input.value = current;
      input.spellcheck = false;
      input.setAttribute("aria-label", t.editTextInput ?? "New text for this line. Enter to keep, Escape to cancel.");
      Object.assign(input.style, {
        left: `${b.left}px`,
        top: `${b.top}px`,
        minWidth: `${b.width}px`,
        height: `${b.height}px`,
        fontSize: `${run.size * (pv.viewport?.scale ?? 1)}px`,
        fontFamily: editFontFamily(look),
        fontWeight: look.bold ? "bold" : "normal",
        fontStyle: look.italic ? "italic" : "normal",
      });
      let done = false;
      const close = (refocus: boolean) => {
        done = true;
        input.remove();
        anchor.hidden = false;
        if (refocus) anchor.focus();
      };
      const commit = (fromKey: boolean): void => {
        if (done) return;
        const content = input.value.replace(/[\r\n\t]+/g, " ");
        if (content === current) { close(fromKey); return; }
        const check = checkEdit(font, content);
        if (check.mode === "refused") {
          opts.onRefused(check.missing);
          if (!fromKey) close(false); // left the field: give up
          return;
        }
        const r = b;
        const edit = makeTextEdit(pv.pageNum, run, font, content, pv.colorAround(r.left, r.top, r.left + r.width, r.top + r.height));
        close(fromKey);
        opts.onCommit(edit);
        if (check.mode === "fallback") opts.onNotice("fallback");
        if (run.invisible) opts.onNotice("invisible");
      };
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); commit(true); }
        else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); }
      });
      input.addEventListener("blur", () => commit(false));
      anchor.hidden = true;
      layer.append(input);
      input.focus();
      input.select();
    };
  }
  pv.wrapper.append(layer);
  if (opts.focusRun !== undefined) layer.querySelector<HTMLButtonElement>(`button[data-run="${opts.focusRun}"]`)?.focus();
  return layer;
}
