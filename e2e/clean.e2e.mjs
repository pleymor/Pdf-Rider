#!/usr/bin/env node
// End-to-end check of "Clean up the scan" on the real app page (index.html +
// src/main.ts) in Chromium: the sheet (from the Scan sheet and the File menu),
// the before / after preview and its colours, the progress and Cancel, the
// new file "… (cleaned).pdf" (never the original) opened in a new tab with
// its text, and the documents with no scan.
//
// Tauri's IPC is replaced by a fake of the Rust side: clean_preview returns a
// whitened JPEG of the page it is handed, clean_page answers known words, and
// write_cleaned_pdf builds the new file in JS. The cleaning itself is checked
// by cargo test (src-tauri/src/cleanup.rs, synthetic scans read by Windows'
// OCR before and after); the PDFs here are synthetic.
//
//   node e2e/clean.e2e.mjs        (or: npm run e2e:clean)
//
// Env: CHROMIUM (browser binary; default: playwright-core's), SHOTS (folder
// for screenshots), THEME (light, the default, or dark), LANG_UI (en, the
// default, or fr).
// Exit code 1 when a check fails.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// ── Synthetic PDFs ────────────────────────────────────────────────────────────

/** Assembles objects (strings or { dict, data } streams) into a PDF. */
function assemble(objects) {
  const parts = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  let len = parts[0].length;
  const offsets = [];
  const push = (b) => { parts.push(b); len += b.length; };
  objects.forEach((o, i) => {
    offsets.push(len);
    if (typeof o === "string") push(Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, "latin1"));
    else {
      push(Buffer.from(`${i + 1} 0 obj\n${o.dict.replace(">>", ` /Length ${o.data.length} >>`)}\nstream\n`, "latin1"));
      push(o.data);
      push(Buffer.from("\nendstream\nendobj\n", "latin1"));
    }
  });
  const xref = len;
  let tail = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) tail += `${String(off).padStart(10, "0")} 00000 n \n`;
  tail += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  push(Buffer.from(tail, "latin1"));
  return Buffer.concat(parts);
}

// A scanned letter page, 150 dpi: gray paper, dark bars where the lines of
// text would be (what the image shows matters to the eye only: the fake
// engine knows what it "reads").
const W = 1240, H = 1754; // A4 at 150 dpi
/** The words on each scanned page, with their box in the image's pixels. */
const WORDS = [
  [["Invoice", 150, 200, 330, 60], ["2026-0417", 520, 200, 380, 60]],
  [["Total", 150, 300, 150, 40], ["due:", 320, 300, 110, 40], ["3", 450, 300, 30, 40], ["699,60", 500, 300, 170, 40], ["EUR", 690, 300, 110, 40]],
  [["Garçon", 150, 400, 220, 40], ["café", 390, 400, 140, 40]],
];
function scanImage() {
  const px = Buffer.alloc(W * H, 236);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) px[y * W + x] = 236 - ((x * 7 + y * 13) % 11); // grain
  for (const line of WORDS) {
    for (const [, x, y, w, h] of line) {
      for (let yy = y + 6; yy < y + h - 6; yy++) for (let xx = x; xx < x + w; xx++) px[yy * W + xx] = 40;
    }
  }
  return deflateSync(px);
}
const IMAGE = scanImage();

