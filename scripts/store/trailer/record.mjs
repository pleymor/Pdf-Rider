#!/usr/bin/env node
// Records the clips of the Store trailer from the real app. The app runs on
// Windows and is driven over WebView2's remote debugging port (CDP), the same
// way as the Store screenshots (../screenshots/capture.mjs), at 1280 × 800 CSS
// pixels and a display scale of 200 %. Each clip is a CDP screencast (JPEG
// frames with their time) plus the pointer's moves and clicks, since a
// screencast has no mouse pointer: render.mjs draws it. Documents come from
// ../screenshots/make-docs.mjs and ../screenshots/scan.mjs: all synthetic.
//
// Run with Windows' node, with a build that embeds the frontend, whose
// tauri.conf.json "identifier" was changed (e.g. com.pdfrider.app.trailer):
// the single-instance lock is keyed on it, so the recording never hands its
// files to a PDF Rider that is already running, and its settings stay apart.
//   node scripts/store/trailer/record.mjs <exe> <docs-dir> <out-dir> <en|fr> [clip ...]
//
// Writes <out-dir>/<lang>/<clip>/NNNNN.jpg and <clip>/clip.json. Clips, in
// the order they are recorded (the trailer's order is set in edit.mjs):
//   home tabs merge compress pages tolight ocr clean annotate sign todark
//   print small slideshow end
// The OCR clip needs an OCR language installed in Windows. Only the
// processes this script started are stopped, by their process id.
import { spawn, execSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { scanPdf } from "../screenshots/scan.mjs";

const [exe, docsRoot, outRoot, lang = "en", ...only] = process.argv.slice(2);
if (!exe || !docsRoot || !outRoot) { console.error("usage: record.mjs <exe> <docs-dir> <out-dir> <en|fr> [clip ...]"); process.exit(2); }
const PORT = Number(process.env.PORT || 9353);
const W = 1280, H = 800;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), "pdf-rider-trailer-"));
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`, WEBVIEW2_USER_DATA_FOLDER: profile };
const docLang = lang === "fr" ? "fr" : "en";
const out = join(outRoot, lang);
mkdirSync(out, { recursive: true });

const F = docLang === "fr"
  ? { report: "bilan-2026.pdf", guide: "sentiers.pdf", quote: "devis-031.pdf", minutes: "assemblee.pdf", budget: "budget-2027.pdf", slides: "portes-ouvertes.pdf", scan: "facture-scan.pdf" }
  : { report: "report-2026.pdf", guide: "trail-guide.pdf", quote: "quote-031.pdf", minutes: "minutes.pdf", budget: "budget-2027.pdf", slides: "open-day.pdf", scan: "invoice-scan.pdf" };
const RECORD = { en: "Record!", fr: "Record !" }[docLang];
const PRINTER = { en: "Office printer", fr: "Imprimante du bureau" }[docLang];
const FIT_HEIGHT = { en: "Fit to height", fr: "Ajuster à la hauteur" }[docLang];

// ── The app ──────────────────────────────────────────────────────────────
const pids = [];
function launch(...args) {
  const child = spawn(exe, args, { env, stdio: "ignore" });
  pids.push(child.pid);
  return new Promise((resolve) => child.on("exit", resolve));
}
async function waitFor(fn, ms = 15000) {
  const t = Date.now();
  let v;
  while (Date.now() - t < ms) { v = await fn().catch(() => null); if (v) return v; await sleep(150); }
  return v;
}
let browser, page, cdp;
/** Starts the app with no file, the interface in `lang` and the given theme. */
async function start(theme) {
  void launch();
  browser = null;
  for (let i = 0; i < 150 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`); } catch { await sleep(200); } }
  page = await waitFor(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|^tauri:/.test(p.url())));
  await page.waitForLoadState("domcontentloaded");
  await page.evaluate(({ language, theme }) => localStorage.setItem("pdf-rider-settings", JSON.stringify({ language, theme, ocrLanguage: "" })), { language: lang, theme });
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await sleep(1500);
  cdp = await page.context().newCDPSession(page);
  await viewport(W, H);
  await sleep(800);
}
/** Stops the processes this script started. */
async function stop() {
  await browser?.close().catch(() => {});
  for (const pid of pids.splice(0)) { try { execSync(`taskkill /F /T /PID ${pid}`, { stdio: "ignore" }); } catch { /* gone */ } }
  await sleep(1500);
}
const viewport = (width, height) => cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });

