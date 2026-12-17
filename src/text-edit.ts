// Editing the text already on a page (#66): what the frontend needs around
// the runs the backend lists (src-tauri/src/pdf/text_edit.rs), kept free of
// the DOM so it can be tested.

import type { Annotation, RgbColor, TextEditAnnotation } from "./models";

/** A run of the page's text (pdf/text_edit.rs `TextRun`), in PDF user space. */
export interface TextRun {
  id: number;
  font: number;
  text: string;
  /** Start of its baseline, its length and its font size. */
  x: number;
  y: number;
  width: number;
  size: number;
  color: RgbColor;
  invisible: boolean;
}

/** A font of the page (`RunFont`): the characters new text can use in it. */
export interface RunFont {
  name: string;
  chars: string;
  fallback: string;
  /** The installed family used instead (the same, or the closest in widths). */
  similar?: string;
}

/** The editable text of a page (`PageText`). */
export interface PageText {
  runs: TextRun[];
  fonts: RunFont[];
  signed: boolean;
  /** Why nothing on the page can be edited ("inlineImage", "decode"). */
  unsupported?: string;
}

/** An edit as the backend applies it (`TextEdit`). */
export interface TextEditRequest {
  page: number;
  run: number;
  original: string;
  content: string;
}

/** The characters of WinAnsiEncoding beyond Latin-1 (0x80–0x9F). */
const WIN_ANSI_EXTRA = "€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ";

/** Whether `c` can be written in WinAnsiEncoding (the standard fonts). */
export function inWinAnsi(c: string): boolean {
  const u = c.codePointAt(0) ?? 0;
  return (u >= 0x20 && u <= 0x7e) || (u >= 0xa0 && u <= 0xff) || WIN_ANSI_EXTRA.includes(c);
}

export type EditCheck =
  /** Every character is in the run's font. */
  | { mode: "font"; missing: "" }
  /** Some are not (`missing`): the line is written in a similar standard font. */
  | { mode: "fallback"; missing: string }
  /** Some (`missing`) are neither in the font nor in the standard fonts. */
  | { mode: "refused"; missing: string };

const unique = (chars: string[]): string => [...new Set(chars)].join("");

/** How new text can be written in the run's font: the backend's rule. */
export function checkEdit(font: RunFont, content: string): EditCheck {
  const chars = [...content];
  const missing = chars.filter(c => c !== " " && !font.chars.includes(c));
  if (missing.length === 0) return { mode: "font", missing: "" };
  const refused = chars.filter(c => !inWinAnsi(c));
  if (refused.length > 0) return { mode: "refused", missing: unique(refused) };
  return { mode: "fallback", missing: unique(missing) };
}

/** The look of a standard font name (Helvetica, Times, Courier and their styles). */
const EDIT_FAMILIES: Record<TextEditAnnotation["family"], string> = {
  sans: "Helvetica, Arial, sans-serif",
  serif: '"Times New Roman", Times, serif',
  mono: '"Courier New", Courier, monospace',
};

/** The CSS font family to draw an edited line in: its installed font first. */
export function editFontFamily(look: Pick<TextEditAnnotation, "family" | "similar">): string {
  const similar = look.similar?.replace(/["\\]/g, "").trim();
  return similar ? `"${similar}", ${EDIT_FAMILIES[look.family]}` : EDIT_FAMILIES[look.family];
}

export function fontStyle(fallback: string): { family: TextEditAnnotation["family"]; bold: boolean; italic: boolean } {
  const family = fallback.startsWith("Times") ? "serif" : fallback.startsWith("Courier") ? "mono" : "sans";
  return { family, bold: /Bold/.test(fallback), italic: /Italic|Oblique/.test(fallback) };
}

/** The pending edit of `run` on `page`. */
export function makeTextEdit(page: number, run: TextRun, font: RunFont, content: string, background: RgbColor): TextEditAnnotation {
  return {
    kind: "textEdit",
    page,
    run: run.id,
    original: run.text,
    content,
    x: run.x,
    // Descenders below the baseline, accents above the em.
    y: run.y - run.size * 0.3,
    width: run.width,
    height: run.size * 1.3,
    baseline: run.y,
    size: run.size,
    color: { ...run.color },
    background: { ...background },
    ...fontStyle(font.fallback),
    ...(font.similar ? { similar: font.similar } : {}),
    fallback: checkEdit(font, content).mode !== "font",
    invisible: run.invisible,
  };
}

/** `anns` with `edit` in place of the earlier edit of its run, or without it when the text is back to the original. */
export function withTextEdit(anns: Annotation[], edit: TextEditAnnotation): Annotation[] {
  const same = (a: Annotation) => a.kind === "textEdit" && a.page === edit.page && a.run === edit.run;
  const i = anns.findIndex(same);
  const back = edit.content === edit.original;
  if (i === -1) return back ? anns : [...anns, edit];
  const out = [...anns];
  if (back) out.splice(i, 1);
  else out[i] = edit;
  return out;
}

export function hasTextEdits(anns: Annotation[]): boolean {
  return anns.some(a => a.kind === "textEdit");
}

/** The annotations to store and the text edits to apply, as the save command takes them. */
export function splitTextEdits(anns: Annotation[]): { annotations: Annotation[]; textEdits: TextEditRequest[] } {
  const annotations: Annotation[] = [];
  const textEdits: TextEditRequest[] = [];
  for (const a of anns) {
    if (a.kind === "textEdit") textEdits.push({ page: a.page, run: a.run, original: a.original, content: a.content });
    else annotations.push(a);
  }
  return { annotations, textEdits };
}

/** "C:\Docs\Invoice.pdf" → "C:\Docs\Invoice - edited.pdf": where Save puts edited text first. */
export function editedCopyPath(path: string, suffix: string): string {
  return `${path.replace(/\.pdf$/i, "")} - ${suffix}.pdf`;
}
