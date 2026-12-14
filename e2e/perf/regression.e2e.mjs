#!/usr/bin/env node
// Performance regression check of the viewer (docs/perf-checkup.md), headless
// and quick enough for CI. On synthetic PDFs built on the fly:
//
//   memory   text-200p scrolled to its end: the canvases held stay bounded
//            (only the pages near the screen keep their pixels)
//   blank    text-200p scrolled at 6000 px/s: pages are drawn ahead of the
//            screen, so few frames show a blank page
//   sizes    mixed-120p (pages of five sizes) opened at page 80: the pages
//            are laid out before all sizes are read; once read, every page has
//            its real size and the page on screen has not moved
//   layers   form-1p (text, a link, a form field): the text, link and form
//            layers, built after the page is drawn, are there; after three
//            quick zooms there is one set of them, at the final size
//
//   node e2e/perf/regression.e2e.mjs
// Env: CHROMIUM (browser binary), DPR (default 1.5).
// Thresholds are loose (main before the fix: 3000 MiB held, 27 % blank
// frames) so that a slow machine does not fail them; a regression does.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { readFileSync, existsSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const MAX_CANVAS_MIB = 250;
const MAX_BLANK_PCT = 10;
const MAX_SHIFT_PX = 2;

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fixtureDir = join(root, "e2e/out/perf-fixtures");
const needed = ["text-200p.pdf", "mixed-120p.pdf", "form-1p.pdf"];
if (needed.some((f) => !existsSync(join(fixtureDir, f)))) {
  execFileSync(process.execPath, [join(root, "e2e/perf/make-fixtures.mjs"), ...needed], { stdio: "inherit" });
}

const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5203, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

async function openPage(file) {
  const bytes = readFileSync(join(fixtureDir, file));
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: Number(process.env.DPR || 1.5) });
  page.on("pageerror", (e) => failures.push(`page error: ${e.message}`));
  await page.route("**/__doc.pdf*", (r) => r.fulfill({ body: bytes, contentType: "application/pdf" }));
  await page.goto(`${base}e2e/perf/perf-harness.html`);
  await page.waitForFunction(() => window.ready === true, null, { timeout: 30000 });
  return page;
}