// ── Recording: screencast frames, pointer events, marks ─────────────────
let rec = null; // { dir, frames, events, n }
const now = () => Date.now() / 1000;
async function clip(name, body) {
  const dir = join(out, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  rec = { dir, frames: [], events: [], n: 0, t0: now() };
  const onFrame = async ({ data, metadata, sessionId }) => {
    cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
    if (!rec) return;
    const file = `${String(rec.n++).padStart(5, "0")}.jpg`;
    writeFileSync(join(rec.dir, file), Buffer.from(data, "base64"));
    rec.frames.push({ t: metadata.timestamp ?? now(), file, w: metadata.deviceWidth, h: metadata.deviceHeight });
  };
  cdp.on("Page.screencastFrame", onFrame);
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, maxWidth: W * 2, maxHeight: H * 2, everyNthFrame: 1 });
  await sleep(400);
  mark("start");
  try {
    await body();
  } catch (err) {
    console.error(`clip ${name} failed:`, err.message);
    process.exitCode = 1;
  }
  mark("end");
  await sleep(400);
  await cdp.send("Page.stopScreencast").catch(() => {});
  cdp.off("Page.screencastFrame", onFrame);
  const r = rec;
  rec = null;
  writeFileSync(join(dir, "clip.json"), JSON.stringify({ name, lang, t0: r.t0, frames: r.frames, events: r.events }, null, 1));
  const marks = r.events.filter((e) => e.mark);
  const len = marks.at(-1).t - marks[0].t;
  console.log(`clip ${lang}/${name}: ${r.frames.length} frames, ${len.toFixed(1)} s (${(r.frames.length / Math.max(len, 0.1)).toFixed(0)} fps)`);
}
const mark = (name) => rec?.events.push({ t: now(), mark: name });
const hold = (ms) => sleep(ms);

