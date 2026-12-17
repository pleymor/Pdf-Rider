#!/usr/bin/env node
// End-to-end check that the annotation toolbar (the context bar in annotate
// mode: tools, colours, text, shape, markup and pen styles, Undo, Done, Save) stays usable
// in a narrow window (see e2e/annot-toolbar-harness.ts).
//
// For each window width (physical pixels) and display scale, language and
// toolbar state, it checks that every control of the bar can be seen whole
// and clicked: inside the bar and the window, not covered by another control,
// either in the bar or in its "More" (…) menu, which must open inside the
// window. It also checks that the bar keeps its wide layout (labelled tools,
// no "More" menu) when there is room for it.
//
//   node e2e/annot-toolbar.e2e.mjs        (or: npm run e2e:annot-toolbar)
//
// Env: CHROMIUM (browser binary; default: playwright-core's), SHOTS (folder
// to save a screenshot of the bar for each width and scale, English, text
// styles shown, with the "More" menu open when there is one).
// Exit code 1 when a control cannot be reached.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5199, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];

const WIDTHS = [1600, 1280, 1024, 800, 640];
const SCALES = [1, 1.25, 1.5];
const LANGS = ["en", "fr", "de", "ru"];
const STATES = ["select", "shape", "text", "markup", "ink"];
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

