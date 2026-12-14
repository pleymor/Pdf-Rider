#!/usr/bin/env node
// Builds the synthetic PDFs of the performance benchmark (docs/perf-checkup.md)
// into e2e/out/perf-fixtures/ (git-ignored). Deterministic: same bytes on every
// run, so measurements can be compared between branches.
//
//   node e2e/perf/make-fixtures.mjs
//
// Fixtures (all A4 unless said otherwise):
//   invoice-1p.pdf      1 page: header, 40-row table with rules, a link
//   form-1p.pdf         the same with a text form field
//   text-30p.pdf        30 pages of dense text (~330 text runs a page)
//   text-200p.pdf       200 pages of the same
//   text-1000p.pdf      1000 pages (to show what scales with the page count)
//   scan-20p.pdf        20 pages, each a 300 dpi RGB JPEG (2480×3508), like a scan
//   a0-vector.pdf       1 A0 page (2384×3370 pt), 40 000 line segments + 2 000 labels
//   annotated-200p.pdf  text-200p plus PDF Rider's own editable annotation
//                       (CCAnnot catalog entry + a burn stream), so that opening
//                       it goes through strip_annotation_streams
//   mixed-120p.pdf      120 text pages of mixed sizes (A4, A4 landscape, A5,
//                       Letter, A3): pages are laid out before their sizes are
//                       all known, so the viewer must resize them without jumps
//
// Arguments: only build the fixtures named (e.g. text-200p.pdf mixed-120p.pdf).
// Content streams are Flate-compressed, as in real files.
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const outDir = join(root, "e2e/out/perf-fixtures");
mkdirSync(outDir, { recursive: true });

// ── Minimal PDF writer ──────────────────────────────────────────────────────

class Pdf {
  constructor() { this.objs = []; }
  /** Reserve an object number; fill it later with set(). */
  reserve() { this.objs.push(null); return this.objs.length; }
  set(n, body) { this.objs[n - 1] = body; return n; }
  add(body) { return this.set(this.reserve(), body); }
  stream(dict, data, { flate = true } = {}) {
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, "latin1");
    const bytes = flate ? deflateSync(raw) : raw;
    const filter = flate ? " /Filter /FlateDecode" : "";
    return this.add([Buffer.from(`<< ${dict}${filter} /Length ${bytes.length} >>\nstream\n`, "latin1"), bytes, Buffer.from("\nendstream", "latin1")]);
  }
  build(rootRef) {
    const parts = [Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1")];
    let len = parts[0].length;
    const offsets = [];
    this.objs.forEach((o, i) => {
      offsets.push(len);
      const chunks = [Buffer.from(`${i + 1} 0 obj\n`, "latin1"), ...(Array.isArray(o) ? o : [Buffer.from(o, "latin1")]), Buffer.from("\nendobj\n", "latin1")];
      for (const c of chunks) { parts.push(c); len += c.length; }
    });
    let xref = `xref\n0 ${this.objs.length + 1}\n0000000000 65535 f \n`;
    for (const off of offsets) xref += `${String(off).padStart(10, "0")} 00000 n \n`;
    xref += `trailer\n<< /Size ${this.objs.length + 1} /Root ${rootRef} 0 R >>\nstartxref\n${len}\n%%EOF\n`;
    parts.push(Buffer.from(xref, "latin1"));
    return Buffer.concat(parts);
  }
}