// The pointer: moves are eased and logged; render.mjs draws it
let ptr = { x: W * 0.62, y: H * 0.72 };
const log = (e) => rec?.events.push({ t: now(), ...e });
async function moveTo(x, y, ms = 450) {
  const from = { ...ptr };
  const steps = Math.max(2, Math.round(ms / 16));
  for (let i = 1; i <= steps; i++) {
    const k = i / steps, e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    ptr = { x: from.x + (x - from.x) * e, y: from.y + (y - from.y) * e };
    await page.mouse.move(ptr.x, ptr.y);
    log({ x: ptr.x, y: ptr.y });
    await sleep(ms / steps);
  }
}
/** Center of an element; a hidden input gives its label's box. */
async function center(sel) {
  const loc = page.locator(sel).filter({ visible: true }).first();
  let box = await loc.boundingBox().catch(() => null);
  if (!box || box.width < 2) box = await page.locator(sel).first().evaluate((el) => {
    const t = el.closest("label") || el.parentElement;
    const b = t.getBoundingClientRect();
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  });
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
async function clickAt(p, { button = "left", ms = 450, modifiers = [] } = {}) {
  await moveTo(p.x, p.y, ms);
  await sleep(120);
  for (const m of modifiers) await page.keyboard.down(m);
  log({ x: p.x, y: p.y, click: button });
  await page.mouse.down({ button });
  await sleep(70);
  await page.mouse.up({ button });
  for (const m of modifiers) await page.keyboard.up(m);
  await sleep(200);
}
const click = async (sel, opts) => clickAt(await center(sel), opts);
async function dragPath(points, stepMs = 12) {
  await moveTo(points[0].x, points[0].y);
  log({ x: ptr.x, y: ptr.y, down: true });
  await page.mouse.down();
  for (const q of points.slice(1)) {
    ptr = { x: q.x, y: q.y };
    await page.mouse.move(q.x, q.y);
    log({ x: q.x, y: q.y, down: true });
    await sleep(stepMs);
  }
  await page.mouse.up();
  log({ x: ptr.x, y: ptr.y, up: true });
  await sleep(250);
}
const line = (a, b, n = 24) => Array.from({ length: n + 1 }, (_, k) => ({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n }));
const hideCursor = () => log({ hide: true });

// ── App helpers ─────────────────────────────────────────────────────────
const pane = ".panes > .viewer-scroll:not([hidden])";
const tabs = () => page.$$eval(".tab", (els) => els.map((e) => ({ name: e.querySelector(".tab-name").textContent, active: e.classList.contains("active") })));
const tab = (file) => `.tab:has(.tab-name:text-is("${file}"))`;
async function drawn() {
  await waitFor(() => page.$$eval(`${pane} .page-canvas`, (cs) => cs.some((c) => c.width > 0)));
  await sleep(300);
}
/** Opens a file as Explorer does (a second process hands it to the window). */
async function open(file, dir = docs) {
  const n = (await tabs()).length;
  await launch(join(dir, file));
  await waitFor(async () => (await tabs()).length > n);
  await drawn();
}
async function at(n, fx, fy) {
  const r = await page.$$eval(`${pane} .page-canvas`, (cs, i) => { const b = cs[i].getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; }, n - 1);
  return { x: r.x + r.w * fx, y: r.y + r.h * fy };
}
async function gotoPage(n) {
  const input = page.locator("#context-toolbar input.pill-input:not(.zoom-input)").first();
  await input.fill(String(n));
  await input.press("Enter");
  await page.evaluate(() => document.activeElement?.blur());
  await sleep(700);
}
async function wheel(dy, steps = 10) {
  for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, dy / steps); await sleep(35); }
}
async function switchTheme(theme) {
  await click('.rail [data-tool="settings"]');
  await hold(500);
  mark("theme");
  await click(`input[name="settings-theme"][value="${theme}"]`, { ms: 500 });
  await hold(700);
  await click("#settings-close-btn", { ms: 350 });
  await hold(300);
}

