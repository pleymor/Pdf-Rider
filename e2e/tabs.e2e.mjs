#!/usr/bin/env node
// End-to-end check of tabs, split view, "never open twice" and tear-off, on
// the real app page (index.html + src/main.ts) in Chromium. Tauri's IPC is
// replaced by a small fake of the Rust side (src-tauri/src/app_windows.rs):
// a registry of open files compared case-insensitively, an inbox, and a
// move_tab that records the tab's snapshot. The PDFs are synthetic.
//
//   node e2e/tabs.e2e.mjs        (or: npm run e2e:tabs)
//
// Env: CHROMIUM (browser binary; default: playwright-core's), SHOTS (folder
// for screenshots of the tab bar and the split view), THEME (dark, the
// default, or light).
// Exit code 1 when a check fails.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { highlightStats, textLayerStructure } from "./selection-metrics.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** A minimal A4 PDF: `pages` pages, each with a title line and some text. */
function buildPdf(title, pages) {
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const catalog = add("");
  const pagesObj = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = [];
  for (let p = 1; p <= pages; p++) {
    const lines = [`BT /F1 28 Tf 60 760 Td (${title} - page ${p}) Tj ET`];
    for (let i = 0; i < 25; i++) lines.push(`BT /F1 11 Tf 60 ${700 - i * 22} Td (Synthetic line ${i + 1}) Tj ET`);
    const content = lines.join("\n");
    const stream = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${stream} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const DIR = "C:\\E2E\\Docs\\";
const NAMES = ["alpha", "beta", "gamma", "delta", "epsilon"];
const PDFS = Object.fromEntries(NAMES.map((n, i) => [`${n}.pdf`, buildPdf(n.toUpperCase(), 3 + i)]));
const path = (n) => `${DIR}${n}.pdf`;

// The fake Rust side, installed before the app's scripts run.
function fakeTauri() {
  // English interface (the app defaults to French).
  try { localStorage.setItem("pdf-rider-settings", JSON.stringify({ language: "en", theme: window.__E2E_THEME || "dark" })); } catch {}
  const cbs = new Map();
  const listeners = new Map();
  let next = 1;
  const e2e = window.__e2e = {
    inbox: [], claims: new Map(), moved: [], released: [], saved: [], dialogAnswer: "Cancel", nextOpen: [],
    emit(event, payload) {
      for (const id of listeners.get(event) ?? []) cbs.get(id)?.({ event, id: 0, payload });
    },
  };
  const key = (p) => p.toLowerCase();
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback(cb, once) {
      const id = next++;
      cbs.set(id, (d) => { if (once) cbs.delete(id); return cb && cb(d); });
      return id;
    },
    unregisterCallback(id) { cbs.delete(id); },
    runCallback(id, d) { cbs.get(id)?.(d); },
    callbacks: cbs,
    convertFileSrc(p) { return `${location.origin}/__pdf/${encodeURIComponent(p)}`; },
    async invoke(cmd, args) {
      switch (cmd) {
        case "plugin:event|listen":
          if (!listeners.has(args.event)) listeners.set(args.event, []);
          listeners.get(args.event).push(args.handler);
          return args.handler;
        case "boot_window": return { label: "main", role: "viewer" };
        case "take_inbox": return e2e.inbox.splice(0);
        case "claim_file": {
          const other = e2e.claims.get(key(args.path));
          if (other && other !== args.tab) return { window: "main", tab: other };
          for (const [k, t] of e2e.claims) if (t === args.tab) e2e.claims.delete(k);
          e2e.claims.set(key(args.path), args.tab);
          return null;
        }
        case "release_file":
          e2e.released.push(args.tab);
          for (const [k, t] of e2e.claims) if (t === args.tab) e2e.claims.delete(k);
          return null;
        case "file_open_elsewhere": {
          const other = e2e.claims.get(key(args.path));
          return other && other !== args.tab ? { window: "main", tab: other } : null;
        }
        case "move_tab": e2e.moved.push(args); return "w9";
        case "read_annotations": return [];
        case "open_pdfs_dialog": return e2e.nextOpen.splice(0);
        case "save_annotated_pdf": e2e.saved.push(args.outputPath); return null;
        case "plugin:dialog|message": return e2e.dialogAnswer;
        case "plugin:window|is_maximized": return false;
        default: return null;
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5199, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
let failed = false;
const check = (ok, what) => { if (!ok) failed = true; console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: "en-US" });
  page.on("pageerror", (e) => { console.error("page error:", e.message); failed = true; });
  await page.route("**/__pdf/**", (r) => {
    const p = decodeURIComponent(new URL(r.request().url()).pathname.slice("/__pdf/".length));
    const body = PDFS[p.split("\\").pop().toLowerCase()];
    return body ? r.fulfill({ body, contentType: "application/pdf" }) : r.fulfill({ status: 404 });
  });
  // THEME=light: screenshots of the light theme
  await page.addInitScript((theme) => { window.__E2E_THEME = theme; }, process.env.THEME || "dark");
  await page.addInitScript(fakeTauri);
  await page.goto(`${base}index.html`);
  await page.waitForSelector("#tabstrip .tab-add");

  const tabs = () => page.$$eval(".tab", (els) => els.map((e) => ({
    name: e.querySelector(".tab-name").textContent, active: e.classList.contains("active"),
    dirty: e.classList.contains("dirty"), shown: e.classList.contains("shown"), id: e.dataset.id,
  })));
  const visibleScrollers = () => page.$$eval(".panes > .viewer-scroll", (els) => els.filter((e) => !e.hidden).map((e) => ({
    tab: e.dataset.tab, col: e.style.gridColumn, pages: e.querySelectorAll(".page-wrapper").length,
    drawn: [...e.querySelectorAll(".page-canvas")].filter((c) => c.width > 0).length,
    width: e.querySelector(".page-wrapper")?.getBoundingClientRect().width ?? 0, scrollTop: e.scrollTop, paneWidth: e.clientWidth,
  })));
  const sendInbox = (items) => page.evaluate((items) => { window.__e2e.inbox.push(...items); window.__e2e.emit("inbox"); }, items);
  const settle = () => page.waitForTimeout(700);
  /** Waits (10 s at most) until every document on screen has a page drawn: the first render waits for pdf.js's worker. */
  const drawn = () => page.waitForFunction(() => {
    const shown = [...document.querySelectorAll(".panes > .viewer-scroll")].filter((e) => !e.hidden);
    return shown.length > 0 && shown.every((e) => [...e.querySelectorAll(".page-canvas")].some((c) => c.width > 0));
  }, null, { timeout: 10000 }).catch(() => {});

  // 1. Files from Explorer open as tabs in this window
  await sendInbox([{ kind: "open", path: path("alpha") }, { kind: "open", path: path("beta") }]);
  await settle();
  let t = await tabs();
  check(t.length === 2 && t[1].active && t[0].name === "alpha.pdf", `two files open as two tabs, the last one in front (${t.map((x) => x.name + (x.active ? "*" : "")).join(", ")})`);
  let v = await visibleScrollers();
  await drawn();
  v = await visibleScrollers();
  check(v.length === 1 && v[0].drawn > 0, `one document on screen, its pages drawn (${v.map((x) => x.drawn).join("/")})`);
  check(!(await page.$eval("#welcome-screen", (e) => !e.classList.contains("hidden"))), "the welcome screen is gone");

  // 2. Never open twice: same file again, other letter case, from Explorer and from File › Open
  await sendInbox([{ kind: "open", path: path("ALPHA").replace("ALPHA.pdf", "ALPHA.PDF").toUpperCase() }]);
  await settle();
  t = await tabs();
  check(t.length === 2 && t[0].active, `opening an open file again (other case) shows its tab instead (${t.length} tabs, active ${t.find((x) => x.active)?.name})`);
  await page.evaluate((p) => { window.__e2e.nextOpen = [p]; }, path("beta"));
  await page.click(".tab-add");
  await settle();
  t = await tabs();
  check(t.length === 2 && t[1].active, "File › Open on an open file shows its tab");

  // 3. Dropping several PDFs opens them as tabs (an open one is only shown)
  await page.evaluate(([a, b]) => window.__e2e.emit("tauri://drag-drop", { paths: [a, b], position: { x: 400, y: 400 } }), [path("gamma"), path("alpha")]);
  await settle();
  t = await tabs();
  check(t.length === 3 && t.some((x) => x.name === "gamma.pdf"), `dropping two PDFs (one already open) adds one tab (${t.map((x) => x.name).join(", ")})`);
  check(!(await page.$eval("#merge-modal", (e) => !e.classList.contains("hidden")).catch(() => false)), "dropping several PDFs no longer opens Merge");

  // 4. Split view: Ctrl+\ shows two tabs side by side, each with its own zoom and scroll
  await page.click(".tab[data-id] >> nth=0");
  await settle();
  await page.locator(".panes > .viewer-scroll:not([hidden])").first().focus();
  const fullWidth = (await visibleScrollers())[0].width;
  await page.keyboard.press("Control+\\");
  await settle();
  v = await visibleScrollers();
  await drawn();
  v = await visibleScrollers();
  check(v.length === 2 && v[0].col !== v[1].col && v.every((x) => x.drawn > 0), `Ctrl+\\ shows two documents side by side, both drawn (${v.map((x) => `${x.col}:${x.drawn}`).join(" ")})`);
  check(await page.$eval("#panes", (e) => e.classList.contains("split")), "the panes are in split mode");
  check(v.every((x) => x.width <= x.paneWidth), `each page fits its pane, not cut off (${v.map((x) => `${Math.round(x.width)}/${x.paneWidth}`).join(" ")} px)`);
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, "tabs-split.png") });
  // Text selection in the split view: each page has one text layer (a layer
  // left over or built twice would paint a second highlight), and selecting
  // the text of the first page of each pane paints one even highlight that
  // keeps the text visible; in the left pane the selection is made with the
  // mouse, as a reader does.
  await page.waitForFunction(() => [...document.querySelectorAll(".panes > .viewer-scroll:not([hidden])")]
    .every((e) => e.querySelector('.page-wrapper[data-page="1"] .page-text-layer span')), null, { timeout: 10000 }).catch(() => {});
  const layers = await textLayerStructure(page, ".panes > .viewer-scroll:not([hidden])");
  check(layers.spans > 0 && layers.extraLayers === 0 && layers.duplicates === 0,
    `split view: one text layer per page, no repeated span (${layers.layers} layers for ${layers.pages} pages, ${layers.duplicates} repeated spans)`);
  const panes = await page.$$(".panes > .viewer-scroll:not([hidden])");
  for (const [i, pane] of panes.entries()) {
    const first = await pane.$('.page-wrapper[data-page="1"]');
    const before = await first.screenshot();
    if (i === 0) {
      // From the title (760 pt) down through the first lines (700 pt, then every 22 pt).
      const box = await first.boundingBox();
      const k = box.width / 595;
      await page.mouse.move(box.x + 70 * k, box.y + (842 - 770) * k);
      await page.mouse.down();
      await page.mouse.move(box.x + 140 * k, box.y + (842 - 680) * k, { steps: 6 });
      await page.mouse.up();
    } else {
      await first.evaluate((w) => { const r = document.createRange(); r.selectNodeContents(w.querySelector(".page-text-layer")); getSelection().removeAllRanges(); getSelection().addRange(r); });
    }
    const after = await first.screenshot();
    const sel = await page.evaluate(() => getSelection().toString());
    const r = await highlightStats(page, before, after);
    check(r.tinted > 0 && r.share <= 0.002 && r.textKept >= 0.95 && sel.includes("page 1"),
      `split view, ${i === 0 ? "left pane, mouse" : "right pane"} selection: one even highlight (${(r.share * 100).toFixed(2)} % painted twice, text kept ${(r.textKept * 100).toFixed(1)} %, copied "${sel.slice(0, 24).replace(/\s+/g, " ")}…")`);
    await page.evaluate(() => getSelection().removeAllRanges());
  }
  const focusedBefore = await page.$eval(".viewer-scroll.pane-focused", (e) => e.dataset.tab);
  const widthsBefore = Object.fromEntries(v.map((x) => [x.tab, x.width]));
  await page.keyboard.press("Control+=");
  await settle();
  v = await visibleScrollers();
  const grew = v.find((x) => x.tab === focusedBefore);
  const other = v.find((x) => x.tab !== focusedBefore);
  check(grew.width > widthsBefore[grew.tab] + 1 && Math.abs(other.width - widthsBefore[other.tab]) < 1,
    `zoom applies to the focused pane only (${Math.round(widthsBefore[grew.tab])}→${Math.round(grew.width)} px, other ${Math.round(other.width)} px)`);
  const focusedTop = grew.scrollTop;
  await page.$eval(`.viewer-scroll[data-tab="${other.tab}"]`, (e) => { e.scrollTop = 900; });
  await page.waitForTimeout(200);
  v = await visibleScrollers();
  check(v.find((x) => x.tab === other.tab).scrollTop > 800 && v.find((x) => x.tab === focusedBefore).scrollTop === focusedTop, "each pane scrolls on its own");
  // Clicking the other pane makes its tab the active one
  await page.mouse.click(other.col === "3" ? 1100 : 200, 500);
  await settle();
  const activeAfter = (await tabs()).find((x) => x.active)?.id;
  check(activeAfter === other.tab, "clicking a pane makes its tab the active one");
  await page.click("#split-close");
  await settle();
  v = await visibleScrollers();
  check(v.length === 1 && !(await page.$eval("#panes", (e) => e.classList.contains("split"))), "the close button ends the split view");
  // Its zoom from before the split comes back, unless it was zoomed in the pane
  const expected = v[0].tab === focusedBefore ? grew.width : fullWidth;
  check(Math.abs(v[0].width - expected) < 2, `out of the split view, the zoom set before comes back (${Math.round(v[0].width)} px, expected ${Math.round(expected)})`);

  // 5. Memory: only the visible tab and the last used ones stay loaded (3)
  await sendInbox([{ kind: "open", path: path("delta") }, { kind: "open", path: path("epsilon") }]);
  await page.waitForTimeout(1200);
  const mem = await page.$$eval(".panes > .viewer-scroll", (els) => els.map((e) => ({
    hidden: e.hidden, loaded: e.querySelectorAll(".page-wrapper").length > 0,
    held: [...e.querySelectorAll("canvas")].filter((c) => c.width > 0).length,
    heldWhat: [...e.querySelectorAll("canvas")].filter((c) => c.width > 0).map((c) => `${c.className}@${c.closest(".page-wrapper")?.dataset.page}`).join(" "),
  })));
  const loaded = mem.filter((m) => m.loaded).length;
  check(mem.length === 5 && loaded <= 3, `5 tabs open, ${loaded} documents loaded (at most 3)`);
  check(mem.filter((m) => m.hidden).every((m) => m.held === 0), `hidden tabs hold no canvas memory (${mem.filter((m) => m.hidden).map((m) => m.heldWhat || "0").join(" | ")})`);

  // 5b. A narrow window: the active tab stays in full view (the bar scrolls)
  await page.setViewportSize({ width: 760, height: 800 });
  await page.keyboard.press("Control+5");
  await settle();
  const fit = await page.evaluate(() => {
    const l = document.querySelector("#tabstrip .tabs").getBoundingClientRect();
    const a = document.querySelector(".tab.active").getBoundingClientRect();
    return { inView: a.left >= l.left - 1 && a.right <= l.right + 1, width: Math.round(a.width), scrolls: document.querySelector("#tabstrip .tabs").scrollWidth > document.querySelector("#tabstrip .tabs").clientWidth };
  });
  check(fit.inView && fit.width >= 72, `narrow window: the active tab stays in full view (${fit.width} px wide, bar scrolls: ${fit.scrolls})`);
  await page.setViewportSize({ width: 1280, height: 800 });
  await settle();

  // 6. Unsaved changes: the dot, and the prompt when closing (Cancel keeps it, Don't save closes)
  await page.click(".menubar-item:has-text('View')");
  await page.click(".menu-entry:has-text('Rotate')");
  await page.waitForTimeout(300);
  t = await tabs();
  const dirtyTab = t.find((x) => x.active);
  check(dirtyTab.dirty, `a modified document shows the dot on its tab (${dirtyTab.name})`);
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, "tabs-bar.png"), clip: { x: 0, y: 0, width: 1280, height: 120 } });
  await page.locator(".panes > .viewer-scroll:not([hidden])").first().focus();
  await page.keyboard.press("Control+w");
  await settle();
  check((await tabs()).length === 5, "Ctrl+W on a modified tab asks first; Cancel keeps the tab");
  await page.evaluate(() => { window.__e2e.dialogAnswer = "Don't save"; });
  await page.keyboard.press("Control+w");
  await settle();
  t = await tabs();
  const releasedIt = await page.evaluate((id) => window.__e2e.released.includes(id), dirtyTab.id);
  check(t.length === 4 && !t.some((x) => x.id === dirtyTab.id) && releasedIt, "\"Don't save\" closes the tab and frees its file");

  // 7. Middle-click closes a tab
  const victim = t[0];
  await page.click(`.tab[data-id="${victim.id}"]`, { button: "middle" });
  await settle();
  t = await tabs();
  check(t.length === 3 && !t.some((x) => x.id === victim.id), `middle-click closes a tab (${victim.name})`);

  // 8. Reorder by dragging along the bar
  const order0 = t.map((x) => x.name);
  const first = await page.locator(".tab").first().boundingBox();
  const last = await page.locator(".tab").last().boundingBox();
  await page.mouse.move(first.x + 20, first.y + 15);
  await page.mouse.down();
  await page.mouse.move(first.x + 40, first.y + 15, { steps: 3 });
  await page.mouse.move(last.x + last.width - 5, last.y + 15, { steps: 8 });
  await page.mouse.up();
  await settle();
  t = await tabs();
  check(t[t.length - 1].name === order0[0], `dragging a tab along the bar moves it (${order0.join(", ")} → ${t.map((x) => x.name).join(", ")})`);

  // 9. Tear-off: a tab dragged out of the bar moves (with its unsaved state) to another window
  await page.click(".menubar-item:has-text('View')");
  await page.click(".menu-entry:has-text('Rotate')");
  await page.waitForTimeout(300);
  t = await tabs();
  const torn = t.find((x) => x.active);
  const box = await page.locator(`.tab[data-id="${torn.id}"]`).boundingBox();
  await page.mouse.move(box.x + 20, box.y + 15);
  await page.mouse.down();
  await page.mouse.move(box.x + 20, box.y + 60, { steps: 3 });
  await page.mouse.move(300, 500, { steps: 8 });
  await page.mouse.up();
  await settle();
  const moved = await page.evaluate(() => window.__e2e.moved.at(-1));
  t = await tabs();
  check(!!moved && moved.tab === torn.id && moved.newWindow === false && !t.some((x) => x.id === torn.id),
    `dragging a tab out of the bar hands it to another window (${moved ? "move_tab called" : "no move_tab"}, ${t.length} tabs left)`);
  check(!!moved && moved.snapshot.dirty === true && moved.snapshot.view.rotation === 90 && moved.snapshot.filePath.endsWith(torn.name),
    "the moved tab carries its unsaved changes (rotation) and file");
  check(!(await page.evaluate((id) => window.__e2e.released.includes(id), torn.id)), "a moved tab keeps its file claimed (still never open twice)");

  // 10. Re-attach: the snapshot arriving in a window becomes a tab again, still modified
  await sendInbox([{ kind: "adopt", tab: moved.snapshot }]);
  await settle();
  t = await tabs();
  const back = t.find((x) => x.id === torn.id);
  check(!!back && back.active && back.dirty, "a tab dropped on this window comes back, still modified");
  v = await visibleScrollers();
  await drawn();
  v = await visibleScrollers();
  check(v.length === 1 && v[0].tab === torn.id && v[0].drawn > 0, "its document is drawn again");

  // 11. "Move to a new window" from the tab menu
  await page.click(`.tab[data-id="${torn.id}"]`, { button: "right" });
  await page.click(".tab-menu .menu-item:has-text('Move to a new window')");
  await settle();
  const moved2 = await page.evaluate(() => window.__e2e.moved.at(-1));
  check(moved2.newWindow === true && moved2.tab === torn.id, "the tab menu moves a tab to a new window");

  // 12. Closing the last tab keeps the window, on the welcome screen
  await page.evaluate(() => { window.__e2e.dialogAnswer = "Don't save"; });
  for (let i = 0; i < 6 && (await tabs()).length > 0; i++) {
    await page.locator(".tab-close").first().click();
    await settle();
  }
  check((await tabs()).length === 0 && (await page.$eval("#welcome-screen", (e) => !e.classList.contains("hidden"))), "closing the last tab shows the welcome screen");
  const left = await page.evaluate(() => [...window.__e2e.claims.entries()]);
  // The tab moved to another window keeps its file: it is open there.
  check(left.length === 1 && left[0][1] === moved2.tab, `files are freed when their tab closes, not when it moves to another window (${left.length} still held)`);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
