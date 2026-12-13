#!/usr/bin/env node
// End-to-end check that the viewer shows no horizontal scrollbar when the
// pages fit the window, while scrolling through a document whose pages carry
// text running past the page edge (see e2e/hscroll-harness.ts).
//
// It opens the real PdfViewer in Chromium at the default zoom, scrolls to the
// top of each page in turn and samples the scroller every animation frame:
// the horizontal scrollbar is there when scrollWidth > clientWidth, and a
// flicker shows up as that state switching on and off.
//
//   node e2e/hscroll.e2e.mjs        (or: npm run e2e:hscroll)
//
// Env: CHROMIUM (browser binary; default: playwright-core's), SAMPLE_MS (time
// sampled on each page, default 2000), PDF (path of a local PDF to check
// instead of the synthetic one; it is only read, and only by the browser).
// Exit code 1 when a horizontal scrollbar shows up at any time.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5198, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];

// Real scrollbars (headless Chromium hides them by default): their width is
// part of the bug, since showing one changes the scroller's size.
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined, ignoreDefaultArgs: ["--hide-scrollbars"] });
let failed = false;
try {
  // Wider than an A4 page at 100 % (794 px + 40 px padding): the pages fit.
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 }, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => { console.error("page error:", e.message); failed = true; });
  let query = "";
  if (process.env.PDF) {
    const bytes = readFileSync(process.env.PDF);
    await page.route("**/__local.pdf", (r) => r.fulfill({ body: bytes, contentType: "application/pdf" }));
    query = `?pdf=${encodeURIComponent(`${base}__local.pdf`)}`;
  }
  await page.goto(`${base}e2e/hscroll-harness.html${query}`);
  await page.waitForFunction(() => window.harness?.ready === true, null, { timeout: 30000 });

  const sample = (ms) => page.evaluate((ms) => new Promise((done) => {
    const el = document.getElementById("viewer-scroll");
    const out = [];
    const t0 = performance.now();
    const tick = () => {
      out.push({ cw: el.clientWidth, sw: el.scrollWidth, ch: el.clientHeight });
      if (performance.now() - t0 < ms) requestAnimationFrame(tick); else done(out);
    };
    tick();
  }), ms);

  const count = await page.evaluate(() => window.harness.viewer.pageCount);
  for (let n = 1; n <= count; n++) {
    await page.evaluate((n) => window.harness.viewer.goToPage(n, "instant"), n);
    const s = await sample(Number(process.env.SAMPLE_MS || 2000));
    const bars = s.filter((x) => x.sw > x.cw).length;
    let toggles = 0;
    for (let i = 1; i < s.length; i++) if ((s[i].sw > s[i].cw) !== (s[i - 1].sw > s[i - 1].cw)) toggles++;
    const widths = [...new Set(s.map((x) => x.cw))].join("/");
    const maxSw = Math.max(...s.map((x) => x.sw));
    const ok = bars === 0;
    if (!ok) failed = true;
    console.log(`${ok ? "PASS" : "FAIL"} page ${n}: horizontal scrollbar in ${bars}/${s.length} frames, ${toggles} on/off switches, clientWidth ${widths}, clientHeight ${[...new Set(s.map((x) => x.ch))].join("/")}, max scrollWidth ${maxSw}`);
  }

  // Feedback loop: a horizontal scrollbar takes height from the scroller; the
  // ResizeObserver then reflows, and a reflow that re-renders the visible
  // pages empties their text layers, which hides the scrollbar again, and so
  // on. A resize that changes only the scroller's height must not re-render.
  await page.waitForTimeout(500);
  const before = await page.evaluate(() => window.renders);
  await page.setViewportSize({ width: 1100, height: 885 });
  await page.waitForTimeout(800);
  const rerenders = (await page.evaluate(() => window.renders)) - before;
  if (rerenders > 0) failed = true;
  console.log(`${rerenders === 0 ? "PASS" : "FAIL"} height-only resize: ${rerenders} page re-renders`);

  // ...but a window moved to a screen with other scaling must still re-render
  // the pages at the new pixel ratio, or they stay blurry.
  const cdp = await page.context().newCDPSession(page);
  const before2 = await page.evaluate(() => window.renders);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 870, deviceScaleFactor: 2, mobile: false });
  await page.waitForTimeout(800);
  const dprRenders = (await page.evaluate(() => window.renders)) - before2;
  if (dprRenders === 0) failed = true;
  console.log(`${dprRenders > 0 ? "PASS" : "FAIL"} pixel-ratio change: ${dprRenders} page re-renders`);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
