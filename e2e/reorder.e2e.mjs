#!/usr/bin/env node
// End-to-end check of reordering pages in Manage pages, on the real app page
// (index.html + src/main.ts) in Chromium: dragging a page, and a selection of
// pages, to a new place; Ctrl+arrow keys, announced to screen readers; the
// move listed with the pending changes; Undo (button and Ctrl+Z); Esc during
// a drag; Apply. Tauri's IPC is replaced by a fake of the Rust side: its
// modify_pages records the operations, and the copy it "writes" is served
// with the pages in the order they name, so the viewer shows the result.
// The Rust tests (cargo test, `order`) check the saved file itself.
//
//   node e2e/reorder.e2e.mjs        (or: npm run e2e:reorder)
//
// Env: CHROMIUM (browser binary; default: playwright-core's), SHOTS (folder
// for screenshots of the drag). Exit code 1 when a check fails.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** A minimal A4 PDF whose pages say "<title> - page <n>" for each n of `pages`. */
function buildPdf(title, pages) {
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const catalog = add("");
  const pagesObj = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = [];
  for (const p of pages) {
    const content = `BT /F1 40 Tf 60 700 Td (${title} - page ${p}) Tj ET\nBT /F1 200 Tf 200 300 Td (${p}) Tj ET`;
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

const FILE = "C:\\E2E\\Docs\\report.pdf";
const PAGES = [1, 2, 3, 4, 5];

// The fake Rust side, installed before the app's scripts run.
function fakeTauri() {
  // English interface (the app defaults to French).
  try { localStorage.setItem("pdf-rider-settings", JSON.stringify({ language: "en", theme: "dark" })); } catch {}
  const cbs = new Map();
  const listeners = new Map();
  let next = 1;
  const e2e = window.__e2e = {
    inbox: [], modified: [],
    emit(event, payload) {
      for (const id of listeners.get(event) ?? []) cbs.get(id)?.({ event, id: 0, payload });
    },
  };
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
        case "claim_file": case "release_file": case "file_open_elsewhere": return null;
        case "read_annotations": return [];
        case "plugin:path|resolve_directory": return "C:\\Temp\\";
        case "plugin:path|basename": return String(args.path).split("\\").pop();
        case "modify_pages": e2e.modified.push(args); return null;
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
  await page.route("**/__pdf/**", async (r) => {
    const p = decodeURIComponent(new URL(r.request().url()).pathname.slice("/__pdf/".length));
    const name = p.split("\\").pop();
    // The copy modify_pages wrote: its pages in the order of the operations, deleted ones left out.
    if (name.includes("pages-")) {
      const last = await page.evaluate(() => window.__e2e.modified.at(-1));
      const order = last ? last.operations.filter((o) => !o.delete).map((o) => o.page) : PAGES;
      return r.fulfill({ body: buildPdf("REPORT", order), contentType: "application/pdf" });
    }
    return name === "report.pdf" ? r.fulfill({ body: buildPdf("REPORT", PAGES), contentType: "application/pdf" }) : r.fulfill({ status: 404 });
  });
  await page.addInitScript(fakeTauri);
  await page.goto(`${base}index.html`);
  await page.waitForSelector("#tabstrip .tab-add");
  const settle = () => page.waitForTimeout(400);

  await page.evaluate((p) => { window.__e2e.inbox.push({ kind: "open", path: p }); window.__e2e.emit("inbox"); }, FILE);
  await page.waitForFunction(() => [...document.querySelectorAll(".page-canvas")].some((c) => c.width > 0), null, { timeout: 60000 }); // the first run waits for Vite to bundle pdf.js

  // Manage pages
  await page.click('.rail-tool[data-tool="pages"]');
  await page.waitForFunction(() => {
    const c = [...document.querySelectorAll(".page-thumbnail-card canvas")];
    return c.length === 5 && c.every((x) => x.width > 0);
  }, null, { timeout: 15000 });
  const order = () => page.$$eval(".page-thumbnail-card .page-number", (els) => els.map((e) => Number(e.textContent)));
  const footer = () => page.$eval(".pm-pending", (e) => e.textContent);
  const live = () => page.$eval(".pm-live", (e) => e.textContent).catch(() => "(no live region)");
  const thumb = (n) => page.locator(".page-thumbnail-card", { has: page.locator(".page-number", { hasText: new RegExp(`^${n}$`) }) }).locator(".page-thumbnail-canvas-wrapper");
  const centre = async (n) => { const b = await thumb(n).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, left: b.x, right: b.x + b.width }; };
  check(JSON.stringify(await order()) === "[1,2,3,4,5]", `the thumbnails come in the document's order (${await order()})`);
  const hint = await page.$eval(".page-manager-grid", (g) => document.getElementById(g.getAttribute("aria-describedby"))?.textContent ?? "");
  check(/drag pages or press Ctrl\+arrow keys/.test(hint),
    "the thumbnails tell screen readers how to move pages");

  // 1. Drag page 5 in front of page 1, with the insertion mark on the way
  let from = await centre(5);
  let to = await centre(1);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.left + 8, to.y, { steps: 12 });
  const mark = await page.$$eval(".page-thumbnail-card.drop-before .page-number", (els) => els.map((e) => e.textContent));
  const dimmed = await page.$$eval(".page-thumbnail-card.drag-source .page-number", (els) => els.map((e) => e.textContent));
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, "reorder-drag.png") });
  await page.mouse.up();
  await settle();
  check(mark.join() === "1" && dimmed.join() === "5", `while dragging, a mark shows where the page lands, in front of page 1 (mark ${mark}, dragged ${dimmed})`);
  check(JSON.stringify(await order()) === "[5,1,2,3,4]", `dragging page 5 in front of page 1 moves it there (${await order()})`);
  check((await footer()).includes("page 5 moved to position 1"), `the footer lists the move (${await footer()})`);
  check(await page.$eval(".pm-undo", (b) => !b.disabled).catch(() => false), "Undo is offered");

  // 2. Keyboard: Ctrl+← moves the selected page and says where it went
  await thumb(2).click();
  await page.keyboard.press("Control+ArrowLeft");
  await settle();
  check(JSON.stringify(await order()) === "[5,2,1,3,4]", `Ctrl+← moves page 2 one place back (${await order()})`);
  check((await live()) === "Page 2 moved to position 2.", `and it is announced (${await live()})`);
  check(await page.evaluate(() => document.activeElement?.querySelector(".page-number")?.textContent) === "2", "page 2 keeps the focus");

  // 3. Drag a selection (pages 3 and 4) in front of page 5
  await thumb(3).click();
  await thumb(4).click({ modifiers: ["Shift"] });
  from = await centre(4);
  to = await centre(5);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.left + 8, to.y, { steps: 12 });
  await page.mouse.up();
  await settle();
  check(JSON.stringify(await order()) === "[3,4,5,2,1]", `dragging a selection moves its pages together (${await order()})`);
  const sel = await page.$$eval('.page-thumbnail-card[aria-selected="true"] .page-number', (els) => els.map((e) => e.textContent));
  check(sel.join() === "3,4", `the moved pages stay selected (${sel})`);

  // 4. Undo: Ctrl+Z, then the button
  await page.keyboard.press("Control+z");
  await settle();
  check(JSON.stringify(await order()) === "[5,2,1,3,4]", `Ctrl+Z undoes the last move (${await order()})`);
  await page.click(".pm-undo", { timeout: 2000 }).catch(() => {});
  await settle();
  check(JSON.stringify(await order()) === "[5,1,2,3,4]", `Undo undoes the one before (${await order()})`);

  // 5. Esc during a drag drops nothing and leaves Manage pages open
  from = await centre(1);
  to = await centre(4);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.right - 8, to.y, { steps: 12 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await settle();
  check(JSON.stringify(await order()) === "[5,1,2,3,4]", `Esc during a drag moves nothing (${await order()})`);
  check(await page.$eval(".pm-page", (e) => !e.classList.contains("hidden")), "and Manage pages stays open");

  // 6. Apply: modify_pages gets the pages in their new order; the viewer shows it
  await page.click(".pm-footer .btn.brand");
  await page.waitForFunction(() => window.__e2e.modified.length > 0, null, { timeout: 5000 }).catch(() => {});
  const sent = await page.evaluate(() => window.__e2e.modified.at(-1)?.operations.map((o) => o.page));
  check(JSON.stringify(sent) === "[5,1,2,3,4]", `Apply sends the pages in their new order (${JSON.stringify(sent)})`);
  await page.waitForFunction(() => /page 5/.test(document.querySelector('.page-wrapper[data-page="1"] .page-text-layer')?.textContent ?? ""), null, { timeout: 15000 }).catch(() => {});
  const first = await page.$eval('.page-wrapper[data-page="1"] .page-text-layer', (e) => e.textContent).catch(() => "");
  check(/page 5/.test(first), `the document opens again with page 5 first (${first.slice(0, 30)})`);
  check(await page.$eval(".tab.active", (e) => e.classList.contains("dirty")), "the document has changes to save");
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