// Runs in the page: what the user can see and reach of the bar right now.
function inspect() {
  const bar = document.getElementById("context-toolbar");
  const b = bar.getBoundingClientRect();
  const visible = (el) => {
    if (!el.isConnected) return false;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && el.closest("[hidden]") === null;
  };
  const controls = [...bar.querySelectorAll("button, input")].concat([...document.querySelectorAll(".ctx-more-panel button, .ctx-more-panel input")]);
  const uniq = [...new Set(controls)];
  const name = (el) => el.getAttribute("aria-label") || el.textContent.trim() || el.title || el.className;
  const problems = [];
  const shown = uniq.filter(visible);
  const panel = document.querySelector(".ctx-more-panel");
  const panelOpen = panel && visible(panel);
  for (const el of shown) {
    const r = el.getBoundingClientRect();
    const inPanel = panel?.contains(el);
    const box = inPanel ? panel.getBoundingClientRect() : b;
    const tol = 0.5;
    if (r.left < box.left - tol || r.right > box.right + tol || r.top < box.top - tol || r.bottom > box.bottom + tol) {
      problems.push(`${name(el)} clipped (${Math.round(r.left)}–${Math.round(r.right)} outside ${inPanel ? "menu" : "bar"} ${Math.round(box.left)}–${Math.round(box.right)})`);
    }
    if (r.left < -tol || r.right > innerWidth + tol || r.top < -tol || r.bottom > innerHeight + tol) {
      problems.push(`${name(el)} outside the window`);
    }
  }
  for (let i = 0; i < shown.length; i++) {
    for (let j = i + 1; j < shown.length; j++) {
      if (shown[i].contains(shown[j]) || shown[j].contains(shown[i])) continue;
      const p = shown[i].getBoundingClientRect(), q = shown[j].getBoundingClientRect();
      const ox = Math.min(p.right, q.right) - Math.max(p.left, q.left);
      const oy = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
      if (ox > 1 && oy > 1) problems.push(`${name(shown[i])} overlaps ${name(shown[j])}`);
    }
  }
  // Controls the state shows: in the bar, or in the "More" menu (closed or open)
  const expected = uniq.filter((el) => {
    let n = el;
    while (n && n !== bar && !n.classList?.contains("ctx-more-panel")) {
      if (n.style?.display === "none" || n.hidden) return false;
      n = n.parentElement;
    }
    return true;
  });
  const more = [...bar.querySelectorAll(".ctx-more")].find(visible);
  const toolsLabelled = [...bar.querySelectorAll(".seg.tools .seg-btn span")].every((s) => visible(s) && s.getBoundingClientRect().width > 2);
  return {
    problems,
    expected: expected.map(name),
    reachableInBar: shown.filter((el) => !panel?.contains(el)).map(name),
    inPanel: panel ? expected.filter((el) => panel.contains(el)).map(name) : [],
    panelOpen,
    hasMore: !!more && visible(more),
    toolsLabelled,
    barHeight: Math.round(b.height),
    barScrolls: bar.scrollWidth > bar.clientWidth + 1 && getComputedStyle(bar).overflowX !== "hidden",
  };
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
let failed = false;
let passes = 0, fails = 0;
try {
  for (const scale of SCALES) {
    for (const width of WIDTHS) {
      const vw = Math.round(width / scale), vh = Math.round(800 / scale);
      const page = await browser.newPage({ viewport: { width: vw, height: vh }, deviceScaleFactor: scale });
      page.on("pageerror", (e) => { console.error("page error:", e.message); failed = true; });
      await page.goto(`${base}e2e/annot-toolbar-harness.html`);
      await page.waitForFunction(() => window.harness?.ready === true, null, { timeout: 30000 });
      for (const lang of LANGS) {
        for (const state of STATES) {
          await page.evaluate(([l, s]) => { window.harness.setLang(l); window.harness.setState(s); }, [lang, state]);
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
          const closed = await page.evaluate(inspect);
          const problems = [...closed.problems];
          let open = null;
          if (closed.hasMore) {
            await page.click("#context-toolbar .ctx-more:not([hidden])");
            await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
            open = await page.evaluate(inspect);
            if (!open.panelOpen) problems.push("More menu does not open");
            problems.push(...open.problems.filter((p) => !problems.includes(p)));
            if (shots && lang === "en" && state === "text") {
              await page.screenshot({ path: join(shots, `annot-${width}px-${Math.round(scale * 100)}pct-more.png`), clip: { x: 0, y: 0, width: vw, height: Math.min(vh, 260) } });
            }
            await page.keyboard.press("Escape");
            const after = await page.evaluate(inspect);
            if (after.panelOpen) problems.push("More menu does not close on Escape");
          }
          // Every control the state shows is either in the bar or in the menu.
          const reach = new Set([...closed.reachableInBar, ...(open ? open.inPanel : [])]);
          for (const n of closed.expected) if (!reach.has(n)) problems.push(`${n} not reachable`);
          if (closed.barScrolls) problems.push("bar scrolls sideways");
          // Wide layout unchanged where it fits: at 1600 px, and at 1280 px
          // (the default window) in English but for text styles, which did
          // not fit there before either (they ran into Undo). Since the Draw
          // tool (#60), text styles at 1600 px in longer languages and shape
          // styles at 1280 px give their layer and alignment buttons to the
          // "More" menu (the first steps), and keep labelled tools. Since the
          // Note tool (#61), tools get tighter before they lose their labels,
          // and the narrowest bar gives the Note tool to the "More" menu.
          const roomy = scale === 1 && (width === 1600 || (width === 1280 && lang === "en" && state !== "text"));
          const lessRoom = (width === 1600 && state === "text" && lang !== "en") || (width === 1280 && state === "shape");
          // The layer and alignment buttons, by their names in this language.
          const firstSteps = await page.evaluate(() => [...window.harness.toolbar._i18nTitle]
            .filter(([, key]) => ["ttBringFront", "ttSendBack", "ttAlignLeft", "ttAlignCenter", "ttAlignRight"].includes(key))
            .map(([el]) => el.getAttribute("aria-label")));
          const moved = (open?.inPanel ?? []).filter((n) => !firstSteps.includes(n));
          if (roomy && !closed.toolsLabelled) problems.push(`wide layout changed (tools without labels at ${width} px)`);
          else if (roomy && closed.hasMore && (!lessRoom || moved.length)) {
            problems.push(`wide layout changed (More menu at ${width} px${moved.length ? `: ${moved.join(", ")}` : ""})`);
          }
          const uniqProblems = [...new Set(problems)];
          const ok = uniqProblems.length === 0;
          if (!ok) { failed = true; fails++; } else passes++;
          if (!ok || process.env.VERBOSE) {
            console.log(`${ok ? "PASS" : "FAIL"} ${width}px @${Math.round(scale * 100)}% (${vw} CSS px) ${lang} ${state}: ${ok ? "ok" : uniqProblems.join("; ")}${closed.hasMore ? ` [More: ${(open?.inPanel ?? []).length} controls]` : ""}${closed.toolsLabelled ? "" : " [icon-only tools]"}`);
          }
          if (shots && lang === "en" && state === "text") {
            await page.screenshot({ path: join(shots, `annot-${width}px-${Math.round(scale * 100)}pct.png`), clip: { x: 0, y: 0, width: vw, height: Math.min(vh, 160) } });
          }
        }
      }
      await page.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(`${passes} passed, ${fails} failed`);
process.exit(failed ? 1 : 0);
