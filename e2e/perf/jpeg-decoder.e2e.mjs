#!/usr/bin/env node
// Browser JPEG decoding vs pdf.js's own (docs/perf-checkup.md, recommendation
// 1): for each JPEG variant (e2e/perf/jpeg-variants.py), builds a one-page PDF
// showing it, renders the page with pdf.js's decoder, with the browser's
// (ImageDecoder) as is, and with the app's worker (the browser's decoder,
// guarded: src/jpeg-decoder-guard.ts), and compares the pixels with pdf.js's.
// Fails if the app's render differs by more than JPEG decoders do among
// themselves (IDCT rounding, chroma upsampling): a colour conversion, an
// orientation or a mask gone wrong differs far more. The unguarded column
// shows what the guard is for.
//
//   python3 e2e/perf/jpeg-variants.py e2e/out/jpeg-variants    (Pillow)
//   node e2e/perf/jpeg-decoder.e2e.mjs [variants dir]
//
// Writes the three renders of each variant as PNG next to the JPEGs
// (.js.png, .raw.png, .app.png), to look at.
// Env: CHROMIUM (browser binary).
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { readFileSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// Same image, two decoders: at most this mean / 99.9th percentile difference
// (0–255, per channel, worst channel).
const MAX_MEAN = 3;
const MAX_P999 = 24;

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const dir = resolve(process.argv[2] || join(root, "e2e/out/jpeg-variants"));
const variants = JSON.parse(readFileSync(join(dir, "variants.json"), "utf8"));

/** A one-page PDF, page size = image size in points, showing the JPEG. */
function pdfFor(v) {
  const jpeg = readFileSync(join(dir, v.file));
  const objs = [];
  const add = (parts) => { objs.push(parts); return objs.length; };
  const buf = (s) => Buffer.from(s, "latin1");
  let extra = v.extra;
  if (extra === "SMASK") {
    // A soft mask: a radial falloff, transparent towards the corners.
    const m = Buffer.alloc(v.width * v.height);
    for (let y = 0; y < v.height; y++) for (let x = 0; x < v.width; x++) {
      const dx = (x - v.width / 2) / (v.width / 2), dy = (y - v.height / 2) / (v.height / 2);
      m[y * v.width + x] = Math.max(0, Math.min(255, Math.round(255 * (1.3 - Math.hypot(dx, dy)))));
    }
    const z = deflateSync(m);
    const sm = add([buf(`<< /Type /XObject /Subtype /Image /Width ${v.width} /Height ${v.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${z.length} >>\nstream\n`), z, buf("\nendstream")]);
    extra = `/SMask ${sm} 0 R`;
  }
  const im = add([buf(`<< /Type /XObject /Subtype /Image /Width ${v.width} /Height ${v.height} /ColorSpace ${v.colorSpace} /BitsPerComponent 8 /Filter /DCTDecode ${extra} /Length ${jpeg.length} >>\nstream\n`), jpeg, buf("\nendstream")]);
  const content = `q 0.5 0.5 0.5 rg 0 0 ${v.width} ${v.height} re f Q q ${v.width} 0 0 ${v.height} 0 0 cm /Im0 Do Q`;
  const c = add([buf(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)]);
  const pages = objs.length + 2;
  const page = add([buf(`<< /Type /Page /Parent ${pages} 0 R /MediaBox [0 0 ${v.width} ${v.height}] /Resources << /XObject << /Im0 ${im} 0 R >> >> /Contents ${c} 0 R >>`)]);
  add([buf(`<< /Type /Pages /Kids [${page} 0 R] /Count 1 >>`)]);
  const cat = add([buf(`<< /Type /Catalog /Pages ${pages} 0 R >>`)]);
  const parts = [buf("%PDF-1.7\n")];
  let len = parts[0].length;
  const offs = [];
  objs.forEach((o, i) => {
    offs.push(len);
    for (const p of [buf(`${i + 1} 0 obj\n`), ...o, buf("\nendobj\n")]) { parts.push(p); len += p.length; }
  });
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offs) xref += `${String(o).padStart(10, "0")} 00000 n \n`;
  parts.push(buf(`${xref}trailer\n<< /Size ${objs.length + 1} /Root ${cat} 0 R >>\nstartxref\n${len}\n%%EOF\n`));
  return Buffer.concat(parts);
}

const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5204, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const failures = [];
try {
  const page = await browser.newPage();
  page.on("pageerror", (e) => failures.push(`page error: ${e.message}`));
  if (process.env.DEBUG) page.on("console", (m) => console.error("console:", m.text()));
  const pdfs = new Map(variants.map((v) => [v.name, pdfFor(v)]));
  await page.route("**/__jpeg/*", (r) => r.fulfill({ body: pdfs.get(r.request().url().split("/").pop().replace(/\.pdf.*$/, "")), contentType: "application/pdf" }));
  // A first round warms Vite up: when it meets the workers' dependencies it
  // reloads the page once, which can leave that first call unanswered.
  const compare = (u, scale, ms) => Promise.race([
    page.evaluate(([u, s]) => window.compare(u, s), [u, scale]),
    new Promise((_, reject) => setTimeout(() => reject(new Error(`no answer in ${ms / 1000} s for ${u}`)), ms)),
  ]);
  for (let attempt = 0; ; attempt++) {
    await page.goto(`${base}e2e/perf/jpeg-harness.html`);
    await page.waitForFunction(() => window.ready === true, null, { timeout: 30000 });
    try {
      await compare(`${base}__jpeg/${variants[0].name}.pdf`, 0.1, 30000);
      break;
    } catch (e) {
      if (attempt >= 2) throw e;
      await page.waitForLoadState("load");
    }
  }
  const cell = (r) => `${(r.usedImageDecoder ? "browser" : "pdf.js").padEnd(8)} ${r.meanDiff.toFixed(2).padStart(6)} ${String(r.p999).padStart(5)} ${String(r.maxDiff).padStart(4)}`;
  console.log(`${"variant".padEnd(22)} ${"unguarded: decoder  mean p99.9  max".padEnd(36)} | ${"app worker: decoder  mean p99.9  max".padEnd(37)} | pdf.js / app ms | verdict`);
  for (const v of variants) {
    const r = await compare(`${base}__jpeg/${v.name}.pdf`, 1, 120000);
    for (const k of ["js", "raw", "app"]) writeFileSync(join(dir, `${v.name}.${k}.png`), Buffer.from(r[`${k}Png`].split(",")[1], "base64"));
    const ok = r.app.sameSize && r.app.meanDiff <= MAX_MEAN && r.app.p999 <= MAX_P999;
    if (!ok) failures.push(v.name);
    console.log(`${v.name.padEnd(22)} ${"".padEnd(11)}${cell(r.raw)} | ${"".padEnd(12)}${cell(r.app)} | ${r.jsMs.toFixed(0).padStart(6)} / ${r.appMs.toFixed(0).padStart(4)} | ${ok ? "same" : "DIFFERENT"}`);
  }
} finally {
  await browser.close();
  await server.close();
}
if (failures.length) { console.error(`\ndifferent with the browser's decoder: ${failures.join(", ")}`); process.exit(1); }
console.log(`\nall ${variants.length} variants render the same with the app's worker (PNG of the renders in ${dir})`);