/** `pages` scanned pages (an image each, no text); `layers` the invisible text to add per page. */
function scannedPdf(pages, layers = {}) {
  const objs = [];
  const add = (o) => { objs.push(o); return objs.length; };
  add(""); add(""); // catalog, pages
  const img = add({ dict: `<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode >>`, data: IMAGE });
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const kids = [];
  for (let p = 1; p <= pages; p++) {
    let content = "q 595 0 0 842 0 0 cm /Im1 Do Q\n";
    for (const w of layers[p] ?? []) {
      const n = Math.max(w.text.length, 1);
      const a = (w.x1 - w.x0) / (n * 0.5), b = (w.y1 - w.y0) / (n * 0.5);
      const vx = w.x2 - w.x0, vy = w.y2 - w.y0;
      const ox = w.x0 + 0.2 * vx, oy = w.y0 + 0.2 * vy;
      const hex = Buffer.from(w.text, "latin1").toString("hex").toUpperCase();
      content += `BT 3 Tr /PdfRiderOcr 1 Tf ${[a, b, vx, vy, ox, oy].map((v) => v.toFixed(3)).join(" ")} Tm <${hex}> Tj ET\n`;
    }
    const stream = add({ dict: "<< >>", data: Buffer.from(content, "latin1") });
    kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 ${img} 0 R >> /Font << /PdfRiderOcr ${font} 0 R >> >> /Contents ${stream} 0 R >>`));
  }
  objs[0] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  return assemble(objs);
}

/** A born-digital page: text, no image. */
function textPdf() {
  const content = "BT /F1 24 Tf 72 760 Td (A typed letter) Tj ET";
  return assemble([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    { dict: "<< >>", data: Buffer.from(content, "latin1") },
  ]);
}

const DIR = "C:\\E2E\\Scans\\";
const FILES = new Map([
  [`${DIR}scan.pdf`, scannedPdf(2)],
  [`${DIR}typed.pdf`, textPdf()],
]);

// ── The fake Rust side ────────────────────────────────────────────────────────

function fakeTauri() {
  try { localStorage.setItem("pdf-rider-settings", JSON.stringify({ language: window.__E2E_LANG || "en", theme: window.__E2E_THEME || "light", ocrLanguage: "" })); } catch {}
  const cbs = new Map();
  const listeners = new Map();
  let next = 1;
  const e2e = window.__e2e = {
    inbox: [], previews: [], cleanCalls: [], written: [], dropped: [], dialogs: [], langSettings: 0,
    cleanDelay: 0, ocrError: null, saveTarget: null,
    languages: [{ tag: "en-US", name: "English (United States)" }, { tag: "fr-FR", name: "Français (France)" }],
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
    async invoke(cmd, args, options) {
      switch (cmd) {
        case "plugin:event|listen":
          if (!listeners.has(args.event)) listeners.set(args.event, []);
          listeners.get(args.event).push(args.handler);
          return args.handler;
        case "boot_window": return { label: "main", role: "viewer" };
        case "take_inbox": return e2e.inbox.splice(0);
        case "read_annotations": return [];
        case "plugin:path|resolve_directory": return "C:\\Temp\\";
        case "plugin:path|basename": return String(args.path).split("\\").pop();
        case "ocr_languages": return e2e.languages;
        case "clean_preview": {
          const h = options?.headers ?? {};
          const width = Number(h["x-width"]), height = Number(h["x-height"]);
          e2e.previews.push({ bytes: args.length, width, height, dpi: Number(h["x-dpi"]), mode: h["x-mode"] });
          // "Cleaned": the paper made white, the ink kept (gray in gray and black & white)
          const c = document.createElement("canvas");
          c.width = width; c.height = height;
          const img = new ImageData(width, height);
          for (let i = 0, j = 0; j < args.length; i += 4, j += 3) {
            const l = (args[j] + args[j + 1] + args[j + 2]) / 3;
            const v = l > 150 ? 255 : (h["x-mode"] === "bw" ? 0 : l);
            img.data[i] = h["x-mode"] === "color" ? (l > 150 ? 255 : args[j]) : v;
            img.data[i + 1] = h["x-mode"] === "color" ? (l > 150 ? 255 : args[j + 1]) : v;
            img.data[i + 2] = h["x-mode"] === "color" ? (l > 150 ? 255 : args[j + 2]) : v;
            img.data[i + 3] = 255;
          }
          c.getContext("2d").putImageData(img, 0, 0);
          const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.8));
          return await blob.arrayBuffer();
        }
        case "clean_page": {
          const h = options?.headers ?? {};
          const width = Number(h["x-width"]), height = Number(h["x-height"]);
          const page = Number(h["x-page"]);
          e2e.cleanCalls.push({ bytes: args.length, width, height, dpi: Number(h["x-dpi"]), mode: h["x-mode"], session: h["x-session"], page, language: h["x-language"] ?? "" });
          if (e2e.cleanDelay) await new Promise((r) => setTimeout(r, e2e.cleanDelay));
          if (e2e.ocrError) return { angle: 0.8, ocr: null, ocrError: e2e.ocrError };
          const k = width / 1240;
          const line = window.__WORDS[(page - 1) % 3];
          return { angle: 0.8, ocrError: null, ocr: { language: "en-US", angle: 0, lines: [{ words: line.map(([text, x, y, w, hh]) => ({ text, x: x * k, y: y * k, w: w * k, h: hh * k })) }] } };
        }
        case "write_cleaned_pdf":
          e2e.written.push(args);
          await fetch(`/__clean`, { method: "POST", body: JSON.stringify(args) });
          return args.pages.length;
        case "drop_clean_session": e2e.dropped.push(args.session); return null;
        case "save_pdf_dialog":
          e2e.dialogs.push(args);
          return e2e.saveTarget === undefined ? null : (e2e.saveTarget ?? args.currentPath);
        case "save_annotated_pdf": return null;
        case "open_language_settings": e2e.langSettings++; return null;
        case "plugin:dialog|message": return "Cancel";
        case "plugin:window|is_maximized": return false;
        default: return null;
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}


// ── Run ───────────────────────────────────────────────────────────────────────

const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5207, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
let failed = false;
const check = (ok, what) => { if (!ok) failed = true; console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };
const shot = (page, name) => process.env.SHOTS ? page.screenshot({ path: join(process.env.SHOTS, name) }) : null;
const SUFFIX = (process.env.LANG_UI || "en") === "fr" ? "nettoyé" : "cleaned";

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: "en-US" });
  page.on("pageerror", (e) => { console.error("page error:", e.message); failed = true; });
  if (process.env.DEBUG) page.on("console", (m) => console.log("console:", m.type(), m.text()));
  await page.route("**/__pdf/**", (r) => {
    const p = decodeURIComponent(new URL(r.request().url()).pathname.slice("/__pdf/".length));
    const body = FILES.get(p);
    return body ? r.fulfill({ body, contentType: "application/pdf" }) : r.fulfill({ status: 404 });
  });
  // The new file write_cleaned_pdf writes: the pages with their words as invisible text.
  await page.route("**/__clean", (r) => {
    const args = JSON.parse(r.request().postData());
    const layers = Object.fromEntries(args.pages.map((p) => [p.page, p.words]));
    FILES.set(args.outputPath, scannedPdf(2, layers));
    return r.fulfill({ status: 204 });
  });
  await page.addInitScript(([theme, lang, words]) => { window.__E2E_THEME = theme; window.__E2E_LANG = lang; window.__WORDS = words; },
    [process.env.THEME || "light", process.env.LANG_UI || "en", WORDS]);
  await page.addInitScript(fakeTauri);
  await page.goto(`${base}index.html`);
  await page.waitForSelector("#tabstrip .tab-add");

  const open = async (path) => {
    await page.evaluate((p) => { window.__e2e.inbox.push({ kind: "open", path: p }); window.__e2e.emit("inbox"); }, path);
    await page.waitForFunction(() => [...document.querySelectorAll(".panes > .viewer-scroll:not([hidden]) .page-canvas")].some((c) => c.width > 0), null, { timeout: 30000 });
  };
  const toast = () => page.$eval("#toast", (e) => e.textContent ?? "").catch(() => "");
  const e2e = () => page.evaluate(() => ({ ...window.__e2e, emit: undefined }));
  const sheetOpen = () => page.$eval("#clean-modal", (e) => !e.classList.contains("hidden"));
  const fileMenu = async (re) => {
    await page.click('.menubar-item[data-menu-id="file"]');
    const entry = page.locator("#menu-btn-file + .menu-dropdown .menu-entry", { hasText: re });
    if (await entry.count()) { await entry.first().click(); return true; }
    await page.keyboard.press("Escape");
    return false;
  };
  const shownText = () => page.$$eval(".panes > .viewer-scroll:not([hidden]) .page-text-layer", (ls) => ls.map((l) => l.textContent).join(" "));
  const previewsShown = () => page.evaluate(() => ["clean-before-img", "clean-after-img"].map((id) => {
    const i = document.getElementById(id);
    return i.complete && i.naturalWidth > 0 && i.getBoundingClientRect().width > 0;
  }));

  // 1. A born-digital document: nothing to clean, said so
  await open(`${DIR}typed.pdf`);
  check(await fileMenu(/Clean up the scan|Nettoyer le scan/), "the File menu has a Clean up the scan entry");
  await page.waitForFunction(() => /no scanned page|pas de page numérisée/.test(document.querySelector("#toast")?.textContent ?? ""), null, { timeout: 8000 }).catch(() => {});
  check(/no scanned page|pas de page numérisée/.test(await toast()), `a document without scans says there is nothing to clean (${await toast()})`);
  check(!(await sheetOpen()), "and the sheet does not stay open");

  // 2. A scan: the Scan sheet leads to the clean sheet, colour by default, with a preview
  await open(`${DIR}scan.pdf`);
  await page.click('.rail [data-tool="scan"]');
  await page.waitForSelector("#scan-clean-btn", { state: "visible", timeout: 3000 }).catch(() => {});
  await shot(page, "clean-scan-sheet.png");
  await page.click("#scan-clean-btn");
  await page.waitForSelector("#clean-modal:not(.hidden)", { timeout: 3000 }).catch(() => {});
  check(await sheetOpen(), "the Scan sheet's Clean up button opens the clean sheet");
  check(await page.$eval('input[name="clean-mode"][value="color"]', (e) => e.checked), "colours are kept by default");
  await page.waitForFunction(() => { const i = document.getElementById("clean-after-img"); return i.complete && i.naturalWidth > 0; }, null, { timeout: 15000 }).catch(() => {});
  let s = await e2e();
  const pv = s.previews[0];
  check(pv && pv.mode === "color" && pv.bytes === pv.width * pv.height * 3 && Math.abs(pv.dpi - 150) < 1,
    `the preview page is handed over in RGB at 150 dpi (${pv?.width}×${pv?.height}, ${pv?.dpi?.toFixed?.(0)} dpi, ${pv?.mode})`);
  const shown = await previewsShown();
  check(shown[0] && shown[1], `before and after are shown side by side (${shown})`);
  check(/Page 1/.test(await page.$eval("#clean-preview-note", (e) => e.textContent)), "the preview names its page");
  check(s.cleanCalls.length === 0 && s.written.length === 0, "nothing is cleaned without a click");
  await shot(page, "clean-sheet.png");

  // 3. Gray: the preview follows
  await page.click('label:has(input[name="clean-mode"][value="gray"])');
  await page.waitForFunction(() => window.__e2e.previews.length >= 2, null, { timeout: 8000 }).catch(() => {});
  s = await e2e();
  check(s.previews.at(-1)?.mode === "gray", `changing the colours updates the preview (${s.previews.at(-1)?.mode})`);

  // 4. Clean up, then Cancel: nothing is written
  await page.evaluate(() => { window.__e2e.cleanDelay = 800; });
  await page.click("#clean-run-btn");
  await page.waitForFunction(() => !document.getElementById("clean-progress-row").hidden, null, { timeout: 8000 }).catch(() => {});
  const prog = await page.$eval("#clean-progress-text", (e) => e.textContent);
  check(/1 of 2|1 sur 2/.test(prog), `progress shows the page (${prog})`);
  check(/Cancel|Annuler/.test(await page.$eval("#clean-cancel-btn", (e) => e.textContent)), "the footer button becomes Cancel");
  check(await page.$eval("#clean-run-btn", (e) => e.disabled), "Clean up waits while it runs");
  await shot(page, "clean-progress.png");
  await page.click("#clean-cancel-btn");
  await page.waitForFunction(() => /cancel|annul/i.test(document.querySelector("#toast")?.textContent ?? ""), null, { timeout: 10000 }).catch(() => {});
  s = await e2e();
  check(s.written.length === 0 && s.dropped.length === 1, `Cancel writes nothing and forgets the pages cleaned (${s.written.length} written, ${s.dropped.length} dropped)`);
  check(/cancel|annul/i.test(await toast()), `a toast says it was cancelled (${await toast()})`);

  // 5. Clean up to the end: a new file, opened in a new tab
  await page.evaluate(() => { window.__e2e.cleanDelay = 0; window.__e2e.cleanCalls = []; });
  await page.click('.rail [data-tool="scan"]');
  await page.click("#scan-clean-btn");
  await page.waitForSelector("#clean-modal:not(.hidden)", { timeout: 3000 }).catch(() => {});
  await page.click('label:has(input[name="clean-mode"][value="gray"])');
  await page.click("#clean-run-btn");
  await page.waitForFunction(() => window.__e2e.written.length > 0, null, { timeout: 20000 }).catch(() => {});
  s = await e2e();
  const dlg = s.dialogs.at(-1);
  check(dlg && dlg.currentPath === `${DIR}scan (${SUFFIX}).pdf` && dlg.inOriginalFolder === true,
    `Save As suggests a new file next to the original (${dlg?.currentPath})`);
  const c0 = s.cleanCalls[0];
  check(s.cleanCalls.length === 2 && c0 && c0.bytes === c0.width * c0.height * 3 && Math.abs(c0.dpi - 300) < 1 && c0.mode === "gray",
    `each scanned page is cleaned in RGB at 300 dpi in the chosen colours (${s.cleanCalls.length} pages, ${c0?.width}×${c0?.height}, ${c0?.mode})`);
  check(new Set(s.cleanCalls.map((c) => c.session)).size === 1 && s.cleanCalls.map((c) => c.page).join() === "1,2", "in one session, page by page");
  const wr = s.written[0];
  check(wr && wr.inputPath === `${DIR}scan.pdf` && wr.outputPath === `${DIR}scan (${SUFFIX}).pdf` && wr.session === c0?.session,
    `the new file is written from the original (${wr?.inputPath} → ${wr?.outputPath})`);
  const m = wr?.pages[0].matrix.map((v) => Math.round(v));
  check(m && m.join() === "595,0,0,842,0,0", `the cleaned image covers its page (${m})`);
  const w0 = wr?.pages[0].words[0];
  check(w0 && w0.text === "Invoice " && Math.abs(w0.x0 - 72) < 1, `the words read again are placed in PDF points (${w0?.text}@${w0?.x0?.toFixed(1)})`);
  await page.waitForFunction((name) => [...document.querySelectorAll(".tab .tab-name")].some((e) => e.textContent === name), `scan (${SUFFIX}).pdf`, { timeout: 15000 }).catch(() => {});
  const tabs = await page.$$eval(".tab .tab-name", (es) => es.map((e) => e.textContent));
  check(tabs.includes(`scan (${SUFFIX}).pdf`) && tabs.includes("scan.pdf"), `the new file opens in a new tab, the original stays (${tabs.join(", ")})`);
  check(await page.$eval(".tab.active .tab-name", (e) => e.textContent) === `scan (${SUFFIX}).pdf`, "the new tab is in front");
  await page.waitForFunction(() => document.querySelector(".panes > .viewer-scroll:not([hidden]) .page-text-layer")?.textContent.includes("Invoice"), null, { timeout: 15000 }).catch(() => {});
  check(/Invoice/.test(await shownText()), "its text is selectable");
  check(/2 pages/.test(await toast()) || /2 pages nettoyées/.test(await toast()), `a toast counts the pages (${await toast()})`);
  check(!(await sheetOpen()), "the sheet closes");
  check(!(await page.$$eval(".tab", (ts) => ts.some((t) => t.classList.contains("dirty")))), "no tab is marked modified");
  await shot(page, "clean-done.png");

  // 6. Choosing the original's name is refused
  await page.click(".tab >> nth=1");
  await page.waitForTimeout(300);
  await page.evaluate((p) => { window.__e2e.saveTarget = p; window.__e2e.written = []; }, `${DIR}scan.pdf`);
  await page.click('.rail [data-tool="scan"]');
  await page.click("#scan-clean-btn");
  await page.waitForSelector("#clean-modal:not(.hidden)", { timeout: 3000 }).catch(() => {});
  await page.waitForFunction(() => { const i = document.getElementById("clean-after-img"); return i.complete && i.naturalWidth > 0; }, null, { timeout: 15000 }).catch(() => {});
  await page.click("#clean-run-btn");
  await page.waitForTimeout(800);
  s = await e2e();
  check(s.written.length === 0 && /another name|autre nom/.test(await toast()), `the original is never overwritten (${await toast()})`);

  // …nor a file open in a tab (the cleaned copy made above)
  await page.evaluate((p) => { window.__e2e.saveTarget = p; }, `${DIR}scan (${SUFFIX}).pdf`);
  await page.click("#clean-run-btn");
  await page.waitForTimeout(800);
  s = await e2e();
  check(s.written.length === 0 && /open in a tab|ouvert dans un onglet/.test(await toast()), `a file open in a tab is not written over (${await toast()})`);

  // 7. No OCR language: the pages are cleaned anyway, and the toast says how to add one
  await page.evaluate(() => { window.__e2e.saveTarget = "C:\\E2E\\Scans\\scan-2.pdf"; window.__e2e.ocrError = "OCR_NO_LANGUAGE"; });
  await page.click("#clean-run-btn");
  await page.waitForFunction(() => window.__e2e.written.length > 0, null, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(500);
  s = await e2e();
  check(s.written.length === 1 && s.written[0].pages.every((p) => p.words.length === 0), "without a language the pages are cleaned without text");
  check(/language|langue/i.test(await toast()), `and the toast explains it (${await toast()})`);
  const before = s.langSettings;
  await page.click("#toast .toast-act").catch(() => {});
  check((await e2e()).langSettings === before + 1, "its button opens Windows' language settings");

  // 8. The smallest window (560 × 360): the sheet's buttons stay reachable
  await page.evaluate(() => { window.__e2e.ocrError = null; });
  await page.setViewportSize({ width: 560, height: 360 });
  await page.click(".tab >> nth=1");
  await page.waitForTimeout(300);
  await page.click('.rail [data-tool="scan"]').catch(() => {});
  await page.click("#scan-clean-btn").catch(() => {});
  await page.waitForSelector("#clean-modal:not(.hidden)", { timeout: 3000 }).catch(() => {});
  const fit = await page.evaluate(() => {
    const r = document.getElementById("clean-run-btn").getBoundingClientRect();
    const sheet = document.getElementById("clean-modal").getBoundingClientRect();
    return { right: r.right, bottom: r.bottom, sheetRight: sheet.right, w: innerWidth, h: innerHeight };
  });
  check(fit.right <= fit.w && fit.bottom <= fit.h && fit.sheetRight <= fit.w, `at 560 × 360 Clean up stays in view (${Math.round(fit.right)}×${Math.round(fit.bottom)})`);
  await shot(page, "clean-small.png");
} catch (err) {
  console.error(err);
  failed = true;
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