// ── Clips ───────────────────────────────────────────────────────────────
let docs = "";
let scanDir = "";
const clips = {
  // The home screen, dark; three PDFs open from Explorer and show at once
  async home() {
    await hold(2600);
    mark("open");
    await open(F.report);
    await hold(250);
    await open(F.guide);
    await hold(250);
    await open(F.quote);
    await hold(900);
  },
  // Tabs, side by side, a tab to a new window (menu), no file twice
  async tabs() {
    await click(tab(F.guide));
    await moveTo(W * 0.5, H * 0.55, 400);
    await wheel(900, 14);
    await hold(300);
    await click(tab(F.report));
    await hold(300);
    await click(tab(F.guide), { button: "right" });
    await hold(350);
    const items = page.locator(".tab-menu .menu-item");
    const texts = await items.allTextContents();
    const right = texts.findIndex((t) => /right|droite/i.test(t));
    await clickAt(await centerOf(items.nth(right)));
    await sleep(900);
    await drawn();
    mark("split");
    await hold(1800);
    await click("#split-close").catch(() => page.keyboard.press("Control+\\"));
    await hold(400);
    await click(tab(F.quote), { button: "right" });
    await hold(300);
    const win = texts.findIndex((t) => /window|fen[eê]tre/i.test(t));
    await moveTo(...xy(await centerOf(page.locator(".tab-menu .menu-item").nth(win))), 400);
    await hold(900);
    await page.keyboard.press("Escape");
    await hold(300);
    // Opened again from Explorer: its tab comes to the front, no second tab
    await click(tab(F.guide), { ms: 350 });
    await hold(300);
    mark("dedup");
    await launch(join(docs, F.report));
    await waitFor(async () => (await tabs()).find((t) => t.name === F.report)?.active);
    await hold(1200);
  },
  async merge() {
    await click(tab(F.report), { ms: 300 });
    await click('.rail [data-tool="merge"]');
    await hold(500);
    await page.evaluate(async ({ paths }) => {
      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "tauri://drag-drop", payload: { paths, position: { x: 400, y: 300 } } });
    }, { paths: [join(docs, F.minutes), join(docs, F.budget)] });
    await waitFor(() => page.$$eval("#merge-list > *", (e) => e.length >= 3), 8000);
    await hold(1600);
    await click("#merge-cancel-btn", { ms: 350 });
    await hold(200);
  },
  async compress() {
    await click('.rail [data-tool="compress"]');
    await hold(1500);
    await click("#compress-cancel-btn", { ms: 350 });
    await hold(200);
  },
  async pages() {
    await click('.rail [data-tool="pages"]');
    await waitFor(() => page.$$eval(".page-thumbnail-card canvas", (cs) => cs.filter((c) => c.width > 0).length >= 2), 8000);
    await hold(500);
    const cards = page.locator(".page-thumbnail-card");
    await clickAt(await centerOf(cards.nth(1)), { ms: 350 });
    await clickAt(await centerOf(cards.nth(2)), { ms: 300, modifiers: ["Control"] });
    await hold(1100);
    await page.keyboard.press("Escape");
    await hold(300);
    if (await page.locator(".pm-page:not(.hidden)").count()) await click(".pm-footer .btn:not(.brand)", { ms: 300 });
    await hold(300);
  },
  async tolight() { await switchTheme("light"); },
  // A scan: the bar offers to recognize it; then its text is selectable
  async ocr() {
    const n = (await tabs()).length;
    await launch(join(scanDir, F.scan));
    await waitFor(async () => (await tabs()).length > n);
    await drawn();
    await page.locator("#context-toolbar input.zoom-input:visible").first().fill("100");
    await page.locator("#context-toolbar input.zoom-input:visible").first().press("Enter");
    await page.evaluate(() => document.activeElement?.blur());
    await waitFor(() => page.$eval("#ocr-bar", (e) => !e.hidden && e.dataset.state === "offer"), 20000);
    await hold(900);
    await click("#ocr-bar-run");
    mark("run");
    await waitFor(() => page.$eval(`${pane} .page-text-layer`, (e) => (e.textContent || "").length > 40), 60000);
    mark("done");
    await hold(700);
    // A mouse drag over the invoice's lines selects their text
    const box = await page.evaluate((pane) => {
      const spans = [...document.querySelectorAll(`${pane} .page-text-layer span`)].filter((s) => s.textContent.trim());
      const a = spans.find((s) => /^(INVOICE|FACTURE)/.test(s.textContent)) || spans[0];
      const b = spans.find((s) => /^Total/.test(s.textContent)) || spans.at(-1);
      const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
      return { a: { x: ra.left + 2, y: ra.top + ra.height / 2 }, b: { x: rb.right - 2, y: rb.top + rb.height / 2 } };
    }, pane);
    await dragPath(line(box.a, box.b, 40), 18);
    mark("selected");
    await hold(1500);
  },
  // The Scanned documents sheet: export the text, clean up the scan
  async clean() {
    await click('.rail [data-tool="scan"]');
    await hold(500);
    await moveTo(...xy(await center("#scan-export-btn")), 400);
    await hold(700);
    await click("#scan-clean-btn");
    await waitFor(() => page.$eval("#clean-after-img", (i) => i.complete && i.naturalWidth > 0), 60000);
    mark("after");
    await moveTo(...xy(await center("#clean-after-img")), 600);
    await hold(1800);
    await page.keyboard.press("Escape");
    await hold(300);
    await page.evaluate(() => getSelection().removeAllRanges());
  },
  async annotate() {
    await click(tab(F.report), { ms: 350 });
    await gotoPage(2);
    await click('.rail [data-tool="annotate"]');
    const ctx = "#context-toolbar";
    const crimson = async () => { const s = page.locator(`${ctx} .swatch[data-color="#b3133d"]:visible`).first(); if (await s.count()) await clickAt(await centerOf(s), { ms: 250 }); };
    await click(`${ctx} .seg-btn[data-tool="rect"]`, { ms: 350 });
    await crimson();
    await dragPath(line(await at(2, 0.355, 0.163), await at(2, 0.645, 0.268), 20));
    await click(`${ctx} .seg-btn[data-tool="circle"]`, { ms: 350 });
    await dragPath(line(await at(2, 0.545, 0.318), await at(2, 0.69, 0.405), 16));
    await click(`${ctx} .seg-btn[data-tool="text"]`, { ms: 350 });
    const size = page.locator(`${ctx} .size-input:visible`).first();
    if (await size.count()) { await size.fill("20"); await size.press("Enter"); }
    await clickAt(await at(2, 0.71, 0.335));
    await page.keyboard.type(RECORD, { delay: 70 });
    await page.click(`${ctx} .seg-btn[data-tool="select"]`);
    await page.mouse.click((await at(2, 0.2, 0.9)).x, (await at(2, 0.2, 0.9)).y);
    await hold(500);
  },
  async sign() {
    await click(tab(F.quote), { ms: 350 });
    await page.click('.rail [data-tool="read"]');
    await sleep(300);
    await page.locator(`#context-toolbar button.ib[aria-label="${FIT_HEIGHT}"]:visible`).first().click({ timeout: 3000 })
      .catch((e) => console.log("fit to height:", e.message.split("\n")[0]));
    await sleep(600);
    await click('.rail [data-tool="sign"]');
    await hold(400);
    const pad = await page.$eval("#signature-canvas", (c) => { const b = c.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
    // A made-up signature: a looped capital, a run of arches, an underline
    const P = (fx, fy) => ({ x: pad.x + pad.w * fx, y: pad.y + pad.h * fy });
    const bez = (p0, p1, p2, p3, n) => Array.from({ length: n }, (_, k) => {
      const t = k / (n - 1), u = 1 - t;
      const c = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      return P(c[0] * p0[0] + c[1] * p1[0] + c[2] * p2[0] + c[3] * p3[0], c[0] * p0[1] + c[1] * p1[1] + c[2] * p2[1] + c[3] * p3[1]);
    });
    const strokes = [
      [...bez([0.1, 0.82], [0.3, 0.02], [0.02, 0.0], [0.19, 0.74], 40),
        ...Array.from({ length: 80 }, (_, k) => { const t = k / 79; return P(0.19 + 0.6 * t, 0.74 - 0.3 * Math.abs(Math.sin(t * Math.PI * 4)) * (1 - 0.45 * t) - 0.04 * t); }),
        ...bez([0.79, 0.66], [0.84, 0.56], [0.88, 0.5], [0.93, 0.47], 12)],
      bez([0.14, 0.86], [0.4, 0.78], [0.62, 0.8], [0.86, 0.88], 30),
    ];
    for (const s of strokes) await dragPath(s, 9);
    mark("signed");
    await hold(500);
    await click("#sig-place-btn", { ms: 400 });
    await hold(400);
    await clickAt(await at(1, 0.725, 0.725), { ms: 600 });
    mark("placed");
    await hold(900);
    await page.keyboard.press("Escape");
    await page.click('.rail [data-tool="read"]');
    await hold(200);
  },
  async todark() { await switchTheme("dark"); },
  async print() {
    await click('.rail [data-tool="print"]');
    await waitFor(() => page.$eval("#print-preview-canvas", (c) => c.width > 0));
    await waitFor(() => page.$eval("#print-printer-select", (s) => s.options.length > 0));
    await page.evaluate((name) => { for (const o of document.getElementById("print-printer-select").options) o.textContent = name; }, PRINTER);
    mark("preview");
    await moveTo(...xy(await center("#print-preview-canvas")), 700);
    await hold(1800);
    await click("#print-cancel-btn", { ms: 350 });
    await hold(200);
  },
  // The window made small: every view stays usable
  async small() {
    await click(tab(F.report), { ms: 300 });
    hideCursor();
    await hold(300);
    mark("shrink");
    const to = { w: 620, h: 420 };
    for (let i = 1; i <= 24; i++) {
      const k = i / 24, e = 1 - (1 - k) ** 3;
      await viewport(Math.round(W + (to.w - W) * e), Math.round(H + (to.h - H) * e));
      await sleep(40);
    }
    await hold(500);
    ptr = { x: to.w * 0.7, y: to.h * 0.8 };
    await click('.rail [data-tool="annotate"]', { ms: 400 });
    await hold(1200);
    await page.click('.rail [data-tool="read"]');
    await hold(200);
  },
  async slideshow() {
    await viewport(W, H);
    await sleep(500);
    await open(F.slides);
    await click('.rail [data-tool="present"]');
    await hold(400);
    await click("#slideshow-start-btn");
    hideCursor();
    await hold(2000);
    await page.keyboard.press("ArrowRight");
    await hold(1600);
  },
  // Back to the home screen, light: the closing shot and the thumbnail
  async end() {
    hideCursor();
    await hold(4500);
  },
};
/** Center of a locator. */
async function centerOf(loc) { const b = await loc.boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }
const xy = (p) => [p.x, p.y];

const docRoot = mkdtempSync(join(tmpdir(), "pdf-rider-trailer-docs-"));
scanDir = mkdtempSync(join(tmpdir(), "pdf-rider-trailer-scan-"));
try {
  // The documents under short names (tab titles stay whole), in a folder
  // named "Documents": the Merge sheet shows each file's folder
  const docDir = join(docRoot, "Documents");
  mkdirSync(docDir);
  const src = {
    en: { report: "garden-annual-report-2026.pdf", guide: "spring-trail-guide.pdf", quote: "quote-kitchen-renovation.pdf", minutes: "minutes-general-meeting.pdf", budget: "budget-2027.pdf", slides: "open-day-2027.pdf" },
    fr: { report: "rapport-annuel-jardin-2026.pdf", guide: "guide-des-sentiers.pdf", quote: "devis-renovation-cuisine.pdf", minutes: "compte-rendu-assemblee.pdf", budget: "budget-2027.pdf", slides: "portes-ouvertes-2027.pdf" },
  }[docLang];
  for (const k of Object.keys(src)) copyFileSync(join(docsRoot, docLang, src[k]), join(docDir, F[k]));
  docs = docDir;

  const order = ["home", "tabs", "merge", "compress", "pages", "tolight", "ocr", "clean", "annotate", "sign", "todark", "print", "small", "slideshow", "end"];
  const run = new Set(only.length ? only : order);
  await start("dark");
  writeFileSync(join(scanDir, F.scan), await scanPdf(page, docLang));
  if (!run.has("home")) for (const f of [F.report, F.guide, F.quote]) await open(f);
  for (const name of order) {
    if (name === "end" && run.has("end")) {
      // A fresh start, light, on the home screen (closing documents with
      // annotations would ask to save them)
      await stop();
      await start("light");
    }
    if (!run.has(name)) continue;
    await clip(name, clips[name]);
  }
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await stop();
  for (const d of [scanDir, docRoot, profile]) { try { rmSync(d, { recursive: true, force: true, maxRetries: 5 }); } catch { /* still locked by WebView2 */ } }
}
