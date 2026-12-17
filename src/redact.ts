// Redact: the marks a document carries until "Apply redactions" (areas in
// PDF user space, with the text they covered), and finding text to mark
// from pdf.js text content. No DOM here: redact-layer.ts draws the marks,
// redact-sheet.ts lists them, main.ts applies them (src-tauri pdf/redact).

/** An area of a page in its default user space (PDF points, origin bottom-left, before /Rotate). */
export interface PdfRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RedactMark extends PdfRect {
  id: number;
  page: number;
  /** The text it covers, when known: taken out of the document's metadata too. */
  text?: string;
}

/** A pdf.js text content item (TextItem), as far as finding text needs it. */
export interface TextItemLike {
  str: string;
  transform: number[];
  width: number;
  hasEOL?: boolean;
  /** pdf.js' name of its font (TextContent.styles). */
  fontName?: string;
}

/**
 * The width of a string in any unit (a canvas' measureText): shares an
 * item's width between its letters. Without it, they share it evenly.
 */
export type Measure = (s: string, item: TextItemLike) => number;

/** The marks of one document. */
export class RedactMarks {
  private marks: RedactMark[] = [];
  private nextId = 1;
  private handlers: (() => void)[] = [];

  /** Adds a mark (null for an empty area). */
  add(m: Omit<RedactMark, "id">): RedactMark | null {
    if (!(m.width > 0 && m.height > 0) || ![m.x, m.y, m.width, m.height].every(Number.isFinite)) return null;
    const mark: RedactMark = { ...m, id: this.nextId++ };
    if (!mark.text) delete mark.text;
    this.marks.push(mark);
    this.changed();
    return mark;
  }

  remove(id: number): void {
    const n = this.marks.length;
    this.marks = this.marks.filter(m => m.id !== id);
    if (this.marks.length !== n) this.changed();
  }

  clear(): void {
    if (!this.marks.length) return;
    this.marks = [];
    this.changed();
  }

  /** All marks, page by page (in the order they were made on a page). */
  all(): RedactMark[] {
    return this.marks.map((m, i) => [m, i] as const).sort((a, b) => a[0].page - b[0].page || a[1] - b[1]).map(([m]) => m);
  }

  forPage(page: number): RedactMark[] {
    return this.marks.filter(m => m.page === page);
  }

  get size(): number { return this.marks.length; }

  /** The marks as the backend takes them (src-tauri pdf/redact Mark). */
  forBackend(): BackendMark[] {
    return forBackend(this.all());
  }

  onChange(cb: () => void): void { this.handlers.push(cb); }

  private changed(): void { for (const cb of this.handlers) cb(); }
}

/** A mark as the backend takes it (src-tauri pdf/redact Mark). */
export type BackendMark = { page: number; x: number; y: number; width: number; height: number };

