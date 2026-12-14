// End-to-end harness for the text selection highlight: mounts the real
// PdfViewer (app CSS, text layer) on a synthetic PDF whose pages cover the
// layouts that make a selection look doubled — text set word by word,
// justified lines (word spacing, kerning arrays), tight leading, mixed fonts
// and sizes on one line, a scaled CTM. Not part of the app build.
import { PdfViewer } from "../src/pdf-viewer";

/** A minimal A4 PDF; each page is a raw content stream. Fonts: F1 Helvetica, F2 Times-Roman, F3 Courier, F4 Helvetica-Bold. */
function buildPdf(pages: string[]): Uint8Array<ArrayBuffer> {
  const objs: string[] = [];
  const add = (s: string) => { objs.push(s); return objs.length; };
  const catalog = add("");
  const pagesObj = add("");
  const fonts = ["Helvetica", "Times-Roman", "Courier", "Helvetica-Bold"]
    .map((f) => add(`<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`));
  const fontDict = fonts.map((id, i) => `/F${i + 1} ${id} 0 R`).join(" ");
  const kids: number[] = [];
  for (const content of pages) {
    const stream = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 595 842] /Resources << /Font << ${fontDict} >> >> /Contents ${stream} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

const esc = (t: string) => t.replace(/[\\()]/g, (c) => "\\" + c);
const WORDS = ("The quick brown fox jumps over the lazy dog while seven bold wizards quietly judge " +
  "the vexing jukebox and amazed zebras graze on the frosty hill beside a calm river").split(" ");
const line = (i: number, n = 11) => Array.from({ length: n }, (_, k) => WORDS[(i * 3 + k) % WORDS.length]).join(" ");

/** One Tj per line: the simplest case. */
function plain(font: string, size: number, leading: number, lines: number): string {
  return Array.from({ length: lines }, (_, i) =>
    `BT /${font} ${size} Tf 60 ${780 - i * leading} Td (${esc(line(i))}) Tj ET`).join("\n");
}

/** Each word drawn on its own, as many generators do: one text item per word plus the gaps. */
function wordByWord(size: number, leading: number, lines: number): string {
  const out: string[] = [];
  for (let i = 0; i < lines; i++) {
    let x = 60;
    for (const w of line(i).split(" ")) {
      out.push(`BT /F1 ${size} Tf ${x.toFixed(2)} ${780 - i * leading} Td (${esc(w)}) Tj ET`);
      x += (w.length * 0.52 + 0.3) * size;
    }
  }
  return out.join("\n");
}

/** Justified paragraph: word spacing (Tw) and TJ kerning arrays stretch every line to the same width. */
function justified(size: number, leading: number, lines: number): string {
  const out = [`BT /F2 ${size} Tf ${leading} TL 60 780 Td`];
  for (let i = 0; i < lines; i++) {
    const words = line(i, 9).split(" ");
    out.push(`${(1.5 + (i % 4) * 0.8).toFixed(2)} Tw`);
    out.push(`[${words.map((w, k) => `(${esc(w)}${k < words.length - 1 ? " " : ""})${k % 2 ? " -40" : ""}`).join(" ")}] TJ T*`);
  }
  out.push("ET");
  return out.join("\n");
}

/** Font and size changes inside a line: heading, bold run, smaller footnote marks, monospace. */
function mixed(): string {
  const out = ["BT /F1 24 Tf 60 780 Td (A heading in 24 points) Tj ET"];
  for (let i = 0; i < 18; i++) {
    const y = 740 - i * 15;
    out.push(`BT /F1 11 Tf 60 ${y} Td (Normal text then ) Tj /F4 11 Tf (a bold run) Tj /F1 11 Tf ( and back, ) Tj /F3 10 Tf (code_${i}) Tj /F1 7 Tf 4 Ts (${i + 1}) Tj /F1 11 Tf 0 Ts ( end of line.) Tj ET`);
  }
  return out.join("\n");
}

/** Text drawn under a scaled CTM (tenths of a point), like some invoice generators. */
function scaled(): string {
  const out = ["q 0.1 0 0 0.1 0 0 cm"];
  for (let i = 0; i < 20; i++) out.push(`BT /F1 110 Tf 600 ${7800 - i * 140} Td (${esc(line(i))}) Tj ET`);
  out.push("Q");
  return out.join("\n");
}

export const CASES = [
  "single line, Helvetica 14",
  "Helvetica 11, leading 1.2",
  "word by word, Helvetica 11",
  "justified, Times 10.5",
  "tight leading 1.05, Times 12",
  "mixed fonts and sizes",
  "Courier 9, leading 1.15",
  "scaled CTM",
];

const pdf = buildPdf([
  "BT /F1 14 Tf 60 780 Td (" + esc(line(0, 12)) + ") Tj ET",
  plain("F1", 11, 13.2, 30),
  wordByWord(11, 13.2, 30),
  justified(10.5, 12.6, 34),
  plain("F2", 12, 12.6, 30),
  mixed(),
  plain("F3", 9, 10.35, 40),
  scaled(),
]);

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get("theme") ?? "light";

const viewer = new PdfViewer();
viewer.onResizeCb = () => viewer.reflow();
const url = params.get("pdf") ?? URL.createObjectURL(new Blob([pdf], { type: "application/pdf" }));
await (viewer as unknown as { _openDoc(u: string): Promise<void> })._openDoc(url);
(window as unknown as { harness: unknown }).harness = { viewer, cases: CASES, ready: true };
