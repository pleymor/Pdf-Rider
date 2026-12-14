#!/usr/bin/env node
// Performance benchmark of the viewer (docs/perf-checkup.md): opens each PDF
// in the real PdfViewer in headless Chromium, times the open path stage by
// stage, then scrolls it at a reading speed and at a fast-wheel speed and
// jumps to its last page.
//
//   node e2e/perf/make-fixtures.mjs     (once: builds e2e/out/perf-fixtures/)
//   node e2e/perf/perf.e2e.mjs [file.pdf ...]
//
// Env: CHROMIUM (browser binary), DPR (device pixel ratio, default 1.5, as on
// a 150 %-scaled Windows laptop), RUNS (open runs a file, median, default 3),
// JSON=path (also write the raw results), LABEL (printed with the results),
// ANON=1 (print file sizes instead of names, for the user's own PDFs),
// PROTO='{"queue":true,...}' (switch on prototypes of src/pdf-viewer.ts, if present).
// The PDFs are only read, and only by the browser (served from memory).
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve, join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

/** Resident memory of the browser's processes, MiB (Linux; canvases live outside the JS heap). */
function browserRssMiB() {
  try {
    const exe = process.env.CHROMIUM || "chrom";
    return execSync("ps -eo rss=,args=", { encoding: "utf8" }).split("\n")
      .filter((l) => l.includes(exe) && !l.includes("ps -eo"))
      .reduce((a, l) => a + Number(l.trim().split(/\s+/)[0] || 0), 0) / 1024;
  } catch { return NaN; }
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const fixtureDir = join(root, "e2e/out/perf-fixtures");
const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : readdirSync(fixtureDir).filter((f) => f.endsWith(".pdf")).sort().map((f) => join(fixtureDir, f));
const DPR = Number(process.env.DPR || 1.5);
const RUNS = Number(process.env.RUNS || 3);

const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5199, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || undefined,
  args: ["--enable-precise-memory-info"],
});
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const all = [];
try {
  for (const [idx, file] of files.entries()) {
    const bytes = readFileSync(file);
    const name = process.env.ANON ? `real-${idx + 1} (${(bytes.length / 1048576).toFixed(1)} MiB)` : basename(file);
    // A fresh page per run: a cold pdf.js worker, as when the app opens a file.
    const opens = [];
    let page;
    for (let run = 0; run < RUNS; run++) {
      await page?.close();
      page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: DPR });
      page.on("pageerror", (e) => console.error("page error:", e.message));
      if (process.env.PROTO) await page.addInitScript((p) => { globalThis.__PROTO = JSON.parse(p); }, process.env.PROTO);
      await page.route("**/__doc.pdf*", (r) => r.fulfill({ body: bytes, contentType: "application/pdf" }));
      await page.goto(`${base}e2e/perf/perf-harness.html`);
      await page.waitForFunction(() => window.ready === true, null, { timeout: 30000 });
      opens.push(await page.evaluate((u) => window.perf.open(u), `${base}__doc.pdf?t=${run}`));
    }
    const open = Object.fromEntries(Object.keys(opens[0]).map((k) => [k, median(opens.map((o) => o[k]))]));
    const scrolls = [];
    open.rssMiB = browserRssMiB();
    if (open.pages > 1) {
      for (const [k, speed] of [1500, 6000].entries()) {
        // A fresh layout for each speed: no page drawn by the previous run.
        if (k > 0) await page.evaluate((u) => window.perf.open(u), `${base}__doc.pdf?t=s${k}`);
        const s = await page.evaluate((v) => window.perf.scroll(v, 8000), speed);
        s.rssAfterMiB = browserRssMiB();
        scrolls.push(s);
      }
    }
    const micro = await page.evaluate((n) => window.perf.micro(n), Math.min(open.pages, 5));
    const jump = open.pages > 1 ? await page.evaluate((n) => window.perf.jump(n), open.pages) : null;
    await page.close();
    all.push({ file: name, dpr: DPR, open, scrolls, micro, jump });

    const f = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : "-");
    console.log(`\n## ${name} — ${open.pages} pages, DPR ${DPR}${process.env.LABEL ? `, ${process.env.LABEL}` : ""}`);
    console.log(`open: worker start-up alone ${f(open.workerStartup)} ms | getDocument ${f(open.getDocument)} ms (incl. worker) | page-size loop ${f(open.pageSizesLoop)} ms (${open.getPageCalls} getPage) | buildLayout ${f(open.buildLayout)} ms | _openDoc ${f(open.openDocTotal)} ms | first canvas painted ${f(open.firstCanvasPainted)} ms | page 1: canvas ${f(open.page1CanvasPhase)} ms, text ${f(open.page1Text, 1)}, link ${f(open.page1Link, 1)}, form ${f(open.page1Form, 1)} | all layers done ${f(open.page1AllLayersDone)} ms`);
    if (0) console.log(`open: getDocument ${f(open.getDocument)} ms | page-size loop ${f(open.pageSizesLoop)} ms | _openDoc ${f(open.openDocTotal)} ms | first canvas painted ${f(open.firstCanvasPainted)} ms | page 1: canvas ${f(open.page1CanvasPhase)} ms, text ${f(open.page1Text, 1)}, link ${f(open.page1Link, 1)}, form ${f(open.page1Form, 1)} | all layers done ${f(open.page1AllLayersDone)} ms`);
    console.log(`      initial renders ${open.initialRenders}, max in flight ${open.maxInFlight}, long tasks ${open.longTasksDuringOpen} (longest ${f(open.longestTask)} ms), canvas ${f(open.canvasMiB, 1)} MiB, browser RSS ${f(open.rssMiB)} MiB, JS heap ${f(open.heapMiB, 1)} MiB`);
    for (const s of scrolls) {
      console.log(`scroll ${s.pxPerSec} px/s, ${s.durationMs} ms: ${s.pagesEntered} pages entered, latency to canvas median ${f(s.latencyMedian)} / p95 ${f(s.latencyP95)} / max ${f(s.latencyMax)} ms, never drawn while scrolling ${s.neverPaintedWhileScrolling}; blank in ${f(s.blankFramePct)} % of frames (${f(s.blankViewportPct)} % of viewport area)`);
      console.log(`      renders ${s.renders} (${s.rendersFarFromViewportWhenDone} done far off-screen), max in flight ${s.maxInFlight}; canvas phase median ${f(s.canvasPhaseMedian)} / p95 ${f(s.canvasPhaseP95)} ms, text ${f(s.textMedian, 1)} (of which waiting getTextContent ${f(s.waitTextContentMedian, 1)}), link ${f(s.linkMedian, 1)}, form ${f(s.formMedian, 1)} ms (getAnnotations wait ${f(s.waitAnnotationsMedian, 1)}); long tasks ${s.longTasks} (${f(s.longTaskTotalMs)} ms, longest ${f(s.longestTask)}); canvas max ${f(s.maxCanvasMiB)} MiB, after ${f(s.canvasMiBAfter)} MiB (${s.canvasesSizedAfter} canvases still sized); heap Δ ${f(s.heapDeltaMiB, 1)} MiB; browser RSS after ${f(s.rssAfterMiB)} MiB`);
    }
    console.log(`worker calls alone (page ${Math.min(open.pages, 5)}): ${Object.entries(micro).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(", ")} ms`);
    if (jump) console.log(`jump to page ${jump.page}: drawn after ${f(jump.toPaintedMs)} ms, ${jump.rendersStarted} renders started, max in flight ${jump.maxInFlight}`);
  }
} finally {
  await browser.close();
  await server.close();
}
if (process.env.JSON) writeFileSync(process.env.JSON, JSON.stringify(all, null, 2));