export function forBackend(marks: RedactMark[]): BackendMark[] {
  return marks.map(({ page, x, y, width, height }) => ({ page, x, y, width, height }));
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** The text the marks covered, once each (case ignored), without single letters. */
export function termsOf(marks: RedactMark[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of marks) {
    const t = squash(m.text ?? "");
    const key = t.toLowerCase();
    if ([...t].length < 2 || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

/** The page the backend needs as a picture ("REDACT_NEEDS_IMAGE:<page>"), or null. */
export function needsImagePage(message: string): number | null {
  const m = /REDACT_NEEDS_IMAGE:(\d+)/.exec(message);
  return m ? Number(m[1]) : null;
}

/**
 * The box of letters [from, to) of `item`, in user space: from a little
 * below the baseline (descenders) to the top of capitals, with `pad` em on
 * each side (pdf.js gives the width of the item only: a letter's place is
 * measured, so the box errs on the wide side).
 */
export function charBox(item: TextItemLike, from: number, to: number, pad = 0.1, measure?: Measure): PdfRect {
  const [a, b, c, d, e, f] = item.transform;
  const along = Math.hypot(a, b) || 1;
  const up = Math.hypot(c, d) || along;
  const [ux, uy] = [a / along, b / along];
  const [vx, vy] = [c / up, d / up];
  const total = measure ? measure(item.str, item) : 0;
  const at = (i: number) => total > 0
    ? item.width * measure!(item.str.slice(0, i), item) / total
    : item.str.length ? item.width * i / item.str.length : 0;
  const s0 = at(from) - pad * along;
  const s1 = at(to) + pad * along;
  const xs: number[] = [];
  const ys: number[] = [];
  for (const s of [s0, s1]) {
    for (const h of [-0.25 * up, 0.95 * up]) {
      xs.push(e + ux * s + vx * h);
      ys.push(f + uy * s + vy * h);
    }
  }
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** The page's text as one string, each character with the item and index it comes from (-1: added space). */
function pageText(items: TextItemLike[]): { chars: string[]; at: [number, number][] } {
  const chars: string[] = [];
  const at: [number, number][] = [];
  const space = () => {
    if (chars.length && chars[chars.length - 1] !== " ") { chars.push(" "); at.push([-1, -1]); }
  };
  items.forEach((it, k) => {
    if (k > 0 && !/\s$/.test(items[k - 1].str)) space();
    [...it.str].forEach((ch, i) => {
      if (/\s/.test(ch)) { space(); return; }
      chars.push(ch);
      // Index in UTF-16 units of the item, as pdf.js widths are shared.
      at.push([k, it.str.length === [...it.str].length ? i : [...it.str].slice(0, i).join("").length]);
    });
    if (it.hasEOL) space();
  });
  return { chars, at };
}

const lower = (ch: string) => {
  const l = ch.toLowerCase();
  return l.length === ch.length ? l : ch;
};

/** The boxes, one per item, of characters `from`..`to` (inclusive) of the page text. */
function boxesOf(items: TextItemLike[], at: [number, number][], from: number, to: number, measure?: Measure): PdfRect[] {
  const rects: PdfRect[] = [];
  let run: { k: number; i0: number; i1: number } | null = null;
  const flush = () => {
    if (run) rects.push(charBox(items[run.k], run.i0, run.i1 + 1, 0.1, measure));
    run = null;
  };
  for (let p = from; p <= to; p++) {
    const [k, i] = at[p];
    if (k < 0) continue;
    if (run && run.k === k) run.i1 = i;
    else { flush(); run = { k, i0: i, i1: i }; }
  }
  flush();
  return rects;
}

/** Every occurrence of `query` on a page (case and spacing ignored): its text and the boxes to mark. */
export function findInPage(items: TextItemLike[], query: string, measure?: Measure): { text: string; rects: PdfRect[] }[] {
  const q = [...squash(query)].map(lower);
  if (!q.length) return [];
  const { chars, at } = pageText(items);
  const low = chars.map(lower);
  const found: { text: string; rects: PdfRect[] }[] = [];
  for (let p = 0; p + q.length <= low.length; p++) {
    let hit = true;
    for (let j = 0; j < q.length && hit; j++) hit = low[p + j] === q[j];
    if (!hit) continue;
    const to = p + q.length - 1;
    found.push({ text: chars.slice(p, to + 1).join(""), rects: boxesOf(items, at, p, to, measure) });
    p = to;
  }
  return found;
}

/** The text a mark covers: the letters at least a quarter under it, both ways. */
export function textUnder(items: TextItemLike[], r: PdfRect, measure?: Measure): string {
  const words: string[] = [];
  let cur = "";
  const end = () => { if (cur) words.push(cur); cur = ""; };
  for (const it of items) {
    for (let i = 0; i < it.str.length; i++) {
      const g = charBox(it, i, i + 1, 0, measure);
      const ox = Math.max(0, Math.min(g.x + g.width, r.x + r.width) - Math.max(g.x, r.x));
      const oy = Math.max(0, Math.min(g.y + g.height, r.y + r.height) - Math.max(g.y, r.y));
      const under = g.width > 0 && g.height > 0 && ox / g.width >= 0.25 && oy / g.height >= 0.25;
      if (under) cur += it.str[i];
      else end();
    }
    end();
  }
  return squash(words.join(" "));
}
