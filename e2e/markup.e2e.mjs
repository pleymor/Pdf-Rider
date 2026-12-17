#!/usr/bin/env node
// End-to-end check of text markup (highlight, underline, strike through) in
// the real viewer, in Chromium (see e2e/markup-harness.ts):
// - with the Highlight tool in hand, dragging over two lines marks them: one
//   annotation, one quad per line, on the text in PDF space; the selection
//   is cleared; the page shows the colour, and the text stays dark under it;
// - the mark can be selected with a click, recoloured and deleted, and its
//   canvas gives its memory back;
// - Underline draws under the line, Strike through across its middle;
// - text selected before picking the tool, across two pages, is marked on
//   both, one annotation per page.
//
// With --out DIR, the marked document and its marks are written there
// (markup-source.pdf, markup.json) for the Rust writer; --stage saved then
// opens the copies it saved and flattened (markup-saved.pdf,
// markup-flat.pdf) without PDF Rider's overlay, as another reader would, and
// checks that every mark shows there in its colour. e2e/markup.sh runs both.
//
//   node e2e/markup.e2e.mjs        (or: npm run e2e:markup)
//   e2e/markup.sh [OUT_DIR]        (with the Rust writer; from WSL, CARGO as for e2e/signature.sh)
//
// Env: CHROMIUM (browser binary; default: playwright-core's), SHOTS (folder
// for screenshots of the marked lines).
// Exit code 1 when a check fails.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5199, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const stage = arg("--stage") ?? "place";
const out = arg("--out") ? resolve(arg("--out")) : undefined;
if (out) mkdirSync(out, { recursive: true });

let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${what}`);
  if (!ok) failures++;
};

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
try {
  if (stage === "saved") {
    for (const file of ["markup-saved.pdf", "markup-flat.pdf"]) await checkSaved(file);
  } else {
    await place();
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(failures ? `${failures} check(s) failed` : "all checks passed");
process.exit(failures ? 1 : 0);

/** Opens the harness (on `pdf`, a local file, when given) at 100 %, its two pages drawn. */
async function open(pdf) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 1500 }, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => { console.error("page error:", e.message); failures++; });
  let query = "";
  if (pdf) {
    const bytes = readFileSync(pdf);
    await page.route("**/__local.pdf", (r) => r.fulfill({ body: bytes, contentType: "application/pdf" }));
    query = `?pdf=${encodeURIComponent(`${base}__local.pdf`)}`;
  }
  await page.goto(`${base}e2e/markup-harness.html${query}`);
  await page.waitForFunction(() => window.harness?.ready === true, null, { timeout: 30000 });
  await page.evaluate(() => window.harness.viewer.setScale(96 / 72));
  for (const n of [1, 2]) await pageReady(page, n);
  await page.waitForTimeout(200);
  return page;
}

/** Waits for page `n` drawn with its text layer. */
function pageReady(page, n) {
  return page.waitForFunction((n) => {
    const w = document.querySelector(`.page-wrapper[data-page="${n}"]`);
    return w?.querySelectorAll(".page-text-layer span").length >= 8 && w.querySelector(".page-canvas").width > 0;
  }, n, { timeout: 15000 });
}

/** Decodes a PNG screenshot in the page (as selection-metrics.mjs does). */
function decode(page, buf) {
  return page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext("2d");
    ctx.drawImage(bmp, 0, 0);
    return { width: bmp.width, height: bmp.height, data: Array.from(ctx.getImageData(0, 0, bmp.width, bmp.height).data) };
  }, buf.toString("base64"));
}

/** Every mark of markup.json shows, in its colour, in `file` opened without the overlay. */
async function checkSaved(file) {
  const marks = JSON.parse(readFileSync(join(out, "markup.json"), "utf8"));
  const page = await open(join(out, file));
  check(await page.evaluate(() => window.harness.store.isEmpty()), `${file}: nothing drawn by PDF Rider's overlay`);
  for (const [k, m] of marks.entries()) {
    await page.evaluate((n) => window.harness.viewer.goToPage(n, "instant"), m.page);
    await pageReady(page, m.page);
    await page.waitForTimeout(150);
    for (const [j, q] of m.quads.entries()) {
      // The quad's box on screen.
      const box = await page.evaluate(([n, q]) => {
        const pv = window.harness.viewer.pageViews[n - 1];
        const w = pv.wrapper.getBoundingClientRect();
        const pts = [0, 2, 4, 6].map((i) => pv.viewport.convertToViewportPoint(q[i], q[i + 1]));
        const xs = pts.map((p) => p[0] + w.left), ys = pts.map((p) => p[1] + w.top);
        return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
      }, [m.page, q]);
      const clip = { x: Math.floor(box.left), y: Math.floor(box.top), width: Math.ceil(box.right - box.left), height: Math.ceil(box.bottom - box.top) };
      const buf = await page.screenshot({ clip, animations: "disabled" });
      if (shots) writeFileSync(join(shots, `${file}-${k}-${j}.png`), buf);
      const img = await decode(page, buf);
      const { r, g, b } = m.color;
      // A line: its colour. A (yellow) highlight: multiplied onto white or a
      // grey scan, a yellow tint (blue well under red).
      const looks = m.style === "highlight"
        ? (pr, pg, pb) => pr - pb > 80
        : (pr, pg, pb) => Math.abs(pr - r) < 50 && Math.abs(pg - g) < 50 && Math.abs(pb - b) < 50;
      let near = 0;
      for (let i = 0; i < img.data.length; i += 4) if (looks(img.data[i], img.data[i + 1], img.data[i + 2])) near++;
      const share = near / (img.width * img.height);
      // A highlight covers its quad (but the glyphs); a line, a strip of it.
      const want = m.style === "highlight" ? 0.5 : 0.02;
      check(share >= want, `${file}: ${m.style} on page ${m.page} shows in its colour (${(share * 100).toFixed(0)} % of its quad)`);
    }
  }
  await page.close();
}

