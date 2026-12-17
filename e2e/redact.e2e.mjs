#!/usr/bin/env node
// End-to-end check of Redact on the real app page (index.html + src/main.ts)
// in Chromium: the sheet (File menu and rail), finding text to mark, a box
// dragged over a drawing, text selected on the page, removing a mark,
// marking a page from the keyboard, then "Apply redactions…": the copy is a
// new file (never the open one), a page that must become a picture is
// announced first and drawn with its marks blacked out.
//
// Tauri's IPC is replaced by a fake that records what the app asks the Rust
// side. `npm run e2e:redact` (e2e/redact.sh) then hands those requests to the
// real Rust redaction (cargo test redact_e2e_fixtures) and opens what it
// wrote: the marked text is gone (pdf.js finds none of it, nor do the file's
// bytes), the rest of the page is still text.
//
//   node e2e/redact.e2e.mjs [--out DIR] [--stage mark|check]
//
// Env: CHROMIUM (browser binary; default: playwright-core's), SHOTS (folder
// for screenshots), LANG_UI (en, the default, or fr).
// Exit code 1 when a check fails.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { inflateSync } from "node:zlib";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const stage = arg("stage", "mark");
const out = arg("out", null);
if (out) mkdirSync(out, { recursive: true });

// ── A synthetic letter ────────────────────────────────────────────────────────

