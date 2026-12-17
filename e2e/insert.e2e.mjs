#!/usr/bin/env node
// End-to-end check of inserting pages in Manage pages, on the real app page
// (index.html + src/main.ts) in Chromium: Insert pages… (a choice of pages,
// before a page), a blank page, a password-protected file (wrong, then
// right password), a damaged file (refused with the reason), a PDF dropped
// on the thumbnails, Undo, and Apply. Tauri's IPC is replaced by a fake of
// the Rust side: its assemble_pages records the pages asked for, and the
// copy it "writes" is served with those pages, so the viewer shows the
// result. The Rust tests (cargo test, `insert`) check the saved file itself.
//
//   node e2e/insert.e2e.mjs        (or: npm run e2e:insert)
//
// Env: CHROMIUM (browser binary; default: playwright-core's), SHOTS (folder
// for screenshots). Exit code 1 when a check fails.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * A minimal PDF of `pages`: each is { title, n } (it says "<title> - page <n>",
 * A4) or { blank: [width, height] } (nothing on it).
 */
function buildPdf(pages) {
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const catalog = add("");
  const pagesObj = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = [];
  for (const p of pages) {
    if (p.blank) {
      kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${p.blank[0]} ${p.blank[1]}] /Resources << >> >>`));
      continue;
    }
    const content = `BT /F1 40 Tf 60 700 Td (${p.title} - page ${p.n}) Tj ET\nBT /F1 200 Tf 200 300 Td (${p.n}) Tj ET`;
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
// The files on the fake disk: their title and page count.
const FILES = { "report.pdf": ["REPORT", 5], "annex.pdf": ["ANNEX", 3], "secret.pdf": ["SECRET", 2] };
const doc = (name) => Array.from({ length: FILES[name][1] }, (_, i) => ({ title: FILES[name][0], n: i + 1 }));

// The fake Rust side, installed before the app's scripts run.
function fakeTauri() {
  // English interface (the app defaults to French).
  try { localStorage.setItem("pdf-rider-settings", JSON.stringify({ language: "en", theme: "dark" })); } catch {}
  const cbs = new Map();
  const listeners = new Map();
  let next = 1;
  const name = (p) => String(p).split("\\").pop();
  const counts = { "report.pdf": 5, "annex.pdf": 3, "secret.pdf": 2 };
  const e2e = window.__e2e = {
    inbox: [], assembled: [], modified: [], unlockTries: [], pick: null,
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
        case "plugin:path|basename": return name(args.path);
        case "open_pdf_dialog": return e2e.pick;
        case "pdf_lock_info": {
          const n = name(args.filePath);
          if (n === "damaged.pdf") throw "damaged.pdf: not a PDF";
          return n === "secret.pdf"
            ? { encrypted: true, needsPassword: true, restricted: false }
            : { encrypted: false, needsPassword: false, restricted: false };
        }
        case "unlock_pdf":
          e2e.unlockTries.push(args.password);
          if (args.password !== "letmein") throw "WRONG_PASSWORD";
          return { owner: false };
        case "check_merge_input": {
          const n = name(args.filePath);
          if (n === "damaged.pdf") throw "damaged.pdf is not a valid PDF or is damaged (invalid file header).";
          if (n.includes("unlocked-insert")) return counts["secret.pdf"];
          return counts[n];
        }
        case "assemble_pages": e2e.assembled.push(args); return args.pages.length;
        case "modify_pages": e2e.modified.push(args); return null;
        case "remove_unlocked": case "discard_unlocked": return 0;
        case "plugin:window|is_maximized": return false;
        default: return null;
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5198, strictPort: false }, logLevel: "error" });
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
    const n = p.split("\\").pop();
    // The copy assemble_pages wrote: the pages it was asked for.
    if (n.includes("pages-")) {
      const last = await page.evaluate(() => window.__e2e.assembled.at(-1));
      const pages = last.pages.map((pl) => pl.blank ? { blank: [pl.blank.width, pl.blank.height] }
        : pl.source === undefined ? { title: "REPORT", n: pl.page }
        : { title: last.sources[pl.source].includes("unlocked") ? "SECRET" : "ANNEX", n: pl.page });
      return r.fulfill({ body: buildPdf(pages), contentType: "application/pdf" });
    }
    if (n.includes("unlocked-insert")) return r.fulfill({ body: buildPdf(doc("secret.pdf")), contentType: "application/pdf" });
    return FILES[n] ? r.fulfill({ body: buildPdf(doc(n)), contentType: "application/pdf" }) : r.fulfill({ status: 404 });
  });
  await page.addInitScript(fakeTauri);
  await page.goto(`${base}index.html`);
  await page.waitForSelector("#tabstrip .tab-add");
  const settle = () => page.waitForTimeout(400);

  await page.evaluate((p) => { window.__e2e.inbox.push({ kind: "open", path: p }); window.__e2e.emit("inbox"); }, FILE);
  await page.waitForFunction(() => [...document.querySelectorAll(".page-canvas")].some((c) => c.width > 0), null, { timeout: 60000 }); // the first run waits for Vite to bundle pdf.js

  await page.click('.rail-tool[data-tool="pages"]');
  await page.waitForFunction(() => document.querySelectorAll(".page-thumbnail-card canvas").length === 5, null, { timeout: 15000 });
  const labels = () => page.$$eval(".page-thumbnail-card", (els) => els.map((e) => e.getAttribute("aria-label")));
  const footer = () => page.$eval(".pm-pending", (e) => e.textContent);
  const live = () => page.$eval(".pm-live", (e) => e.textContent);
  const sheetOpen = () => page.$eval("#pm-insert-sheet", (e) => !e.classList.contains("hidden"));
  const thumb = (label) => page.locator(`.page-thumbnail-card[aria-label="${label}"] .page-thumbnail-canvas-wrapper`);
  const pick = (p) => page.evaluate((x) => { window.__e2e.pick = x; }, p);

  // 1. Insert pages…: pages 2-3 of annex.pdf, before page 1
  await pick("C:\\E2E\\Docs\\annex.pdf");
  await page.getByRole("button", { name: "Insert pages\u2026" }).click();
  await page.waitForFunction(() => !document.getElementById("pm-insert-sheet")?.classList.contains("hidden"), null, { timeout: 5000 }).catch(() => {});
  check(await sheetOpen(), "Insert pages… opens a sheet asking which pages and where");
  check((await page.$eval("#pm-insert-lede", (e) => e.textContent)) === "annex.pdf has 3 pages.", "it names the file and its page count");
  check(await page.$eval("#pm-insert-side", (e) => e.getAttribute("aria-label") === "Before or after"), "its position lists have accessible names");
  await page.getByLabel("Only these pages:").first().check();
  await page.fill("#pm-insert-range", "2-3");
  await page.selectOption("#pm-insert-side", "before");
  await page.selectOption("#pm-insert-target", { label: "page 1" });
  if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, "insert-sheet.png") });
  const layout = await page.evaluate(() => {
    const sheet = document.getElementById("pm-insert-sheet").getBoundingClientRect();
    const inside = (id) => { const r = document.getElementById(id).getBoundingClientRect(); return r.width > 0 && r.left >= sheet.left && r.right <= sheet.right; };
    return { side: inside("pm-insert-side"), target: inside("pm-insert-target"), error: getComputedStyle(document.getElementById("pm-insert-error")).display };
  });
  check(layout.side && layout.target, "both position lists fit in the sheet");
  check(layout.error === "none", "no error box shows while there is no error");
  await page.click("#pm-insert-ok");
  await settle();
  check(!(await sheetOpen()), "Insert closes the sheet");
  check(JSON.stringify(await labels()) === JSON.stringify(["annex.pdf, page 2", "annex.pdf, page 3", "1", "2", "3", "4", "5"]),
    `pages 2 and 3 of annex.pdf come before page 1 (${await labels()})`);
  check((await live()) === "2 pages of annex.pdf inserted at positions 1 to 2.", `the insertion is announced (${await live()})`);
  check((await footer()).includes("pages 2 to 3 of annex.pdf inserted at positions 1 to 2"), `and listed with the pending changes (${await footer()})`);
  await page.waitForFunction(() => [...document.querySelectorAll(".page-thumbnail-card.inserted canvas")].every((c) => c.width > 0), null, { timeout: 10000 }).catch(() => {});
  check(await page.$$eval(".page-thumbnail-card.inserted canvas", (cs) => cs.length === 2 && cs.every((c) => c.width > 0)), "the inserted pages show their thumbnails");
  check((await page.$eval(".page-thumbnail-card.inserted .pm-origin", (e) => e.textContent)) === "annex.pdf", "and the file they come from, in words");

  // 2. A blank page after page 3, of its size
  await thumb("3").click();
  await page.getByRole("button", { name: "Blank page" }).click();
  await settle();
  check(JSON.stringify((await labels()).slice(4, 6)) === JSON.stringify(["3", "Blank page"]), `a blank page comes after the selected page (${await labels()})`);
  check((await live()) === "Blank page inserted at position 6.", `and it is announced (${await live()})`);

  // 3. A protected file: wrong password, then the right one
  await pick("C:\\E2E\\Docs\\secret.pdf");
  await page.getByRole("button", { name: "Insert pages\u2026" }).click();
  await page.waitForSelector("#password-dialog:not(.hidden)", { timeout: 5000 }).catch(() => {});
  check(/secret\.pdf is protected by a password\. Enter it to insert its pages\./.test(await page.$eval("#password-lede", (e) => e.textContent)), "a protected file asks for its password");
  await page.fill("#password-input", "nope");
  await page.click("#password-ok-btn");
  await page.waitForSelector("#password-error:not([hidden])", { timeout: 3000 }).catch(() => {});
  const wrong = await page.$eval("#password-error", (e) => e.textContent);
  check(/^Wrong password\./.test(wrong) && (await page.$eval("#password-dialog", (e) => !e.classList.contains("hidden"))), `a wrong password is said, and asked again (${wrong})`);
  await page.fill("#password-input", "letmein");
  await page.click("#password-ok-btn");
  await page.waitForFunction(() => !document.getElementById("pm-insert-sheet")?.classList.contains("hidden"), null, { timeout: 5000 }).catch(() => {});
  check((await page.$eval("#pm-insert-lede", (e) => e.textContent)) === "secret.pdf has 2 pages.", "then it asks which of its pages to insert");
  await page.click("#pm-insert-ok");
  await settle();
  check(JSON.stringify((await labels()).slice(5, 8)) === JSON.stringify(["Blank page", "secret.pdf, page 1", "secret.pdf, page 2"]),
    `its pages come in after the selected (blank) page (${await labels()})`);

  // 4. A damaged file is refused, with the reason
  await pick("C:\\E2E\\Docs\\damaged.pdf");
  const before = await labels();
  await page.getByRole("button", { name: "Insert pages\u2026" }).click();
  await page.waitForSelector(".toast.err", { timeout: 5000 }).catch(() => {});
  const toast = await page.$eval(".toast.err", (e) => e.textContent).catch(() => "");
  check(/Could not insert pages from damaged\.pdf/.test(toast) && /not a valid PDF or is damaged/.test(toast), `a damaged file is refused with the reason (${toast})`);
  check(!(await sheetOpen()) && JSON.stringify(await labels()) === JSON.stringify(before), "and nothing is inserted");

  // 5. A PDF dropped on the thumbnails goes where it is dropped (in front of page 2)
  const box = await thumb("2").boundingBox();
  await page.evaluate(({ x, y }) => window.__e2e.emit("tauri://drag-drop", { paths: ["C:\\E2E\\Docs\\annex.pdf"], position: { x, y } }),
    { x: box.x + 8, y: box.y + box.height / 2 });
  await page.waitForFunction(() => !document.getElementById("pm-insert-sheet")?.classList.contains("hidden"), null, { timeout: 5000 }).catch(() => {});
  const where = await page.evaluate(() => [document.getElementById("pm-insert-side").value, document.getElementById("pm-insert-target").selectedOptions[0]?.textContent]);
  check(where[0] === "before" && where[1] === "page 2", `a drop on page 2 proposes "before page 2" (${where})`);
  await page.getByLabel("Only these pages:").first().check();
  await page.fill("#pm-insert-range", "1");
  await page.keyboard.press("Enter");
  await settle();
  const afterDrop = await labels();
  check(afterDrop[afterDrop.indexOf("2") - 1] === "annex.pdf, page 1", `the dropped file's page lands in front of page 2 (${afterDrop})`);

  // 6. Undo takes it out again
  await page.keyboard.press("Control+z");
  await settle();
  check(!(await labels()).includes("annex.pdf, page 1"), `Ctrl+Z undoes the insertion (${await labels()})`);

  // 7. Apply: the pages go to assemble_pages; the document opens with them
  await page.click(".pm-footer .btn.brand");
  await page.waitForFunction(() => window.__e2e.assembled.length > 0, null, { timeout: 5000 }).catch(() => {});
  const sent = await page.evaluate(() => window.__e2e.assembled.at(-1));
  const kinds = sent?.pages.map((p) => p.blank ? "blank" : p.source === undefined ? `R${p.page}` : `S${p.source}:${p.page}`);
  check(JSON.stringify(kinds) === JSON.stringify(["S0:2", "S0:3", "R1", "R2", "R3", "blank", "S1:1", "S1:2", "R4", "R5"]),
    `Apply sends every page in order (${JSON.stringify(kinds)})`);
  check(sent?.sources?.[0] === "C:\\E2E\\Docs\\annex.pdf" && /unlocked-insert/.test(sent?.sources?.[1] ?? ""),
    "the protected file is read from its unlocked copy");
  check((await page.evaluate(() => window.__e2e.modified.length)) === 0, "the plain page operations are not used");
  await page.waitForFunction(() => /ANNEX - page 2/.test(document.querySelector('.page-wrapper[data-page="1"] .page-text-layer')?.textContent ?? ""), null, { timeout: 15000 }).catch(() => {});
  const first = await page.$eval('.page-wrapper[data-page="1"] .page-text-layer', (e) => e.textContent).catch(() => "");
  check(/ANNEX - page 2/.test(first), `the document opens again with the inserted page first (${first.slice(0, 30)})`);
  check(await page.$eval(".tab.active", (e) => e.classList.contains("dirty")), "the document has changes to save");
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
