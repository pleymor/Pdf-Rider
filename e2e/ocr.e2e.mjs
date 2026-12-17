#!/usr/bin/env node
// End-to-end check of text recognition (OCR) on the real app page (index.html
// + src/main.ts) in Chromium: the bar over a scanned document, progress and
// Cancel, the words placed on the page, the document reopened with selectable
// text and marked modified, Save, Export text, the Scan sheet, Settings › OCR
// and the "no language installed" way out.
//
// Tauri's IPC is replaced by a fake of the Rust side: the OCR engine answers
// known words for each page it is handed, and add_ocr_text builds the working
// copy in JS (the image and the words as invisible text, as
// src-tauri/src/pdf/ocr_text.rs writes them). The Rust side itself is checked
// by cargo test (including Windows' engine on synthetic scans); the real app
// by e2e/ocr-app.e2e.mjs on Windows. The PDFs are synthetic.
//
//   node e2e/ocr.e2e.mjs        (or: npm run e2e:ocr)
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
  [`${DIR}scan.pdf`, scannedPdf(3)],
  [`${DIR}typed.pdf`, textPdf()],
]);

// ── The fake Rust side ────────────────────────────────────────────────────────

function fakeTauri() {
  try { localStorage.setItem("pdf-rider-settings", JSON.stringify({ language: window.__E2E_LANG || "en", theme: window.__E2E_THEME || "light", ocrLanguage: "" })); } catch {}
  const cbs = new Map();
  const listeners = new Map();
  let next = 1;
  const e2e = window.__e2e = {
    inbox: [], ocrCalls: [], added: [], saved: [], textSaved: [], langSettings: 0,
    ocrDelay: 0, ocrError: null, words: null, textTarget: "C:\\E2E\\Scans\\scan.txt",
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
        case "ocr_page": {
          const h = options?.headers ?? {};
          const width = Number(h["x-width"]), height = Number(h["x-height"]);
          const n = e2e.ocrCalls.length;
          e2e.ocrCalls.push({ bytes: args.length, width, height, language: h["x-language"] ?? "" });
          if (e2e.ocrDelay) await new Promise((r) => setTimeout(r, e2e.ocrDelay));
          if (e2e.ocrError) throw e2e.ocrError;
          // The words of "page" n % 3, scaled from the 150 dpi scan to the image handed over
          const k = width / 1240;
          const line = window.__WORDS[n % 3];
          return { language: "en-US", angle: 0, lines: [{ words: line.map(([text, x, y, w, hh]) => ({ text, x: x * k, y: y * k, w: w * k, h: hh * k })) }] };
        }
        case "add_ocr_text":
          e2e.added.push(args);
          await fetch(`/__ocr`, { method: "POST", body: JSON.stringify(args) });
          return args.pages.length;
        case "save_annotated_pdf": e2e.saved.push(args); return null;
        case "save_text_dialog": return e2e.textTarget;
        case "write_text_file": e2e.textSaved.push(args); return null;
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

const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5201, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
let failed = false;
const check = (ok, what) => { if (!ok) failed = true; console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };
const shot = (page, name) => process.env.SHOTS ? page.screenshot({ path: join(process.env.SHOTS, name) }) : null;

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: "en-US" });
  page.on("pageerror", (e) => { console.error("page error:", e.message); failed = true; });
  if (process.env.DEBUG) page.on("console", (m) => console.log("console:", m.type(), m.text()));
  await page.route("**/__pdf/**", (r) => {
    const p = decodeURIComponent(new URL(r.request().url()).pathname.slice("/__pdf/".length));
    const body = FILES.get(p);
    return body ? r.fulfill({ body, contentType: "application/pdf" }) : r.fulfill({ status: 404 });
  });
  // The working copy add_ocr_text writes: the scan with the words as invisible text.
  await page.route("**/__ocr", (r) => {
    const args = JSON.parse(r.request().postData());
    const layers = Object.fromEntries(args.pages.map((p) => [p.page, p.words]));
    FILES.set(args.outputPath, scannedPdf(3, layers));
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
  const bar = () => page.$eval("#ocr-bar", (e) => ({ hidden: e.hidden, state: e.dataset.state, text: e.querySelector(".ocrbar-text").textContent }));
  const toast = () => page.$eval("#toast", (e) => e.textContent ?? "").catch(() => "");
  const e2e = () => page.evaluate(() => ({ ...window.__e2e, emit: undefined }));
  const shownText = () => page.$$eval(".panes > .viewer-scroll:not([hidden]) .page-text-layer", (ls) => ls.map((l) => l.textContent).join(" "));

  // 1. A born-digital document: no bar
  await open(`${DIR}typed.pdf`);
  await page.waitForTimeout(2200);
  let b = await bar();
  check(b.hidden, "a document with text shows no OCR bar");

  // 2. A scanned document: the bar offers recognition, nothing runs by itself
  await open(`${DIR}scan.pdf`);
  await page.waitForFunction(() => !document.getElementById("ocr-bar").hidden, null, { timeout: 8000 }).catch(() => {});
  b = await bar();
  check(!b.hidden && b.state === "offer", `a scanned document shows the bar (${b.state}: "${b.text}")`);
  check((await e2e()).ocrCalls.length === 0, "nothing is recognized without a click");
  await shot(page, "ocr-bar.png");

  // At the smallest window (560 × 360) the bar fits, its buttons in view, the page still shown
  await page.setViewportSize({ width: 560, height: 360 });
  await page.waitForTimeout(400);
  const fit = await page.evaluate(() => {
    const bar = document.getElementById("ocr-bar").getBoundingClientRect();
    const btn = document.getElementById("ocr-bar-run").getBoundingClientRect();
    const view = document.querySelector(".panes > .viewer-scroll:not([hidden])").getBoundingClientRect();
    return { h: bar.height, right: bar.right, btnRight: btn.right, btnBottom: btn.bottom, barBottom: bar.bottom, view: view.height, w: innerWidth };
  });
  check(fit.right <= fit.w && fit.btnRight <= fit.right && fit.btnBottom <= fit.barBottom && fit.h <= 110 && fit.view >= 150,
    `at 560 × 360 the bar fits (${Math.round(fit.h)} px high, button in view, ${Math.round(fit.view)} px left for the pages)`);
  await shot(page, "ocr-bar-small.png");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(400);

  // 3. Switching tabs: the bar follows the tab in front
  await page.click(".tab >> nth=0");
  await page.waitForTimeout(300);
  check((await bar()).hidden, "the bar hides on the typed document's tab");
  await page.click(".tab >> nth=1");
  await page.waitForTimeout(300);
  check(!(await bar()).hidden, "and comes back on the scan's tab");

  // 4. Recognize, then Cancel while it runs: nothing changes
  await page.evaluate(() => { window.__e2e.ocrDelay = 700; });
  await page.click("#ocr-bar-run");
  await page.waitForFunction(() => document.getElementById("ocr-bar").dataset.state === "progress", null, { timeout: 8000 }).catch(() => {});
  b = await bar();
  check(b.state === "progress" && /1 of 3|1 sur 3/.test(b.text), `progress shows the page read (${b.text})`);
  check(await page.$eval("#ocr-bar-cancel", (e) => !e.hidden), "a Cancel button is shown while it runs");
  await shot(page, "ocr-progress.png");
  await page.click("#ocr-bar-cancel");
  await page.waitForFunction(() => document.getElementById("ocr-bar").dataset.state === "offer", null, { timeout: 8000 }).catch(() => {});
  let s = await e2e();
  check((await bar()).state === "offer" && s.added.length === 0, `Cancel stops it and keeps nothing (${s.ocrCalls.length} page(s) read, ${s.added.length} written)`);
  check(/cancel|annul/i.test(await toast()), `a toast says it was cancelled (${await toast()})`);
  check(!(await page.$eval(".tab.active", (e) => e.classList.contains("dirty"))), "the document is not marked modified");

  // 5. Recognize to the end: the words land on the page, the text is selectable
  await page.evaluate(() => { window.__e2e.ocrDelay = 0; window.__e2e.ocrCalls = []; });
  await page.click("#ocr-bar-run");
  await page.waitForFunction(() => window.__e2e.added.length > 0, null, { timeout: 15000 }).catch(() => {});
  // The whole page's text: the layer can be read while it is still being filled
  await page.waitForFunction(() => {
    const text = document.querySelector(".panes > .viewer-scroll:not([hidden]) .page-text-layer")?.textContent ?? "";
    return text.includes("Invoice") && text.includes("699,60");
  }, null, { timeout: 15000 }).catch(() => {});
  s = await e2e();
  const call = s.ocrCalls[0];
  check(s.ocrCalls.length === 3 && call && call.bytes === call.width * call.height, `each scanned page is handed over in gray (${s.ocrCalls.length} pages, ${call?.width}×${call?.height}, ${call?.bytes} bytes)`);
  check(call && Math.abs(call.width - Math.round(595 * 300 / 72)) <= 1, `at 300 dpi (${call?.width} px wide)`);
  const added = s.added[0];
  check(added && added.inputPath === `${DIR}scan.pdf` && /pdf-rider-ocr-.*scan\.pdf$/.test(added.outputPath),
    `the words go into a working copy, not the file (${added?.inputPath} → ${added?.outputPath})`);
  const w0 = added?.pages[0].words[0];
  // "Invoice": x 150 px of 1240 → 72 pt; bottom 260 px of 1754 → 842 - 124.8
  check(w0 && w0.text === "Invoice " && Math.abs(w0.x0 - 72) < 1 && Math.abs(w0.y0 - (842 - 260 * 842 / 1754)) < 1,
    `words are placed in PDF points (${w0?.text}@${w0?.x0?.toFixed(1)},${w0?.y0?.toFixed(1)})`);
  check(added?.pages.flatMap((p) => p.words.map((w) => w.text)).join("").includes("Garçon café"), "accents are kept");
  const text = await shownText();
  check(/Invoice/.test(text) && /2026-0417/.test(text) && /699,60/.test(text), `the reopened document has selectable text (${text.slice(0, 60)}…)`);
  check(await page.$eval(".tab.active", (e) => e.classList.contains("dirty")), "the tab is marked modified (save to keep the text)");
  check((await bar()).hidden, "the bar is gone: every page has text now");
  check(/3 pages/.test(await toast()), `a toast counts the pages (${await toast()})`);
  check(await page.$eval(".tab.active .tab-name", (e) => e.textContent) === "scan.pdf", "the tab still shows the file's name");
  await shot(page, "ocr-done.png");

  // 6. Running it again: every page has text
  await page.click('.menubar-item[data-menu-id="file"]');
  const ocrEntry = page.locator("#menu-btn-file + .menu-dropdown .menu-entry", { hasText: /Recognize text|Reconnaître le texte/ });
  if (await ocrEntry.count()) {
    await ocrEntry.first().click();
    await page.waitForTimeout(1500);
    check(/already has text|ont déjà du texte/.test(await toast()), `File › Recognize text on a document with text says so (${await toast()})`);
  } else {
    await page.keyboard.press("Escape");
    check(false, "File menu has a Recognize text entry");
  }

  // 7. Ctrl+S writes the file from the working copy
  await page.locator(".panes > .viewer-scroll:not([hidden])").first().focus();
  await page.keyboard.press("Control+s");
  await page.waitForTimeout(800);
  s = await e2e();
  const save = s.saved.at(-1);
  check(save && /pdf-rider-ocr-/.test(save.inputPath) && save.outputPath === `${DIR}scan.pdf`,
    `Ctrl+S saves the recognized text into the file (${save?.inputPath} → ${save?.outputPath})`);

  // 8. Export text
  await page.click('.rail [data-tool="scan"]');
  await page.waitForSelector("#scan-modal:not(.hidden)", { timeout: 3000 }).catch(() => {});
  check(await page.$eval("#scan-modal", (e) => !e.classList.contains("hidden")), "the Scan tool opens its sheet");
  check(/Automatic|Automatique/.test(await page.$eval("#scan-lang-text", (e) => e.textContent)), `the sheet names the language (${await page.$eval("#scan-lang-text", (e) => e.textContent)})`);
  await shot(page, "ocr-sheet.png");
  await page.click("#scan-export-btn");
  await page.waitForFunction(() => window.__e2e.textSaved.length > 0, null, { timeout: 5000 }).catch(() => {});
  s = await e2e();
  const txt = s.textSaved[0];
  check(txt && txt.path === "C:\\E2E\\Scans\\scan.txt" && txt.text.includes("Invoice 2026-0417") && txt.text.includes("\f"),
    `Export text writes the pages' text (${JSON.stringify(txt?.text.slice(0, 40))})`);

  // 9. Settings › OCR lists Windows' languages; the choice reaches the engine
  await page.click('.rail [data-tool="settings"]');
  await page.waitForSelector("#settings-ocr-lang option[value='fr-FR']", { timeout: 3000 }).catch(() => {});
  const opts = await page.$$eval("#settings-ocr-lang option", (os) => os.map((o) => o.value));
  check(opts.join(",") === ",en-US,fr-FR", `Settings › OCR lists the installed languages (${opts.join(",")})`);
  await page.selectOption("#settings-ocr-lang", "fr-FR");
  await page.click("#settings-ocr-add");
  check((await e2e()).langSettings === 1, "Add a language opens Windows' language settings");
  await page.locator("#settings-ocr-lang").scrollIntoViewIfNeeded();
  await shot(page, "ocr-settings.png");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);

  // 10. No language installed: the error says how to add one
  await page.click(".tab >> nth=0"); // the typed letter has no scan: use a fresh scan tab
  FILES.set(`${DIR}scan2.pdf`, scannedPdf(1));
  await open(`${DIR}scan2.pdf`);
  await page.waitForFunction(() => !document.getElementById("ocr-bar").hidden, null, { timeout: 8000 }).catch(() => {});
  await page.evaluate(() => { window.__e2e.ocrError = "OCR_NO_LANGUAGE"; window.__e2e.ocrCalls = []; });
  await page.click("#ocr-bar-run");
  await page.waitForFunction(() => /language|langue/i.test(document.querySelector("#toast")?.textContent ?? ""), null, { timeout: 20000 }).catch(() => {});
  s = await e2e();
  check(s.ocrCalls[0]?.language === "fr-FR", `the language chosen in Settings reaches the engine (${s.ocrCalls[0]?.language})`);
  check(/language/i.test(await toast()) || /langue/i.test(await toast()), `no language: the toast explains it (${await toast()})`);
  await shot(page, "ocr-no-language.png");
  const before = (await e2e()).langSettings;
  await page.click("#toast .toast-act").catch(() => {});
  check((await e2e()).langSettings === before + 1, "its button opens Windows' language settings");
  check((await bar()).state === "offer", "the bar offers recognition again");
} catch (err) {
  console.error(err);
  failed = true;
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
