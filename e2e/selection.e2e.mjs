#!/usr/bin/env node
// End-to-end check that a text selection paints as one even highlight: no
// place of the page where the highlight is drawn twice (overlapping text
// spans, or a second highlight on top of the first) and so shows darker.
//
// It opens the real PdfViewer in Chromium on synthetic pages (see
// e2e/selection-harness.ts), selects all the text of a page, and compares a
// screenshot of the page with and without the selection. On the pixels that
// are white without the selection, the selection darkens each colour channel
// by a fixed amount where it is painted once; where it is painted twice the
// drop is about twice as large. The check counts the pixels darkened clearly
// more than the usual (most frequent) drop.
//
//   node e2e/selection.e2e.mjs        (or: npm run e2e:selection)
//
// Env: CHROMIUM (browser binary; default: playwright-core's), SHOTS (folder
// for screenshots of each selected page), PDF (path of a local PDF to check
// instead of the synthetic one; it is only read, and only by the browser),
// QUICK=1 (one zoom, one pixel ratio, light theme only).
// Exit code 1 when a selection paints any doubled area.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { highlightStats, textLayerStructure } from "./selection-metrics.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5199, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

/** Doubled pixels allowed, as a share of the highlighted pixels (antialiasing noise). */
const MAX_DOUBLED = 0.002;
/** Share of the page's text pixels that must stay dark under the highlight. */
const MIN_TEXT_KEPT = 0.95;

const quick = process.env.QUICK === "1";
const dprs = quick ? [1] : [1, 1.25, 1.5];
const zooms = quick ? [1] : [1, 1.5, 0.8];
const themes = quick ? ["light"] : ["light", "dark"];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
let failed = false;
try {
  for (const theme of themes) for (const dpr of dprs) {
    const page = await browser.newPage({ viewport: { width: 1100, height: 1000 }, deviceScaleFactor: dpr });
    page.on("pageerror", (e) => { console.error("page error:", e.message); failed = true; });
    let query = `?theme=${theme}`;
    if (process.env.PDF) {
      const bytes = readFileSync(process.env.PDF);
      await page.route("**/__local.pdf", (r) => r.fulfill({ body: bytes, contentType: "application/pdf" }));
      query += `&pdf=${encodeURIComponent(`${base}__local.pdf`)}`;
    }
    await page.goto(`${base}e2e/selection-harness.html${query}`);
    await page.waitForFunction(() => window.harness?.ready === true, null, { timeout: 30000 });
    const count = await page.evaluate(() => window.harness.viewer.pageCount);
    const names = await page.evaluate(() => window.harness.cases);

    for (const zoom of zooms) {
      await page.evaluate((z) => window.harness.viewer.setScale(z * 96 / 72), zoom);
      for (let n = 1; n <= count; n++) {
        const label = `${process.env.PDF ? `page ${n}` : names[n - 1]} @${Math.round(zoom * 100)}% dpr ${dpr} ${theme}`;
        await page.evaluate((n) => { getSelection().removeAllRanges(); window.harness.viewer.goToPage(n, "instant"); }, n);
        // The page drawn at this zoom with its text layer built.
        await page.waitForFunction(({ n, zoom }) => {
          const w = document.querySelector(`.page-wrapper[data-page="${n}"]`);
          const layer = w?.querySelector(".page-text-layer");
          const canvas = w?.querySelector(".page-canvas");
          return layer && layer.querySelector("span") && canvas.width > 0 &&
            Math.abs(parseFloat(layer.style.width) - parseFloat(canvas.style.width)) < 1 &&
            Math.abs(parseFloat(canvas.style.width) - 595 * zoom * 96 / 72) < 2;
        }, { n, zoom }, { timeout: 15000 });
        await page.waitForTimeout(150);
        const wrapper = page.locator(`.page-wrapper[data-page="${n}"]`);
        const before = await wrapper.screenshot({ animations: "disabled" });
        await page.evaluate((n) => {
          const layer = document.querySelector(`.page-wrapper[data-page="${n}"] .page-text-layer`);
          const range = document.createRange();
          range.selectNodeContents(layer);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
        }, n);
        await page.waitForTimeout(100);
        const after = await wrapper.screenshot({ animations: "disabled" });
        if (shots) writeFileSync(join(shots, `${theme}-dpr${dpr}-z${Math.round(zoom * 100)}-p${n}.png`), after);

        const r = await highlightStats(page, before, after);
        const st = await textLayerStructure(page, "#viewer-scroll");
        const ok = r.tinted > 0 && r.share <= MAX_DOUBLED && r.textKept >= MIN_TEXT_KEPT && st.extraLayers === 0 && st.duplicates === 0;
        if (!ok) failed = true;
        console.log(`${ok ? "PASS" : "FAIL"} ${label}: ${r.tinted ? `${(r.share * 100).toFixed(2)} % of the highlight painted twice (${r.doubled}/${r.tinted} px, usual drop ${r.mode}, max ${r.max}), text kept ${(r.textKept * 100).toFixed(1)} %` : "nothing highlighted"}, ${st.layers} text layer(s) for ${st.pages} pages, ${st.duplicates} repeated spans`);
      }
    }

    // A selection made with the mouse, from the middle of a line to the
    // middle of another one: one even highlight, and Copy gets the words.
    if (!process.env.PDF) {
      const n = 3;
      await page.evaluate((n) => { getSelection().removeAllRanges(); window.harness.viewer.setScale(96 / 72); }, n);
      await page.evaluate((n) => window.harness.viewer.goToPage(n, "instant"), n);
      await page.waitForFunction((n) => {
        const w = document.querySelector(`.page-wrapper[data-page="${n}"]`);
        return w?.querySelector(".page-text-layer span") && Math.abs(parseFloat(w.querySelector(".page-canvas").style.width) - 793.3) < 2;
      }, n, { timeout: 15000 });
      await page.waitForTimeout(150);
      const wrapper = page.locator(`.page-wrapper[data-page="${n}"]`);
      const box = await wrapper.boundingBox();
      const before = await wrapper.screenshot({ animations: "disabled" });
      // Lines 13.2 pt apart from y = 780 pt: line 2 to line 7, at 1 px = 0.75 pt.
      const y = (k) => box.y + (842 - 780 + k * 13.2 - 4) * 96 / 72;
      await page.mouse.move(box.x + 200, y(1));
      await page.mouse.down();
      await page.mouse.move(box.x + 300, y(4), { steps: 8 });
      await page.mouse.move(box.x + 330, y(6), { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(100);
      const after = await wrapper.screenshot({ animations: "disabled" });
      if (shots) writeFileSync(join(shots, `${theme}-dpr${dpr}-drag.png`), after);
      const text = await page.evaluate(() => getSelection().toString());
      const r = await highlightStats(page, before, after);
      // Six lines of about 60 characters, started and ended mid-line.
      const ok = r.tinted > 0 && r.share <= MAX_DOUBLED && r.textKept >= MIN_TEXT_KEPT && text.length > 200;
      if (!ok) failed = true;
      console.log(`${ok ? "PASS" : "FAIL"} mouse selection over 6 lines (word by word) dpr ${dpr} ${theme}: ${(r.share * 100).toFixed(2)} % painted twice (${r.doubled}/${r.tinted} px), text kept ${(r.textKept * 100).toFixed(1)} %, copied ${text.length} characters`);
    }
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