/** A document skeleton: pages built by `pageFn(pdf, i)` → { content, resources, annots?, box? }. */
function makeDoc(count, pageFn, { onPages } = {}) {
  const pdf = new Pdf();
  const catalog = pdf.reserve();
  const pages = pdf.reserve();
  const font = pdf.add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const fontB = pdf.add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const kids = [];
  for (let i = 0; i < count; i++) {
    const { content, xobjects = "", annots = "", box = "0 0 595 842", extraContents = [] } = pageFn(pdf, i);
    const c = pdf.stream("", content);
    const contents = extraContents.length ? `[${[c, ...extraContents].map((n) => `${n} 0 R`).join(" ")}]` : `${c} 0 R`;
    kids.push(pdf.add(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [${box}] /Resources << /Font << /F1 ${font} 0 R /F2 ${fontB} 0 R >>${xobjects ? ` /XObject << ${xobjects} >>` : ""} >> /Contents ${contents}${annots ? ` /Annots [${annots}]` : ""} >>`));
  }
  const extraCatalog = onPages?.(pdf, kids) ?? "";
  pdf.set(pages, `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`);
  pdf.set(catalog, `<< /Type /Catalog /Pages ${pages} 0 R ${extraCatalog} >>`);
  return pdf.build(catalog);
}

// Deterministic pseudo-random numbers.
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

const WORDS = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat duis aute irure in reprehenderit voluptate velit esse cillum fugiat nulla pariatur excepteur sint occaecat cupidatat non proident sunt culpa qui officia deserunt mollit anim id est laborum".split(" ");
const esc = (t) => t.replace(/[\\()]/g, (c) => "\\" + c);

/** A page of dense body text: 55 lines, each drawn as 6 runs (≈330 text items). */
function textPage(i) {
  const r = rng(1000 + i);
  const ops = [`BT /F2 14 Tf 50 800 Td (${esc(`Chapter ${Math.floor(i / 10) + 1} - page ${i + 1}`)}) Tj ET`];
  for (let l = 0; l < 55; l++) {
    const y = 770 - l * 13;
    let x = 50;
    for (let run = 0; run < 6; run++) {
      const n = 2 + Math.floor(r() * 3);
      const words = Array.from({ length: n }, () => WORDS[Math.floor(r() * WORDS.length)]).join(" ") + " ";
      ops.push(`BT /F1 10 Tf ${x} ${y} Td (${esc(words)}) Tj ET`);
      x += words.length * 4.6;
      if (x > 520) break;
    }
  }
  if (i % 7 === 0) ops.push(`BT /F1 10 Tf 50 40 Td (See https://example.org/docs/page-${i + 1} for details) Tj ET`);
  return ops.join("\n");
}

const MIXED_BOXES = ["0 0 595 842", "0 0 842 595", "0 0 420 595", "0 0 612 792", "0 0 842 1191"];
/** Text pages of sizes that change along the document (page 1 is A4). */
function mixedDoc(count) {
  return makeDoc(count, (_pdf, i) => ({ content: textPage(i), box: MIXED_BOXES[i < 3 ? 0 : (i * 7) % MIXED_BOXES.length] }));
}

function textDoc(count, opts) {
  return makeDoc(count, (_pdf, i) => ({ content: textPage(i) }), opts);
}

function invoice({ field = false } = {}) {
  let widget = 0;
  return makeDoc(1, (pdf) => {
    const ops = ["BT /F2 22 Tf 50 790 Td (INVOICE 2026-0042) Tj ET", "BT /F1 10 Tf 50 770 Td (ACME Supplies - 12 rue Exemple - 75000 Paris) Tj ET"];
    ops.push("0.5 w 0.6 G");
    for (let row = 0; row < 40; row++) {
      const y = 720 - row * 15;
      ops.push(`50 ${y - 4} m 545 ${y - 4} l S`);
      const cells = [`Item ${row + 1}`, `Description of item ${row + 1}`, `${(row % 7) + 1}`, `${(12.5 * (row + 1)).toFixed(2)} EUR`];
      [50, 120, 400, 460].forEach((x, k) => ops.push(`BT /F1 9 Tf ${x} ${y} Td (${esc(cells[k])}) Tj ET`));
    }
    ops.push("BT /F2 12 Tf 400 90 Td (Total: 10 250.00 EUR) Tj ET", "BT /F1 9 Tf 50 60 Td (Pay at https://example.org/pay/2026-0042) Tj ET");
    const link = pdf.add("<< /Type /Annot /Subtype /Link /Rect [50 55 300 70] /Border [0 0 0] /A << /S /URI /URI (https://example.org/pay/2026-0042) >> >>");
    if (field) widget = pdf.add("<< /Type /Annot /Subtype /Widget /FT /Tx /T (reference) /V (2026-0042) /Rect [400 755 545 775] /F 4 /DA (/F1 10 Tf 0 g) >>");
    return { content: ops.join("\n"), annots: field ? `${link} 0 R ${widget} 0 R` : `${link} 0 R` };
  }, field ? { onPages: () => `/AcroForm << /Fields [${widget} 0 R] /DA (/F1 10 Tf 0 g) >>` } : {});
}

function a0Vector() {
  return makeDoc(1, () => {
    const r = rng(7);
    const ops = ["0.3 w 0 0 0.6 RG"];
    for (let k = 0; k < 40000; k++) {
      const x = r() * 2384, y = r() * 3370;
      ops.push(`${x.toFixed(1)} ${y.toFixed(1)} m ${(x + (r() - 0.5) * 80).toFixed(1)} ${(y + (r() - 0.5) * 80).toFixed(1)} l S`);
    }
    for (let k = 0; k < 2000; k++) ops.push(`BT /F1 7 Tf ${(r() * 2300).toFixed(1)} ${(r() * 3350).toFixed(1)} Td (R-${k}) Tj ET`);
    return { content: ops.join("\n"), box: "0 0 2384 3370" };
  });
}

async function scanned(count) {
  // JPEGs made by Chromium's encoder: a white page, dark "text lines" and
  // sensor noise, like a 300 dpi colour scan of a printed page.
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  const page = await browser.newPage();
  const jpegs = [];
  for (let k = 0; k < 4; k++) {
    const b64 = await page.evaluate((seed) => {
      const W = 2480, H = 3508;
      const c = document.createElement("canvas"); c.width = W; c.height = H;
      const g = c.getContext("2d");
      let s = seed;
      const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
      g.fillStyle = "#f7f5ef"; g.fillRect(0, 0, W, H);
      g.fillStyle = "#222";
      for (let y = 250; y < H - 250; y += 52) {
        let x = 220;
        while (x < W - 300) { const w = 40 + r() * 160; g.fillRect(x, y, w, 26 + r() * 6); x += w + 18 + r() * 10; }
      }
      const img = g.getImageData(0, 0, W, H);
      for (let i = 0; i < img.data.length; i += 4) { const n = (r() - 0.5) * 24; img.data[i] += n; img.data[i + 1] += n; img.data[i + 2] += n; }
      g.putImageData(img, 0, 0);
      return c.toDataURL("image/jpeg", 0.8).split(",")[1];
    }, 42 + k);
    jpegs.push(Buffer.from(b64, "base64"));
  }
  await browser.close();
  return makeDoc(count, (pdf, i) => {
    const im = pdf.stream("/Type /XObject /Subtype /Image /Width 2480 /Height 3508 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode", jpegs[i % 4], { flate: false });
    // stream() adds /Filter only when flate; DCTDecode is in the dict here.
    return { content: "q 595 0 0 842 0 0 cm /Im0 Do Q", xobjects: `/Im0 ${im} 0 R` };
  });
}

function annotated(count) {
  let burn = 0;
  return makeDoc(count, (pdf, i) => {
    const extra = [];
    if (i === 0) {
      burn = pdf.stream("", "q 1 0 0 RG 2 w 100 600 200 100 re S Q");
      extra.push(burn);
    }
    return { content: textPage(i), extraContents: extra };
  }, {
    onPages(pdf) {
      const meta = JSON.stringify({
        annotations: [{ kind: "rect", page: 1, x: 100, y: 142, width: 200, height: 100, color: { r: 255, g: 0, b: 0 }, strokeWidth: 2 }],
        stream_ids: { 1: [burn, 0] },
      });
      return `/CCAnnot ${pdf.stream("", meta, { flate: false })} 0 R`;
    },
  });
}

const fixtures = {
  "invoice-1p.pdf": () => invoice(),
  "form-1p.pdf": () => invoice({ field: true }),
  "text-30p.pdf": () => textDoc(30),
  "text-200p.pdf": () => textDoc(200),
  "text-1000p.pdf": () => textDoc(1000),
  "scan-20p.pdf": () => scanned(20),
  "a0-vector.pdf": () => a0Vector(),
  "annotated-200p.pdf": () => annotated(200),
  "mixed-120p.pdf": () => mixedDoc(120),
};

const only = process.argv.slice(2);
for (const [name, make] of Object.entries(fixtures)) {
  if (only.length && !only.includes(name)) continue;
  const bytes = await make();
  writeFileSync(join(outDir, name), bytes);
  console.log(`${name.padEnd(20)} ${(bytes.length / 1024).toFixed(0).padStart(7)} KiB`);
}