try {
  // ── memory and blank frames ────────────────────────────────────────────────
  {
    const page = await openPage("text-200p.pdf");
    await page.evaluate((u) => window.perf.open(u), `${base}__doc.pdf?t=0`);
    const fast = await page.evaluate(() => window.perf.scroll(6000, 8000));
    check(fast.blankFramePct <= MAX_BLANK_PCT, `text-200p at 6000 px/s: blank page in ${fast.blankFramePct.toFixed(0)} % of frames (max ${MAX_BLANK_PCT} %)`);
    await page.evaluate((u) => window.perf.open(u), `${base}__doc.pdf?t=1`);
    const all = await page.evaluate(() => window.perf.scroll(20000, 60000));
    check(all.maxCanvasMiB <= MAX_CANVAS_MIB && all.canvasMiBAfter <= MAX_CANVAS_MIB,
      `text-200p scrolled to the end: canvases hold at most ${all.maxCanvasMiB.toFixed(0)} MiB, ${all.canvasMiBAfter.toFixed(0)} MiB after (max ${MAX_CANVAS_MIB})`);
    await page.close();
  }

  // ── lazy page sizes ────────────────────────────────────────────────────────
  {
    const page = await openPage("mixed-120p.pdf");
    const r = await page.evaluate(async ([url, target]) => {
      const viewer = window.viewer;
      const scroller = viewer.scroller;
      const frame = () => new Promise((res) => requestAnimationFrame(res));
      await viewer._openDoc(url, undefined, { scale: viewer.scale, rotation: 0, page: target });
      const topOf = () => viewer.pageViews[target - 1].wrapper.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      const top0 = topOf();
      let maxShift = 0;
      // Until every size is read and every render is done.
      const t = performance.now();
      let quiet = 0;
      while (performance.now() - t < 20000 && quiet < 30) {
        await frame();
        maxShift = Math.max(maxShift, Math.abs(topOf() - top0));
        quiet = (viewer.queue?.size ?? 0) === 0 && (viewer.active ?? 0) === 0 ? quiet + 1 : 0;
      }
      await new Promise((res) => setTimeout(res, 500));
      maxShift = Math.max(maxShift, Math.abs(topOf() - top0));
      // Every page laid out at its real size.
      let wrong = 0;
      for (let n = 1; n <= viewer.pageCount; n++) {
        const vp = (await viewer.document.getPage(n)).getViewport({ scale: viewer.scale });
        const w = viewer.pageViews[n - 1].wrapper;
        if (Math.abs(parseFloat(w.style.width) - Math.round(vp.width)) > 1 || Math.abs(parseFloat(w.style.height) - Math.round(vp.height)) > 1) wrong++;
      }
      return { maxShift, wrong, pages: viewer.pageCount };
    }, [`${base}__doc.pdf?t=0`, 80]);
    check(r.wrong === 0, `mixed-120p: ${r.pages - r.wrong} of ${r.pages} pages laid out at their real size`);
    check(r.maxShift <= MAX_SHIFT_PX, `mixed-120p opened at page 80: the page moved by ${r.maxShift.toFixed(1)} px while sizes were read (max ${MAX_SHIFT_PX})`);
    await page.close();
  }

  // ── text, link and form layers (built after the page is drawn) ─────────────
  {
    const page = await openPage("form-1p.pdf");
    const r = await page.evaluate(async (url) => {
      const viewer = window.viewer;
      const idle = async () => {
        const frame = () => new Promise((res) => requestAnimationFrame(res));
        let quiet = 0;
        for (const t = performance.now(); performance.now() - t < 20000 && quiet < 30;) {
          await frame();
          quiet = (viewer.queue?.size ?? 0) === 0 && (viewer.active ?? 0) === 0 ? quiet + 1 : 0;
        }
        await new Promise((res) => setTimeout(res, 800)); // layers wait for an idle moment (≤ 300 ms)
      };
      const layers = () => {
        const v = viewer.pageViews[0];
        return {
          text: v.textLayer.textContent.includes("INVOICE 2026-0042"),
          spans: v.textLayer.querySelectorAll("span").length,
          // Link areas (no href: a click opens the URL), as page fractions.
          links: [...v.linkLayer.querySelectorAll("a")].map((a) => [a.style.left, a.style.top, a.style.width]
            .map((x, k) => (parseFloat(x) / (k === 1 ? v.wrapper.clientHeight : v.wrapper.clientWidth)).toFixed(2)).join(",")).join(" "),
          fields: [...v.formLayer.querySelectorAll("input, textarea, select")].map((f) => f.value).join(" "),
          width: Math.round(parseFloat(v.textLayer.style.width) || v.textLayer.getBoundingClientRect().width),
          pageWidth: Math.round(v.wrapper.getBoundingClientRect().width),
        };
      };
      await viewer._openDoc(url, undefined, { scale: 1, rotation: 0, page: 1 });
      await idle();
      const once = layers();
      // Zoom three times without waiting: only the last render may build them.
      void viewer.setScale(1.2); void viewer.setScale(1.4); void viewer.setScale(1.6);
      await idle();
      return { once, zoomed: layers() };
    }, `${base}__doc.pdf?t=0`);
    check(r.once.text && r.once.spans > 0, `form-1p: text layer built (${r.once.spans} spans)`);
    check(r.once.links !== "", `form-1p: link layer built (areas ${r.once.links || "none"})`);
    check(r.once.fields === "2026-0042", `form-1p: form layer built (field value "${r.once.fields}")`);
    check(r.zoomed.spans === r.once.spans && r.zoomed.links === r.once.links && r.zoomed.fields === r.once.fields,
      `after three quick zooms: one set of layers (${r.zoomed.spans} spans, links ${r.zoomed.links === r.once.links ? "at the same place" : `moved: ${r.zoomed.links}`}, fields "${r.zoomed.fields}")`);
    check(Math.abs(r.zoomed.width - r.zoomed.pageWidth) <= 2, `after three quick zooms: text layer at the final size (${r.zoomed.width} px for a ${r.zoomed.pageWidth} px page)`);
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
if (failures.length) { console.error(`\n${failures.length} check(s) failed`); process.exit(1); }
console.log("\nall perf checks passed");
