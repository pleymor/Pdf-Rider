#!/usr/bin/env node
// Performance of the real app on Windows (WebView2), see docs/perf-checkup.md.
// Run with Windows' node, from a Windows copy of the repository whose release
// build exists (npx tauri build --no-bundle):
//
//   node e2e/perf/app.e2e.mjs <pdf-rider-portable.exe> <file.pdf> [...]
//
// For each PDF:
//   cold   launch the exe with the file, time from spawn to page 1's canvas
//          being drawn; the PDF fetch and Tauri IPC calls from resource timing
//   tab    with the app open, open a copy of the file from "Explorer" (the
//          exe again with the file, as a double-click does): it opens as a
//          new tab of the running window; time to its page 1 being drawn
//   scroll scroll down at 1500 and 6000 px/s: time from a page entering the
//          viewport to its canvas being drawn, frames showing a blank page
//   memory working set of the WebView2 processes before/after scrolling
// The app is driven over WebView2's remote debugging port (CDP).
// Env: RUNS (default 3), ANON=1 (print sizes instead of file names), PORT.
import { spawn, execSync } from "node:child_process";
import { statSync, writeFileSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";

const [exe, ...files] = process.argv.slice(2);
const RUNS = Number(process.env.RUNS || 3);
const PORT = Number(process.env.PORT || 9333);
const log = (...a) => { if (process.env.DEBUG) console.error(new Date().toISOString().slice(11, 23), ...a); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` };

// Only the app this script launched is stopped, by its process id.
let appPid = null;
function launch(file) {
  const child = spawn(exe, [file], { env, detached: true, stdio: "ignore" });
  child.unref();
  return child.pid;
}
function killApp() {
  if (appPid == null) return;
  try { execSync(`taskkill /F /T /PID ${appPid}`, { stdio: "ignore" }); } catch { /* already gone */ }
  appPid = null;
}
/** Working set of the app process and its descendants (its WebView2 processes), MiB. */
function webviewWorkingSetMiB() {
  if (appPid == null) return NaN;
  const ps = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize; ` +
    `$ids = @(${appPid}); do { $n = $ids.Count; $ids = @($ids + ($all | Where-Object { $ids -contains $_.ParentProcessId } | ForEach-Object ProcessId) | Sort-Object -Unique) } while ($ids.Count -ne $n); ` +
    `($all | Where-Object { $ids -contains $_.ProcessId } | Measure-Object WorkingSetSize -Sum).Sum`;
  try {
    const out = execSync(`powershell -NoProfile -Command "${ps.replace(/"/g, '\\"')}"`, { encoding: "utf8" });
    return Number(out.trim()) / 1048576;
  } catch { return NaN; }
}
async function connect(timeout = 20000) {
  const t = Date.now();
  while (Date.now() - t < timeout) {
    try {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
      const page = browser.contexts()[0]?.pages()[0];
      if (page) {
        // Wait for the app's own page (the WebView starts on about:blank).
        while (!/tauri\.localhost|^tauri:/.test(page.url()) && Date.now() - t < timeout) await sleep(10);
        await page.waitForLoadState("domcontentloaded");
        return { browser, page };
      }
      await browser.close();
    } catch { /* not up yet */ }
    await sleep(20);
  }
  throw new Error("WebView2 debugging port did not come up");
}

// In-page: resolves with Date.now() once page 1's canvas has been drawn
// (the viewer's canvases start at 0×0, a fresh canvas is 300×150; the viewer
// resizes it when it blits a render).
const WAIT_CANVAS = () => new Promise((resolve) => {
  const tick = () => {
    const c = document.querySelector('.page-wrapper[data-page="1"] canvas.page-canvas');
    if (c && c.width > 0 && c.width !== 300) requestAnimationFrame(() => resolve(Date.now()));
    else requestAnimationFrame(tick);
  };
  tick();
});
// Injected before the app's scripts in the second window: timestamps (ms
// since navigation start) of the Tauri IPC calls, the pdf.js worker start,
// DOMContentLoaded and long tasks.
const INIT = () => {
  const ev = (window.__perf = []);
  const mark = (name, extra) => ev.push({ name, t: performance.now(), ...extra });
  document.addEventListener("DOMContentLoaded", () => mark("DOMContentLoaded"));
  const W = window.Worker;
  window.Worker = function (...a) { mark("new Worker", { src: String(a[0]).replace(/^.*\//, "") }); return new W(...a); };
  window.Worker.prototype = W.prototype;
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) ev.push({ name: "longtask", t: e.startTime, dur: e.duration }); }).observe({ type: "longtask", buffered: true }); } catch { /* */ }
  let internals;
  Object.defineProperty(window, "__TAURI_INTERNALS__", {
    configurable: true,
    get: () => internals,
    set: (v) => {
      internals = v;
      const wrap = (obj) => {
        if (!obj || obj.__wrapped || typeof obj.invoke !== "function") return;
        const inv = obj.invoke.bind(obj);
        obj.invoke = async (cmd, ...rest) => {
          const t = performance.now();
          try { return await inv(cmd, ...rest); } finally { ev.push({ name: `ipc ${cmd}`, t, dur: performance.now() - t }); }
        };
        obj.__wrapped = true;
      };
      wrap(v);
      // invoke may be attached after the object is assigned.
      let k = 0; const iv = setInterval(() => { wrap(internals); if (internals?.__wrapped || ++k > 500) clearInterval(iv); }, 1);
    },
  });
};
// In-page: resolves with Date.now() once a tab beyond the `before` first ones
// shows its page 1 drawn.
const WAIT_NEW_TAB = (before) => new Promise((resolve) => {
  const tick = () => {
    const all = document.querySelectorAll(".viewer-scroll");
    const el = all.length > before ? [...all].find((e) => e.clientWidth > 0) : null;
    const c = el?.querySelector('.page-wrapper[data-page="1"] canvas.page-canvas');
    if (c && c.width > 0 && c.width !== 300 && el !== all[0]) requestAnimationFrame(() => resolve(Date.now()));
    else requestAnimationFrame(tick);
  };
  tick();
});
const RESOURCES = () => performance.getEntriesByType("resource")
  .filter((e) => /asset\.localhost|ipc\.localhost|^asset:|^ipc:|pdf\.worker/.test(e.name))
  .map((e) => ({ name: e.name.replace(/\?.*$/, "").replace(/^.*\//, ""), start: performance.timeOrigin + e.startTime, end: performance.timeOrigin + e.responseEnd, dur: e.duration }));

// In-page scroll test: one step a frame at `speed` px/s for `ms`; a page is
// drawn when its canvas has been resized (one-way scroll from the top, so no
// page has been drawn and cleared before).
const SCROLL = async ([speed, ms]) => {
  // The shown tab's scroller (one per tab since the tabs; #viewer-scroll before).
  const el = document.getElementById("viewer-scroll") ?? [...document.querySelectorAll(".viewer-scroll")].find((e) => e.clientWidth > 0);
  el.scrollTop = 0;
  await new Promise((r) => setTimeout(r, 1500));
  const drawn = (w) => { const c = w.querySelector("canvas.page-canvas"); return c.width > 0 && c.width !== 300; };
  const entered = new Map(), lat = [];
  let frames = 0, blankFrames = 0, last = performance.now();
  const t0 = last;
  const longTasks = [];
  const po = new PerformanceObserver((l) => { for (const e of l.getEntries()) longTasks.push(e.duration); });
  try { po.observe({ type: "longtask" }); } catch { /* unsupported */ }
  while (performance.now() - t0 < ms) {
    const t = await new Promise((r) => requestAnimationFrame(r));
    const before = el.scrollTop;
    el.scrollTop += (speed * (t - last)) / 1000; last = t;
    if (el.scrollTop === before && t - t0 > 200) break;
    frames++;
    const s = el.getBoundingClientRect();
    let blank = false;
    for (const w of el.querySelectorAll(".page-wrapper")) {
      const r = w.getBoundingClientRect();
      if (r.bottom <= s.top || r.top >= s.bottom) continue;
      const n = w.dataset.page;
      if (!entered.has(n)) entered.set(n, drawn(w) ? -1 : t);
      if (!drawn(w)) blank = true;
      else if (entered.get(n) >= 0) { lat.push(t - entered.get(n)); entered.set(n, -1); }
    }
    if (blank) blankFrames++;
  }
  po.disconnect();
  const sorted = [...lat].sort((a, b) => a - b);
  const q = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0);
  return { speed, frames, pages: entered.size, latMedian: q(0.5), latP95: q(0.95), latMax: sorted.at(-1) ?? 0, blankPct: (100 * blankFrames) / Math.max(1, frames), longTasks: longTasks.length, longTaskMs: longTasks.reduce((a, b) => a + b, 0), dpr: devicePixelRatio, vw: innerWidth, vh: innerHeight };
};

// A PDF Rider already open (same app identifier) would receive our files.
if (execSync("tasklist /FO CSV /NH", { encoding: "utf8" }).toLowerCase().includes("pdf-rider")) {
  console.error("A PDF Rider process is running: close it first (the files would open in it).");
  process.exit(2);
}
process.on("exit", killApp);

// PROTO='{"worker":true,...}': switch on prototypes of src/pdf-viewer.ts (if
// the build has them) through the app's localStorage, removed at the end.
// The storage is the app's own (same identifier as an installed portable PDF
// Rider): only the "perfProto" key is touched.
async function setProtoFlag(value) {
  appPid = launch("");
  const { browser, page } = await connect();
  await page.evaluate((v) => { if (v == null) localStorage.removeItem("perfProto"); else localStorage.setItem("perfProto", v); }, value);
  await sleep(5000); // let WebView2 write its storage to disk before the process is stopped
  await browser.close();
  killApp(); await sleep(800);
  // Read it back from a fresh process.
  appPid = launch("");
  const again = await connect();
  const got = await again.page.evaluate(() => localStorage.getItem("perfProto"));
  await again.browser.close();
  killApp(); await sleep(800);
  if (got !== value) throw new Error(`perfProto not persisted (got ${got})`);
  console.error(value == null ? "perfProto removed" : `perfProto set: ${got}`);
}
if (process.env.PROTO) await setProtoFlag(process.env.PROTO);
// Never leave the app running: a stuck step ends the run.
const watchdog = (ms) => setTimeout(() => { console.error("timed out"); killApp(); process.exit(3); }, ms);
let dog = null;
const results = [];
const tmpDir = mkdtempSync(join(tmpdir(), "pdf-rider-perf-"));
process.on("exit", () => { try { rmSync(tmpDir, { recursive: true, force: true }); } catch { /* in use */ } });
for (const [i, file] of files.entries()) {
  const name = process.env.ANON ? `real-${i + 1} (${(statSync(file).size / 1048576).toFixed(1)} MiB)` : basename(file);
  clearTimeout(dog); dog = watchdog(Number(process.env.FILE_TIMEOUT_MS || 240000));
  const cold = [], warm = [];
  let res = [];
  for (let run = 0; run < RUNS; run++) {
    killApp(); await sleep(800);
    const t0 = Date.now();
    appPid = launch(file);
    log("launched", appPid);
    const { browser, page } = await connect();
    const tConnected = Date.now();
    log("connected", page.url());
    const tCanvas = await page.evaluate(WAIT_CANVAS);
    log("canvas");
    res = await page.evaluate(RESOURCES);
    const nav = await page.evaluate(() => performance.timeOrigin);
    cold.push({ total: tCanvas - t0, webviewNav: nav - t0, connected: tConnected - t0, res: res.map((r) => ({ ...r, start: r.start - t0, end: r.end - t0 })) });
    // New tab: with this window open, open a copy of the file from Explorer
    // (the same file would only bring its tab forward). The new process hands
    // the file to the running window, which opens it in a new tab.
    await sleep(1000);
    const copy = join(tmpDir, `tab-${run}-${basename(file)}`);
    copyFileSync(file, copy);
    const tabs0 = await page.evaluate(() => document.querySelectorAll(".viewer-scroll").length);
    const w0 = Date.now();
    const nav0 = await page.evaluate(() => performance.timeOrigin + performance.now());
    launch(copy);
    const wEnd = await page.evaluate(WAIT_NEW_TAB, tabs0);
    log("new tab drawn");
    warm.push({ total: wEnd - w0, webviewNav: nav0 - w0, res: [] });
    await browser.close();
  }
  // Scroll and memory, on a fresh launch.
  killApp(); await sleep(800);
  appPid = launch(file);
  const { browser, page } = await connect();
  await page.evaluate(WAIT_CANVAS);
  await sleep(1000);
  const pages = await page.evaluate(() => document.querySelectorAll(".page-wrapper").length);
  const mem0 = webviewWorkingSetMiB();
  const scrolls = [];
  let mem1 = NaN;
  if (pages > 1) {
    scrolls.push(await page.evaluate(SCROLL, [1500, 8000]));
    await sleep(1500);
    mem1 = webviewWorkingSetMiB();
    // A fresh launch for the fast scroll: no page left drawn by the first one.
    await browser.close();
    killApp(); await sleep(800);
    appPid = launch(file);
    const again = await connect();
    await again.page.evaluate(WAIT_CANVAS);
    await sleep(1000);
    scrolls.push(await again.page.evaluate(SCROLL, [6000, 8000]));
    await again.browser.close();
  } else {
    mem1 = webviewWorkingSetMiB();
    await browser.close();
  }
  killApp();

  const f = (v) => (Number.isFinite(v) ? v.toFixed(0) : "-");
  const coldTotal = median(cold.map((c) => c.total));
  const warmTotal = median(warm.map((c) => c.total));
  console.log(`\n## ${name} — ${pages} pages (real app, WebView2)`);
  console.log(`cold launch → page 1 drawn: ${f(coldTotal)} ms (runs ${cold.map((c) => f(c.total)).join("/")}); WebView2 navigation started at ${f(median(cold.map((c) => c.webviewNav)))} ms`);
  const last = cold.at(-1);
  console.log(`  resources (last cold run, ms from spawn): ${last.res.map((r) => `${r.name} ${f(r.start)}→${f(r.end)}`).join(", ")}`);
  console.log(`new tab (app already open, a copy of the file opened from Explorer) → page 1 drawn: ${f(warmTotal)} ms (runs ${warm.map((c) => f(c.total)).join("/")})`);
  for (const s of scrolls) console.log(`scroll ${s.speed} px/s (DPR ${s.dpr}, ${s.vw}×${s.vh}): ${s.pages} pages entered, latency median ${f(s.latMedian)} / p95 ${f(s.latP95)} / max ${f(s.latMax)} ms, blank page in ${f(s.blankPct)} % of frames, long tasks ${s.longTasks} (${f(s.longTaskMs)} ms)`);
  console.log(`WebView2 working set: ${f(mem0)} MiB after open → ${f(mem1)} MiB after scrolling at 1500 px/s`);
  results.push({ file: name, pages, cold, warm, scrolls, mem0, mem1 });
}
clearTimeout(dog);
if (process.env.PROTO) await setProtoFlag(null);
if (process.env.JSON) writeFileSync(process.env.JSON, JSON.stringify(results, null, 2));