async function place() {
  const page = await open();

  /** Client box of the span of line `i` (0-based) on page `n`. */
  const span = (n, i) => page.evaluate(([n, i]) => {
    const want = window.harness.text(n, i);
    const s = [...document.querySelectorAll(`.page-wrapper[data-page="${n}"] .page-text-layer span`)].find((e) => e.textContent === want);
    const r = s.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }, [n, i]);
  const anns = () => page.evaluate(() => JSON.parse(JSON.stringify(window.harness.store.getAll())));
  const shot = async (box, name) => {
    const clip = { x: Math.floor(box.left) - 2, y: Math.floor(box.top) - 4, width: Math.ceil(box.width) + 4, height: Math.ceil(box.height) + 8 };
    const buf = await page.screenshot({ clip, animations: "disabled" });
    if (shots) writeFileSync(join(shots, `${name}.png`), buf);
    return decode(page, buf);
  };
  const drag = async (from, to) => {
    await page.mouse.move(from[0], from[1]);
    await page.mouse.down();
    await page.mouse.move(to[0], to[1], { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(100);
  };

  // ── 1. Highlight two lines with the tool in hand ───────────────────────────
  const l1 = await span(1, 0), l2 = await span(1, 1);
  const before = await shot(l1, "line1-before");
  await page.evaluate(() => window.harness.setTool("highlight"));
  await drag([l1.left + 1, (l1.top + l1.bottom) / 2], [(l2.left + l2.right) / 2, (l2.top + l2.bottom) / 2]);
  let list = await anns();
  check(list.length === 1, `one annotation for a two-line selection (${list.length})`);
  const hl = list[0];
  check(hl?.kind === "markup" && hl.style === "highlight" && hl.page === 1, "a highlight on page 1");
  check(hl?.quads.length === 2, `one quad per line (${hl?.quads.length})`);
  if (hl?.quads.length === 2) {
    const [q1, q2] = hl.quads;
    const { x, size, top, step } = await page.evaluate(() => window.harness.line);
    // Quad corners: UL, UR, LL, LR (x, y each), PDF space, y up.
    check(Math.abs(q1[0] - x) < 3, `line 1 starts at the text (x ${q1[0].toFixed(1)})`);
    check(q1[5] < top + 2 && q1[1] > top + size * 0.6, `line 1's quad holds its glyphs (y ${q1[5].toFixed(1)}–${q1[1].toFixed(1)}, baseline ${top})`);
    check(q2[5] < top - step + 2 && q2[1] > top - step + size * 0.6 && q2[1] < q1[5] + 1, "line 2's quad is the next line down");
    check(q2[2] < q1[2] - 50, "line 2 is marked up to where the drag ended");
  }
  check(await page.evaluate(() => getSelection().isCollapsed), "the selection is cleared once marked");
  const after = await shot(l1, "line1-highlighted");
  {
    // Pixels of the line: white paper turns yellow, the glyphs stay dark.
    let paper = 0, yellow = 0, darkBefore = 255, darkAfter = 255;
    for (let i = 0; i < before.data.length; i += 4) {
      const [r, g, b] = [before.data[i], before.data[i + 1], before.data[i + 2]];
      darkBefore = Math.min(darkBefore, (r + g + b) / 3);
      if (r > 245 && g > 245 && b > 245) {
        paper++;
        const [r2, g2, b2] = [after.data[i], after.data[i + 1], after.data[i + 2]];
        if (r2 > 200 && g2 > 150 && b2 < 90) yellow++;
      }
    }
    for (let i = 0; i < after.data.length; i += 4) darkAfter = Math.min(darkAfter, (after.data[i] + after.data[i + 1] + after.data[i + 2]) / 3);
    check(yellow > paper * 0.6, `the line is highlighted (${yellow} of ${paper} paper pixels yellow)`);
    check(darkAfter <= darkBefore + 25, `the text stays dark under it (darkest ${darkBefore.toFixed(0)} → ${darkAfter.toFixed(0)})`);
  }
  check(await page.evaluate(() => document.querySelector('.page-wrapper[data-page="2"] .page-markup-canvas').width === 0),
    "a page without markup keeps an empty markup canvas");

  // ── 2. Select it, recolour it, delete it ───────────────────────────────────
  await page.evaluate(() => window.harness.setTool("select"));
  await page.mouse.move((l1.left + l1.right) / 2, (l1.top + l1.bottom) / 2);
  await page.mouse.move((l1.left + l1.right) / 2 + 2, (l1.top + l1.bottom) / 2);
  await page.mouse.down();
  await page.mouse.up();
  check(await page.evaluate(() => window.harness.selected?.kind === "markup"), "a click on the highlight selects it");
  await page.evaluate(() => window.harness.recolor(0x1e, 0x8a, 0x4c));
  list = await anns();
  check(list[0]?.color.g === 0x8a && list[0]?.color.r === 0x1e, "it is recoloured");
  await page.keyboard.press("Delete");
  check((await anns()).length === 0, "Delete removes it");
  check(await page.evaluate(() => document.querySelector('.page-wrapper[data-page="1"] .page-markup-canvas').width === 0),
    "its canvas gives its memory back");

  // ── 3. Underline and strike through ────────────────────────────────────────
  for (const [tool, i, inBand, colour] of [
    ["underline", 2, [0.7, 1.0], (r, g, b) => g > r + 40 && g > b + 20],
    ["strikeout", 3, [0.35, 0.8], (r, g, b) => r > g + 60 && r > b + 30],
  ]) {
    const l = await span(1, i);
    await page.evaluate((t) => window.harness.setTool(t), tool);
    await drag([l.left + 1, (l.top + l.bottom) / 2], [l.right - 1, (l.top + l.bottom) / 2]);
    const made = (await anns()).at(-1);
    check(made?.style === tool && made.quads.length === 1, `${tool}: one line marked`);
    const img = await shot(l, `line${i + 1}-${tool}`);
    // Rows of the line box holding the line's colour, as shares of its height.
    const rows = [];
    for (let y = 0; y < img.height; y++) {
      let n = 0;
      for (let x = 0; x < img.width; x++) {
        const k = (y * img.width + x) * 4;
        if (colour(img.data[k], img.data[k + 1], img.data[k + 2])) n++;
      }
      if (n > img.width * 0.5) rows.push((y - 4) / l.height);
    }
    check(rows.length > 0 && rows.every((r) => r >= inBand[0] && r <= inBand[1]),
      `${tool}: a line across the text at ${rows.map((r) => r.toFixed(2)).join(", ") || "nowhere"} of its height (expected ${inBand.join("–")})`);
  }

  // ── 4. Text selected first, then the tool: across two pages ────────────────
  await page.evaluate(() => window.harness.setTool("select"));
  const count = (await anns()).length;
  await page.evaluate(() => {
    const spans = (n) => [...document.querySelectorAll(`.page-wrapper[data-page="${n}"] .page-text-layer span`)];
    const r = document.createRange();
    r.setStart(spans(1).at(-1).firstChild, 0);
    r.setEnd(spans(2)[0].firstChild, 10);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    window.harness.setTool("highlight");
  });
  const two = (await anns()).slice(count);
  check(two.length === 2 && two[0].page === 1 && two[1].page === 2 && two.every((a) => a.quads.length === 1),
    `a selection across two pages: one mark on each (${two.map((a) => `p${a.page}×${a.quads.length}`).join(", ")})`);
  // Each the height of a line, on its text: not the box of a page or layer.
  check(two.every((a) => a.height < 30 && a.width < 400),
    `…each on its line only (${two.map((a) => `${a.width.toFixed(0)}×${a.height.toFixed(0)} pt`).join(", ")})`);

  // ── 5. Recognized text (OCR): invisible words under a scanned picture ──────
  await page.evaluate(() => { window.harness.setTool("select"); window.harness.viewer.goToPage(3, "instant"); });
  await pageReady(page, 3);
  await page.waitForTimeout(200);
  const before3 = (await anns()).length;
  const words = await page.evaluate(() => [...document.querySelectorAll('.page-wrapper[data-page="3"] .page-text-layer span')]
    .slice(0, 3).map((e) => { const r = e.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; }));
  await page.evaluate(() => window.harness.setTool("highlight"));
  await drag([words[0].left + 1, (words[0].top + words[0].bottom) / 2], [words[2].right - 1, (words[2].top + words[2].bottom) / 2]);
  const ocr = (await anns()).slice(before3);
  check(ocr.length === 1 && ocr[0].page === 3 && ocr[0].quads.length === 1,
    `recognized (invisible) text can be highlighted (${ocr.map((a) => `p${a.page}×${a.quads.length}`).join(", ") || "nothing marked"})`);
  if (ocr.length === 1) {
    const q = ocr[0].quads[0];
    const { x, top } = await page.evaluate(() => window.harness.line);
    check(Math.abs(q[0] - x) < 3 && q[5] < top + 2 && q[1] > top + 6, `…on the recognized words (x ${q[0].toFixed(0)}, y ${q[5].toFixed(0)}–${q[1].toFixed(0)})`);
  }

  // For the Rust writer (stage saved): the document and its marks.
  if (out) {
    const b64 = await page.evaluate(() => window.harness.pdfBase64);
    writeFileSync(join(out, "markup-source.pdf"), Buffer.from(b64, "base64"));
    writeFileSync(join(out, "markup.json"), JSON.stringify(await anns(), null, 1));
  }
  await page.close();
}
