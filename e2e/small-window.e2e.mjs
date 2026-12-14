#!/usr/bin/env node
// End-to-end check that the app stays usable down to its minimum window size
// (minWidth × minHeight in src-tauri/tauri.conf.json), on the app's real
// markup and CSS with the real title bar, tool rail, context bar and viewer
// (see e2e/frame-harness.ts).
//
// Tauri counts the minimum size in logical pixels, which are CSS pixels: a
// 400 × 360 minimum is a 400 × 360 CSS px page at 100, 125 and 150 % scale
// alike (600 × 540 physical pixels at 150 %). Each size is checked at the
// three scales.
//
// In each view (welcome screen, reading, annotating with text styles, the
// settings and page manager pages, every side sheet) it checks that every
// control can be reached: the window buttons stay whole inside the window,
// and any other control is inside the window, either shown or in a part that
// scrolls, never cut off by a part that does not scroll. Controls of the
// context bar must not cover one another, and its "More" (…) panel, when
// there is one, must open inside the window with its controls reachable.
//
//   node e2e/small-window.e2e.mjs        (or: npm run e2e:small-window)
//
// Env: CHROMIUM (browser binary; default: playwright-core's), MIN_W and MIN_H
// (check another minimum than tauri.conf.json's), SHOTS (folder to save a
// screenshot of each view at the minimum size and 100 %).
// Exit code 1 when a control cannot be reached.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const conf = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
const win = conf.app.windows[0];
const minW = Number(process.env.MIN_W || win.minWidth);
const minH = Number(process.env.MIN_H || win.minHeight);
if (!minW || !minH) {
  console.error("FAIL tauri.conf.json sets no minWidth / minHeight for the window");
  process.exit(1);
}
const SIZES = [[minW, minH], [Math.max(minW, 480), Math.max(minH, 400)], [Math.max(minW, 640), Math.max(minH, 480)], [win.width, win.height]]
  .filter(([w, h], i, a) => a.findIndex(([x, y]) => x === w && y === h) === i);
const SCALES = [1, 1.25, 1.5];
// English, and the languages with the widest menus and labels
const LANGS = (process.env.LANGS || "en,fr,ru").split(",");
const VIEWS = ["welcome", "read", "annotate", "settings", "pages",
  "sheet:signature-modal", "sheet:merge-modal", "sheet:split-modal", "sheet:compress-modal", "sheet:print-modal", "sheet:slideshow-modal"];
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5202, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];

// Runs in the page: the controls of the current view that cannot be reached.
function inspect() {
  const tol = 1;
  const shown = (el) => {
    if (!el.isConnected || el.closest("[hidden], .hidden")) return false;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none") return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  };
  const name = (el) => (el.getAttribute("aria-label") || el.textContent.trim() || el.title || el.id || el.className || el.tagName).slice(0, 40);
  const scrolls = (v) => v === "auto" || v === "scroll";
  const clips = (v) => v === "hidden" || v === "clip";
  const problems = [];
  const controls = [...document.querySelectorAll("button, input, select, textarea, a[href], [role='separator'][tabindex]")]
    .filter((el) => shown(el) && !(el.type === "radio" || el.type === "checkbox") || (shown(el.closest("label") ?? el) && (el.type === "radio" || el.type === "checkbox") && shown(el.closest("label"))));
  for (const el of controls) {
    // Radios and checkboxes may be visually hidden inside their label: check the label.
    const target = (el.type === "radio" || el.type === "checkbox") && el.closest("label") ? el.closest("label") : el;
    let box = target.getBoundingClientRect();
    let ok = true;
    for (let a = target.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const s = getComputedStyle(a);
      const ar = a.getBoundingClientRect();
      const sx = scrolls(s.overflowX), sy = scrolls(s.overflowY);
      // Inside a part that scrolls, the control can be scrolled into view:
      // from there on, what has to be reachable is that part's visible box.
      if (sx && a.scrollWidth > a.clientWidth) box = new DOMRect(ar.left, box.top, ar.width, box.height);
      if (sy && a.scrollHeight > a.clientHeight) box = new DOMRect(box.left, ar.top, box.width, ar.height);
      if (clips(s.overflowX) && (box.left < ar.left - tol || box.right > ar.right + tol)) ok = false;
      if (clips(s.overflowY) && (box.top < ar.top - tol || box.bottom > ar.bottom + tol)) ok = false;
      if (!ok) { problems.push(`${name(el)} cut off by ${a.id ? "#" + a.id : a.classList.length ? "." + [...a.classList].join(".") : a.tagName.toLowerCase()}`); break; }
    }
    if (ok && (box.left < -tol || box.top < -tol || box.right > innerWidth + tol || box.bottom > innerHeight + tol)) {
      problems.push(`${name(el)} outside the window (${Math.round(box.left)},${Math.round(box.top)}–${Math.round(box.right)},${Math.round(box.bottom)})`);
    }
  }
  // Window buttons: whole, inside the window
  for (const id of ["caption-min", "caption-max", "caption-close"]) {
    const r = document.getElementById(id).getBoundingClientRect();
    if (r.width < 24 || r.left < 0 || r.right > innerWidth + tol || r.top < 0 || r.bottom > innerHeight + tol) problems.push(`window button ${id} not whole in the window`);
  }
  // Context bar controls must not cover one another
  const bar = [...document.querySelectorAll("#context-toolbar button, #context-toolbar input")].filter(shown);
  for (let i = 0; i < bar.length; i++) for (let j = i + 1; j < bar.length; j++) {
    if (bar[i].contains(bar[j]) || bar[j].contains(bar[i])) continue;
    const p = bar[i].getBoundingClientRect(), q = bar[j].getBoundingClientRect();
    if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1) problems.push(`${name(bar[i])} overlaps ${name(bar[j])}`);
  }
  const more = [...document.querySelectorAll("#context-toolbar .ctx-more")].find(shown);
  // The document on screen (one scroller per tab, in #panes)
  const viewer = document.querySelector(".panes > .viewer-scroll:not([hidden])").getBoundingClientRect();
  return { problems: [...new Set(problems)], hasMore: !!more, doc: `${Math.round(viewer.width)}×${Math.round(viewer.height)}` };
}