/** Assembles objects (strings or { dict, data } streams) into a PDF; `info`: the Info dictionary's object number. */
function assemble(objects, info) {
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
  tail += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${info ? ` /Info ${info} 0 R` : ""} >>\nstartxref\n${xref}\n%%EOF\n`;
  push(Buffer.from(tail, "latin1"));
  return Buffer.concat(parts);
}

/** Two pages: the name on both, a kept line, a red block (a drawing) on page 1; the name in the title. */
function letterPdf() {
  const p1 = "BT /F1 14 Tf 72 700 Td (Name: Jean Dupont) Tj 0 -30 Td (Kept line) Tj ET\n0.8 0 0 rg 300 500 100 50 re f\n";
  const p2 = "BT /F1 14 Tf 72 700 Td (Dear Mr Dupont,) Tj 0 -30 Td (Thank you.) Tj ET\n";
  return assemble([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    { dict: "<< >>", data: Buffer.from(p1, "latin1") },
    { dict: "<< >>", data: Buffer.from(p2, "latin1") },
    "<< /Title (Letter to Jean Dupont) /Author (PDF Rider e2e) >>",
  ], 8);
}

const DIR = "C:\\E2E\\Letters\\";
const LETTER = `${DIR}letter.pdf`;
const FILES = new Map([[LETTER, letterPdf()]]);
if (stage === "check") {
  for (const name of ["letter-redacted.pdf", "letter-raster.pdf"]) FILES.set(`${DIR}${name}`, readFileSync(join(out, name)));
}

// ── The fake Rust side ────────────────────────────────────────────────────────

function fakeTauri() {
  try { localStorage.setItem("pdf-rider-settings", JSON.stringify({ language: window.__E2E_LANG || "en", theme: "light", ocrLanguage: "" })); } catch {}
  const cbs = new Map();
  const listeners = new Map();
  let next = 1;
  const e2e = window.__e2e = {
    inbox: [], dialogs: [], asks: [], plans: [], applied: [],
    saveTarget: null, needsImage: [], askAnswer: true,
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
        case "read_annotations": return [];
        case "plugin:path|resolve_directory": return "C:\\Temp\\";
        case "plugin:path|basename": return String(args.path).split("\\").pop();
        case "save_pdf_dialog":
          e2e.dialogs.push(args);
          return e2e.saveTarget ?? args.currentPath;
        case "redaction_plan":
          e2e.plans.push(args);
          return e2e.needsImage;
        case "apply_redactions":
          e2e.applied.push(args);
          return { pages: 2, glyphs: 12, images: 0, paths: 1, annotations: 0, rasterized: args.rasterPages.length };
        case "plugin:dialog|message":
          e2e.asks.push(args);
          return e2e.askAnswer ? "Yes" : "No";
        case "plugin:window|is_maximized": return false;
        default: return null;
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

// ── Run ───────────────────────────────────────────────────────────────────────

const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5211, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
let failed = false;
const check = (ok, what) => { if (!ok) failed = true; console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };
const shot = (page, name) => process.env.SHOTS ? page.screenshot({ path: join(process.env.SHOTS, name) }) : null;
const FR = (process.env.LANG_UI || "en") === "fr";
const SUFFIX = FR ? "caviardé" : "redacted";

/** The file's text: its bytes with every Flate stream inflated. */
function fileText(buf) {
  let s = buf.toString("latin1");
  const re = /stream\r?\n/g;
  let m;
  while ((m = re.exec(buf.toString("latin1")))) {
    const start = m.index + m[0].length;
    const end = buf.indexOf("endstream", start, "latin1");
    if (end < 0) break;
    try { s += inflateSync(buf.subarray(start, end)).toString("latin1"); } catch { /* not Flate */ }
  }
  return s;
}

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, locale: "en-US" });
  page.on("pageerror", (e) => { console.error("page error:", e.message); failed = true; });
  if (process.env.DEBUG) page.on("console", (m) => console.log("console:", m.type(), m.text()));
  await page.route("**/__pdf/**", (r) => {
    const p = decodeURIComponent(new URL(r.request().url()).pathname.slice("/__pdf/".length));
    const body = FILES.get(p);
    return body ? r.fulfill({ body, contentType: "application/pdf" }) : r.fulfill({ status: 404 });
  });
  await page.addInitScript((lang) => { window.__E2E_LANG = lang; }, process.env.LANG_UI || "en");
  await page.addInitScript(fakeTauri);
  await page.goto(`${base}index.html`);
  await page.waitForSelector("#tabstrip .tab-add");

  const open = async (path) => {
    await page.evaluate((p) => { window.__e2e.inbox.push({ kind: "open", path: p }); window.__e2e.emit("inbox"); }, path);
    await page.waitForFunction(() => [...document.querySelectorAll(".panes > .viewer-scroll:not([hidden]) .page-canvas")].some((c) => c.width > 0), null, { timeout: 60000 });
  };
  const pageText = (n) => page.evaluate(async (n) => {
    const w = document.querySelector(`.panes > .viewer-scroll:not([hidden]) .page-wrapper[data-page="${n}"]`);
    w?.scrollIntoView();
    for (let i = 0; i < 100 && !w?.querySelector(".page-text-layer span"); i++) await new Promise((r) => setTimeout(r, 100));
    return w?.querySelector(".page-text-layer")?.textContent ?? "";
  }, n);

  if (stage === "check") {
    // What the Rust side wrote from the app's requests (e2e/redact.sh)
    for (const name of ["letter-redacted.pdf", "letter-raster.pdf"]) {
      const bytes = readFileSync(join(out, name));
      const all = fileText(bytes);
      check(!/Dupont/i.test(all) && !all.includes(Buffer.from("Dupont").toString("hex").toUpperCase()), `${name}: "Dupont" is nowhere in the file, metadata included`);
      await open(`${DIR}${name}`);
      const t1 = await pageText(1), t2 = await pageText(2);
      check(!/Dupont/.test(t1 + t2), `${name}: pdf.js finds no "Dupont" (${JSON.stringify(t1)} / ${JSON.stringify(t2)})`);
      check(/Thank you\./.test(t2), `${name}: the rest of page 2 is still text`);
      if (name === "letter-redacted.pdf") check(/Name:/.test(t1) && /Kept line/.test(t1), `${name}: the rest of page 1 is still text`);
      else check(t1.trim() === "", `${name}: page 1, saved as a picture, has no text left`);
      await shot(page, `redact-${name}.png`);
      await page.keyboard.press("Control+w").catch(() => {});
    }
  } else {
    const e2e = () => page.evaluate(() => ({ ...window.__e2e, emit: undefined }));
    const toast = () => page.$eval("#toast", (e) => e.textContent ?? "").catch(() => "");
    const sheetOpen = () => page.$eval("#redact-modal", (e) => !e.classList.contains("hidden"));
    const marks = () => page.$$eval("#redact-list li .redact-mark-label", (ls) => ls.map((l) => l.textContent));
    const fileMenu = async (re) => {
      await page.click('.menubar-item[data-menu-id="file"]');
      const entry = page.locator("#menu-btn-file + .menu-dropdown .menu-entry", { hasText: re });
      if (await entry.count()) { await entry.first().click(); return true; }
      await page.keyboard.press("Escape");
      return false;
    };
    /** Client point of PDF point (x, y) on page n (unrotated, 612 × 792). */
    const at = (n, x, y) => page.evaluate(([n, x, y]) => {
      const w = document.querySelector(`.panes > .viewer-scroll:not([hidden]) .page-wrapper[data-page="${n}"]`);
      const r = w.getBoundingClientRect();
      return [r.left + (x / 612) * r.width, r.top + (1 - y / 792) * r.height];
    }, [n, x, y]);

    await open(LETTER);

    // 1. The sheet, from the File menu and the rail
    check(await fileMenu(/Redact…|Caviarder…/), "the File menu has a Redact entry");
    await page.waitForSelector("#redact-modal:not(.hidden)", { timeout: 3000 }).catch(() => {});
    check(await sheetOpen(), "it opens the Redact sheet");
    check(await page.$eval('.rail [data-tool="redact"]', (b) => b.getAttribute("aria-current") === "true"), "the rail shows Redact as the active tool");
    check(await page.evaluate(() => document.activeElement?.id === "redact-find"), "focus goes to the find field");
    check((await page.$$(".panes > .viewer-scroll:not([hidden]) .redact-layer")).length >= 2, "each page gets a marks layer");
    await page.keyboard.press("Escape");
    check(!(await sheetOpen()) && (await page.$$(".redact-layer")).length === 0, "Esc closes it and the marks layer goes");
    await page.click('.rail [data-tool="redact"]');
    await page.waitForSelector("#redact-modal:not(.hidden)", { timeout: 3000 }).catch(() => {});
    check(await sheetOpen(), "the rail opens it too");
    check(await page.$eval("#redact-apply-btn", (b) => b.disabled), "nothing to apply before a mark");

    // 2. Find text to mark: every occurrence, on every page
    await page.fill("#redact-find", "dupont");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelectorAll("#redact-list li .redact-mark-label").length >= 2, null, { timeout: 8000 }).catch(() => {});
    let m = await marks();
    check(m.length === 2 && /Page 1 · Dupont/.test(m[0]) && /Page 2 · Dupont/.test(m[1]), `"Mark all" marks the name on both pages (${m.join(" | ")})`);
    check(/2 matches marked|2 occurrences marquées/.test(await page.$eval("#redact-status", (e) => e.textContent)), "and says how many, in a live region");
    check((await page.$$(".page-wrapper[data-page='1'] .redact-box")).length === 1, "the mark shows on the page");

    // 3. A box dragged over the drawing
    const [x0, y0] = await at(1, 290, 560), [x1, y1] = await at(1, 410, 490);
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
    await page.mouse.move(x1, y1, { steps: 4 });
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelectorAll("#redact-list li").length >= 3, null, { timeout: 4000 }).catch(() => {});
    m = await marks();
    check(m.length === 3 && m.includes(FR ? "Page 1 · Zone" : "Page 1 · Area"), `a dragged box becomes an area mark (${m.join(" | ")})`);
    await shot(page, "redact-marks.png");

    // 4. Text selected on the page, in Text mode; then removed from the list
    await page.click('label:has(input[name="redact-mode"][value="text"])');
    check(await page.$$eval(".redact-layer", (ls) => ls.every((l) => !l.classList.contains("drawing"))), "in Text mode the pointer goes to the text");
    await pageText(2);
    const thanks = page.locator('.page-wrapper[data-page="2"] .page-text-layer span', { hasText: "Thank" }).first();
    await thanks.dblclick();
    await page.waitForFunction(() => document.querySelectorAll("#redact-list li").length >= 4, null, { timeout: 4000 }).catch(() => {});
    m = await marks();
    check(m.length === 4 && /Page 2 · Thank/.test(m.at(-1)), `a selected word becomes a mark with its text (${m.at(-1)})`);
    const remove = page.locator("#redact-list li", { hasText: "Thank" }).locator("button");
    check(/Remove Page 2 · Thank|Retirer Page 2 · Thank/.test(await remove.getAttribute("aria-label")), "each mark has a named Remove button");
    await remove.click();
    check((await marks()).length === 3, "Remove takes the mark away");

    // 5. Keyboard only: "Mark the whole page" then Remove
    await page.focus("#redact-page-btn");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelectorAll("#redact-list li").length >= 4, null, { timeout: 4000 }).catch(() => {});
    m = await marks();
    check(m.length === 4, `"Mark the whole page" works from the keyboard (${m.at(-1)})`);
    await page.locator("#redact-list li").last().locator("button").focus();
    await page.keyboard.press("Enter");
    check((await marks()).length === 3, "and so does Remove");

    // 6. Apply: a new file, the marks in PDF points, the words they covered
    await page.click("#redact-apply-btn");
    await page.waitForFunction(() => window.__e2e.applied.length > 0, null, { timeout: 8000 }).catch(() => {});
    let s = await e2e();
    const dlg = s.dialogs.at(-1);
    check(dlg?.currentPath === `${DIR}letter - ${SUFFIX}.pdf`, `Save As suggests a new file (${dlg?.currentPath})`);
    const a = s.applied[0];
    check(a && a.inputPath === LETTER && a.outputPath === `${DIR}letter - ${SUFFIX}.pdf`, "the copy is written from the open file");
    const area = a?.marks.find((k) => k.width > 100);
    check(a?.marks.length === 3 && a.marks.map((k) => k.page).join() === "1,1,2", `the marks go to the Rust side page by page (${a?.marks.map((k) => k.page)})`);
    check(area && Math.abs(area.x - 290) < 3 && Math.abs(area.y - 490) < 3 && Math.abs(area.width - 120) < 4 && Math.abs(area.height - 70) < 4,
      `the area is in PDF points (${area && [area.x, area.y, area.width, area.height].map((v) => v.toFixed(1))})`);
    const name = a?.marks.find((k) => k.page === 1 && k.width < 100);
    // "Name: Jean " is 80.1 pt wide in Helvetica 14, "Dupont" 45.1 pt.
    check(name && name.x > 145 && name.x <= 152.1 && name.x + name.width >= 197.2 && name.x + name.width < 205 && name.y < 700 && name.y + name.height > 709,
      `the found name is covered on its line (${name && [name.x, name.y, name.width, name.height].map((v) => v.toFixed(1))})`);
    check(JSON.stringify(a?.terms) === '["Dupont"]', `the words covered go along, for the metadata (${JSON.stringify(a?.terms)})`);
    check(a?.rasterPages.length === 0 && s.asks.length === 0, "no page is turned into a picture when none needs it, and nothing is asked");
    await page.waitForFunction(() => /Redacted copy saved|Copie caviardée/.test(document.querySelector("#toast")?.textContent ?? ""), null, { timeout: 4000 }).catch(() => {});
    check(/Redacted copy saved|Copie caviardée/.test(await toast()), `a toast names the copy (${await toast()})`);
    check(!(await page.$$eval(".tab", (ts) => ts.some((t) => t.classList.contains("dirty")))), "the open document is not changed");
    if (out) {
      writeFileSync(join(out, "letter.pdf"), FILES.get(LETTER));
      writeFileSync(join(out, "apply.json"), JSON.stringify({ ...a, inputPath: "letter.pdf", outputPath: "letter-redacted.pdf" }, null, 2));
    }

    // 7. A page that must become a picture: asked first; No writes nothing
    await page.evaluate(() => { window.__e2e.needsImage = [{ page: 1, reason: "font" }]; window.__e2e.askAnswer = false; window.__e2e.applied = []; });
    await page.click("#redact-apply-btn");
    await page.waitForFunction(() => window.__e2e.asks.length > 0, null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(300);
    s = await e2e();
    const asked = s.asks[0]?.message ?? "";
    check(/pages 1|Pages 1/.test(asked) && /pictures|en image/.test(asked), `the user is told which pages become pictures before (${asked})`);
    check(s.applied.length === 0, "and No writes nothing");
    await page.evaluate(() => { window.__e2e.askAnswer = true; });
    await page.click("#redact-apply-btn");
    await page.waitForFunction(() => window.__e2e.applied.length > 0, null, { timeout: 15000 }).catch(() => {});
    s = await e2e();
    const r = s.applied[0]?.rasterPages[0];
    check(r && r.page === 1 && r.width === 1275 && r.height === 1650 && r.bbox.join() === "0,0,612,792" && r.jpeg.startsWith("/9j/"),
      `Yes sends page 1 as a 150 dpi JPEG over the page (${r && `${r.width}×${r.height} [${r.bbox}]`})`);
    if (out && r) {
      writeFileSync(join(out, "apply-raster.json"), JSON.stringify({ ...s.applied[0], inputPath: "letter.pdf", outputPath: "letter-raster.pdf" }, null, 2));
      // The picture itself, to look at: the marks must be black in it
      writeFileSync(join(out, "raster-page-1.jpg"), Buffer.from(r.jpeg, "base64"));
    }
    if (r) {
      const dark = await page.evaluate(async ([b64]) => {
        const img = new Image();
        img.src = `data:image/jpeg;base64,${b64}`;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.width; c.height = img.height;
        const ctx = c.getContext("2d");
        ctx.drawImage(img, 0, 0);
        const k = img.width / 612;
        // The middle of the red block's area, and the middle of "Kept line"
        const px = (x, y) => [...ctx.getImageData(Math.round(x * k), Math.round((792 - y) * k), 1, 1).data].slice(0, 3);
        return { area: px(350, 525), paper: px(500, 300) };
      }, [r.jpeg]);
      check(dark.area.every((v) => v < 40) && dark.paper.every((v) => v > 215), `in the picture the marks are black, the paper white (${dark.area} / ${dark.paper})`);
    }

    // 8. The open file is never written over
    await page.evaluate((p) => { window.__e2e.needsImage = []; window.__e2e.saveTarget = p; window.__e2e.applied = []; }, LETTER);
    await page.click("#redact-apply-btn");
    await page.waitForTimeout(800);
    s = await e2e();
    check(s.applied.length === 0 && /new file|nouveau nom/.test(await toast()), `choosing the open file is refused (${await toast()})`);

    // 9. Clear all
    await page.click("#redact-clear-btn");
    check((await marks()).length === 0 && (await page.$$(".redact-box")).length === 0, "Clear all removes every mark");

    // 10. The smallest window (560 × 360): Apply stays reachable
    await page.setViewportSize({ width: 560, height: 360 });
    await page.waitForTimeout(300);
    const fit = await page.evaluate(() => {
      const b = document.getElementById("redact-apply-btn").getBoundingClientRect();
      return { right: b.right, bottom: b.bottom, w: innerWidth, h: innerHeight };
    });
    check(fit.right <= fit.w && fit.bottom <= fit.h, `at 560 × 360 Apply stays in view (${Math.round(fit.right)}×${Math.round(fit.bottom)})`);
    await shot(page, "redact-small.png");
  }
} catch (err) {
  console.error(err);
  failed = true;
} finally {
  await browser.close();
  await server.close();
}
if (stage === "mark" && out && !existsSync(join(out, "apply.json"))) failed = true;
process.exit(failed ? 1 : 0);