const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
let failed = false, passes = 0, fails = 0;
try {
  for (const scale of SCALES) {
    const page = await browser.newPage({ viewport: { width: win.width, height: win.height }, deviceScaleFactor: scale });
    page.on("pageerror", (e) => console.error("page error:", e.message));
    await page.goto(`${base}e2e/frame-harness.html`);
    await page.waitForFunction(() => window.harness?.ready === true, null, { timeout: 30000 });
    await page.evaluate(() => window.harness.openDocument());
    for (const lang of LANGS) for (const [w, h] of SIZES) {
      await page.evaluate((l) => window.harness.setLang(l), lang);
      await page.setViewportSize({ width: w, height: h });
      for (const view of VIEWS) {
        await page.evaluate((v) => window.harness.showView(v), view);
        await page.waitForTimeout(view === "pages" ? 300 : 50);
        await frames(page);
        const r = await page.evaluate(inspect);
        const problems = [...r.problems];
        if (r.hasMore && (view === "read" || view === "annotate")) {
          await page.click("#context-toolbar .ctx-more:not([hidden])");
          await frames(page);
          const open = await page.evaluate(inspect);
          const panelShown = await page.evaluate(() => !document.getElementById("ctx-more-panel").hidden);
          if (!panelShown) problems.push("More panel does not open");
          problems.push(...open.problems.map((p) => `with More open: ${p}`));
          if (shots && lang === "en" && scale === 1 && w === minW && h === minH) await page.screenshot({ path: join(shots, `${view.replace("sheet:", "")}-${w}x${h}-more.png`) });
          await page.keyboard.press("Escape");
        }
        if (view === "read") {
          // The title-bar menus: the four, or the "≡" menu in a small window
          const ids = await page.evaluate(() => [...document.querySelectorAll("#menubar-row .menubar-item")].filter((b) => b.offsetParent !== null).map((b) => b.id));
          for (const id of ids) {
            await page.click(`#${id}`);
            await frames(page);
            const m = await page.evaluate(inspect);
            problems.push(...m.problems.map((p) => `with menu ${id} open: ${p}`));
            if (shots && lang === "en" && scale === 1 && w === minW && h === minH && ids.length === 1) await page.screenshot({ path: join(shots, `menu-${w}x${h}.png`) });
            await page.keyboard.press("Escape");
          }
        }
        if (shots && lang === "en" && scale === 1 && w === minW && h === minH) await page.screenshot({ path: join(shots, `${view.replace("sheet:", "")}-${w}x${h}.png`) });
        const ok = problems.length === 0;
        if (ok) passes++; else { fails++; failed = true; }
        if (!ok || process.env.VERBOSE) {
          console.log(`${ok ? "PASS" : "FAIL"} ${w}×${h} @${Math.round(scale * 100)}% ${lang} ${view} (document ${r.doc})${ok ? "" : ": " + [...new Set(problems)].slice(0, 6).join("; ") + (problems.length > 6 ? ` (+${problems.length - 6} more)` : "")}`);
        }
      }
    }
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(`minimum ${minW}×${minH}: ${passes} passed, ${fails} failed`);
process.exit(failed ? 1 : 0);
