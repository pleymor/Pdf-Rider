#!/usr/bin/env node
// End-to-end check of Edit text (#66) on the real app page (index.html +
// src/main.ts) in Chromium: the tool among the annotation tools, the lines of
// the page offered as buttons (mouse and keyboard), a line edited in place,
// the preview covering the old text, the notices (similar font, characters
// that cannot be written, a signed document, a page with nothing to edit),
// undo and redo, and Save, which first offers "<name> - edited.pdf" and then
// shows the saved file.
//
// Tauri's IPC is replaced by a fake of the Rust side: list_page_text answers
// the runs of the synthetic pages (as src-tauri/src/pdf/text_edit.rs lists
// them), save_annotated_pdf records what it is sent and "writes" the edited
// copy. The rewriting of the content itself is checked by cargo test
// (pdf::text_edit and commands::pdf::text_edit_tests). The PDFs are synthetic.
//
//   node e2e/text-edit.e2e.mjs        (or: npm run e2e:text-edit)
//
// Env: CHROMIUM (browser binary; default: playwright-core's), SHOTS (folder
// for screenshots), LANG_UI (en, the default, or fr).
// Exit code 1 when a check fails.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// ── Synthetic PDFs ────────────────────────────────────────────────────────────

function assemble(objects) {
  let out = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((o, i) => {
    offsets.push(out.length);
    out += typeof o === "string"
      ? `${i + 1} 0 obj\n${o}\nendobj\n`
      : `${i + 1} 0 obj\n<< /Length ${o.length} >>\nstream\n${o}\nendstream\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

/** One page per entry: its lines of Helvetica 18 pt text, [text, x, y]. */
function textPdf(pages) {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"];
  const kids = [];
  for (const lines of pages) {
    const content = lines.map(([t, x, y]) => `BT /F1 18 Tf ${x} ${y} Td (${t}) Tj ET`).join("\n");
    objs.push(content);
    const c = objs.length;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${c} 0 R >>`);
    kids.push(objs.length);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  return assemble(objs);
}

// Helvetica widths (thousandths of an em) of the characters used here.
const W = { " ": 278, "-": 333, ".": 278, ":": 278, I: 278, T: 611, E: 667, U: 722, R: 722, n: 556, v: 500, o: 556, i: 222, c: 500, e: 556, t: 278, a: 556, l: 222 };
for (const d of "0123456789") W[d] = 556;
const width = (s) => [...s].reduce((n, c) => n + (W[c] ?? 556), 0) * 18 / 1000;

const DIR = "C:\\E2E\\Docs\\";
const INVOICE = [["Invoice 2025-03-14", 72, 760], ["Total: 120.00 EUR", 72, 720]];
const EDITED = [["Invoice 2026-01-31", 72, 760], ["Total: 120.00 EUR", 72, 720]];
const FILES = new Map([
  [`${DIR}invoice.pdf`, textPdf([INVOICE, []])],
  [`${DIR}signed.pdf`, textPdf([INVOICE])],
  [`${DIR}letter.pdf`, textPdf([INVOICE, []])],
  [`${DIR}invoice - edited.pdf`, textPdf([EDITED, []])],
]);
/** What list_page_text answers, by file and page. */
const pageText = (lines, signed = false) => ({
  signed,
  fonts: [{ name: "Helvetica", chars: [...new Set(lines.map((l) => l[0]).join("").replace(/ /g, ""))].join("") + "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,:-", fallback: "Helvetica" }],
  runs: lines.map(([text, x, y], i) => ({ id: 4 + 5 * i, font: 0, text, x, y, width: width(text), size: 18, color: { r: 0, g: 0, b: 0 }, invisible: false })),
});
const TEXT = {
  [`${DIR}invoice.pdf`]: { 1: pageText(INVOICE), 2: { signed: false, fonts: [], runs: [] } },
  [`${DIR}signed.pdf`]: { 1: pageText(INVOICE, true) },
  [`${DIR}letter.pdf`]: { 1: pageText(INVOICE), 2: { signed: false, fonts: [], runs: [] } },
  [`${DIR}invoice - edited.pdf`]: { 1: pageText(EDITED), 2: { signed: false, fonts: [], runs: [] } },
};

// ── The fake Rust side ────────────────────────────────────────────────────────

function fakeTauri() {
  try { localStorage.setItem("pdf-rider-settings", JSON.stringify({ language: window.__E2E_LANG || "en", theme: "light" })); } catch {}
  const cbs = new Map();
  const listeners = new Map();
  let next = 1;
  const e2e = window.__e2e = {
    inbox: [], saved: [], dialogs: [], listed: [],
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
        case "pdf_lock_info": return { encrypted: false, needsPassword: false, restricted: false };
        case "plugin:path|resolve_directory": return "C:\\Temp\\";
        case "plugin:path|basename": return String(args.path).split("\\").pop();
        case "list_page_text": {
          e2e.listed.push(args);
          const t = window.__TEXT[args.filePath]?.[args.page];
          if (!t) throw "no such page";
          return t;
        }
        case "save_pdf_dialog": e2e.dialogs.push(args); return args.currentPath;
        case "save_annotated_pdf": e2e.saved.push(args); return null;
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

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, locale: "en-US" });
  page.on("pageerror", (e) => { console.error("page error:", e.message); failed = true; });
  if (process.env.DEBUG) page.on("console", (m) => console.log("console:", m.type(), m.text()));
  await page.route("**/__pdf/**", (r) => {
    const p = decodeURIComponent(new URL(r.request().url()).pathname.slice("/__pdf/".length));
    // The working copy Manage pages writes (pages moved, the edit in it)
    if (p.split("\\").pop().includes("pages-")) return r.fulfill({ body: textPdf([[], EDITED]), contentType: "application/pdf" });
    const body = FILES.get(p);
    return body ? r.fulfill({ body, contentType: "application/pdf" }) : r.fulfill({ status: 404 });
  });
  await page.addInitScript(([lang, text]) => { window.__E2E_LANG = lang; window.__TEXT = text; }, [process.env.LANG_UI || "en", TEXT]);
  await page.addInitScript(fakeTauri);
  await page.goto(`${base}index.html`);
  await page.waitForSelector("#tabstrip .tab-add");

  const shown = ".panes > .viewer-scroll:not([hidden])";
  // Vite may reload the page once on a cold start (it optimises the
  // dependencies it meets): a file queued before that is lost, so ask again.
  await page.waitForLoadState("networkidle");
  const open = async (path) => {
    const shownNow = (s) => [...document.querySelectorAll(`${s} .page-canvas`)].some((c) => c.width > 0);
    for (let attempt = 1; ; attempt++) {
      await page.waitForSelector("#tabstrip .tab-add");
      await page.evaluate((p) => { window.__e2e.inbox.push({ kind: "open", path: p }); window.__e2e.emit("inbox"); }, path);
      const ok = await page.waitForFunction(shownNow, shown, { timeout: 15000 }).then(() => true, () => false);
      if (ok) return;
      if (attempt === 2) throw new Error(`${path} was not shown`);
    }
  };
  const toast = () => page.$eval("#toast", (e) => e.textContent ?? "").catch(() => "");
  const runs = () => page.$$eval(`${shown} .page-wrapper[data-page="1"] .text-edit-layer button.text-run`, (bs) => bs.map((b) => b.getAttribute("aria-label")));
  const e2e = () => page.evaluate(() => ({ ...window.__e2e, emit: undefined }));
  const dirty = () => page.$eval(".tab.active", (e) => e.classList.contains("dirty"));

  // 1. The tool: its own Edit section in the rail, not among the annotation tools
  await open(`${DIR}invoice.pdf`);
  await page.click('.rail [data-tool="annotate"]');
  await page.locator('[data-tool="rect"]').first().waitFor({ timeout: 5000 });
  check(!(await page.locator('#context-toolbar [data-tool="editText"]').first().isVisible()), "Annotate does not offer Edit text");
  const section = page.locator('.rail [data-tool="edit"]');
  check(/^(Edit|Modifier)$/.test((await section.textContent()).trim()), `the rail has an Edit section ("${(await section.textContent()).trim()}")`);
  await section.click();
  const tool = page.locator('#context-toolbar [data-tool="editText"]').first();
  await tool.waitFor({ timeout: 5000 });
  check(/Edit text|Modifier le texte/.test(await tool.textContent()), `Edit opens with Edit text ("${(await tool.textContent()).trim()}")`);
  check(await tool.getAttribute("aria-pressed") === "true", "it shows as the tool in use");
  check(await section.getAttribute("aria-current") !== null && !(await page.locator('#context-toolbar [data-tool="rect"]').first().isVisible()),
    "the rail marks Edit, and the annotation tools are hidden");
  await page.waitForSelector(`${shown} .text-edit-layer button.text-run`, { timeout: 5000 }).catch(() => {});
  let labels = await runs();
  check(labels.length === 2 && labels[0] === "Edit: Invoice 2025-03-14" && labels[1] === "Edit: Total: 120.00 EUR",
    `each line of the page is a button named after its text (${labels.join(" | ")})`);
  check(/Click a line|Cliquez sur une ligne/.test(await toast()), `a toast says how it works (${await toast()})`);
  const group = await page.$eval(`${shown} .page-wrapper[data-page="1"] .text-edit-layer`, (l) => [l.getAttribute("role"), l.getAttribute("aria-label")]);
  check(group[0] === "group" && group[1] === "Text you can edit, page 1", `the lines are grouped and named for screen readers (${group.join(", ")})`);
  await shot(page, "text-edit-mode.png");

  // 2. Keyboard: Tab-reachable button, Enter opens a field in place, Enter keeps
  const first = page.locator(`${shown} .page-wrapper[data-page="1"] button.text-run`).first();
  await first.focus();
  await page.keyboard.press("Enter");
  const field = page.locator(`${shown} input.text-run-input`);
  await field.waitFor({ timeout: 3000 });
  check(await field.evaluate((f) => document.activeElement === f && f.value === "Invoice 2025-03-14"), "Enter turns the line into a field holding its text, focused");
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Invoice 2026-01-31");
  await shot(page, "text-edit-field.png");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  labels = await runs();
  check(labels[0] === "Edit: Invoice 2026-01-31", `Enter keeps the new text (${labels[0]})`);
  check(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")) === "Edit: Invoice 2026-01-31", "the focus is back on the line");
  check(await dirty(), "the document is marked modified");

  // The preview: the old line covered, the new text drawn over it (on the overlay).
  const ink = await page.$eval(`${shown} .page-wrapper[data-page="1"] .page-annotation-canvas`, (c) => {
    const k = c.width / parseFloat(c.style.width);
    const btn = c.parentElement.querySelector("button.text-run");
    const r = btn.getBoundingClientRect(), p = c.getBoundingClientRect();
    const d = c.getContext("2d").getImageData((r.left - p.left) * k, (r.top - p.top) * k, r.width * k, r.height * k).data;
    let cover = 0, text = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] > 200 && d[i] > 230) cover++;
      if (d[i + 3] > 200 && d[i] < 90) text++;
    }
    return { cover, text };
  });
  check(ink.cover > 500 && ink.text > 100, `the old line is covered and the new text drawn (${ink.cover} light, ${ink.text} dark pixels)`);

  // 3. Mouse, with a character the font lacks: a similar font, and the user is told
  await page.locator(`${shown} .page-wrapper[data-page="1"] button.text-run`).nth(1).click();
  await field.waitFor({ timeout: 3000 });
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Total: 120.00 EUR, VAT included, paid by bank transfer");
  const fit = await field.evaluate((i) => ({ scroll: i.scrollWidth, client: i.clientWidth }));
  check(fit.scroll <= fit.client + 1, `the field grows with a longer text (text ${fit.scroll} px, field ${fit.client} px)`);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  const totalLine = page.locator(`${shown} .page-wrapper[data-page="1"] button.text-run`).nth(1);
  const kept = await totalLine.evaluate((b) => b.getBoundingClientRect().width);
  check(kept >= fit.client - 4 - 1, // the field has 2 px of padding each side
     `the edited line keeps the width of its new text (line ${Math.round(kept)} px, text ${fit.client} px)`);
  await page.keyboard.press("Control+z"); // the history as the steps below expect it
  await page.waitForTimeout(300);
  await totalLine.click();
  await field.waitFor({ timeout: 3000 });
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Total: 99,00 €");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  check(/similar font|police proche/.test(await toast()), `a missing character is said to use a similar font (${await toast()})`);

  // 4. Characters no font here can write: refused, named, the field stays; Escape gives up
  await page.locator(`${shown} .page-wrapper[data-page="1"] button.text-run`).first().click();
  await field.waitFor({ timeout: 3000 });
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Счёт 1");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  check(/Счёт/.test(await toast()) && await field.count() === 1, `characters that cannot be written are named and the field stays open (${await toast()})`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  check(await field.count() === 0 && (await runs())[0] === "Edit: Invoice 2026-01-31", "Escape gives up and keeps the line as it was");

  // 5. Undo and redo
  await page.locator(shown).first().focus();
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(300);
  labels = await runs();
  check(labels[1] === "Edit: Total: 120.00 EUR" && labels[0] === "Edit: Invoice 2026-01-31", `Undo takes back the last edit (${labels.join(" | ")})`);
  await page.keyboard.press("Control+y");
  await page.waitForTimeout(300);
  labels = await runs();
  check(labels[1] === "Edit: Total: 99,00 €", `Redo puts it back (${labels[1]})`);
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(300);

  // 6. A page with nothing to edit
  await page.evaluate(() => document.querySelector('.page-wrapper[data-page="2"]')?.scrollIntoView());
  await page.waitForTimeout(600);
  check(await page.$$eval(`${shown} .page-wrapper[data-page="2"] button.text-run`, (b) => b.length) === 0, "a page without editable text offers no line");

  // 7. Save: first to "<name> - edited.pdf"; the edits go apart from the annotations
  await page.locator(shown).first().focus();
  await page.keyboard.press("Control+s");
  await page.waitForFunction(() => window.__e2e.saved.length > 0, null, { timeout: 5000 }).catch(() => {});
  let s = await e2e();
  check(s.dialogs[0]?.currentPath === `${DIR}invoice - edited.pdf`, `Save offers a copy, keeping the original (${s.dialogs[0]?.currentPath})`);
  const save = s.saved[0];
  check(save && save.outputPath === `${DIR}invoice - edited.pdf` && save.annotations.length === 0
    && save.textEdits.length === 1 && save.textEdits[0].content === "Invoice 2026-01-31" && save.textEdits[0].original === "Invoice 2025-03-14" && save.textEdits[0].run === 4,
    `the text edit is sent to be written into the page (${JSON.stringify(save?.textEdits)})`);
  await page.waitForFunction(() => document.querySelector(".tab.active .tab-name")?.textContent === "invoice - edited.pdf", null, { timeout: 8000 }).catch(() => {});
  check(await page.$eval(".tab.active .tab-name", (e) => e.textContent) === "invoice - edited.pdf", "the tab now shows the saved copy");
  check(!(await dirty()), "and is no longer modified");
  // (Before the reload the pending edit's button already reads the new text: wait for the saved file's own.)
  await page.waitForFunction((sel) => {
    const b = document.querySelector(`${sel} .text-edit-layer button.text-run`);
    return b?.getAttribute("aria-label") === "Edit: Invoice 2026-01-31" && !document.querySelector(`${sel} button.text-run.edited`);
  }, shown, { timeout: 8000 }).catch(() => {});
  labels = await runs();
  check(labels[0] === "Edit: Invoice 2026-01-31" && !(await page.$(`${shown} button.text-run.edited`)), `its text is the saved file's own (${labels[0]})`);

  // A second save of the copy goes over the copy
  await page.locator(`${shown} .page-wrapper[data-page="1"] button.text-run`).nth(1).click();
  await field.waitFor({ timeout: 3000 });
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Total: 130.00 EUR");
  await page.keyboard.press("Enter");
  await page.locator(shown).first().focus();
  await page.keyboard.press("Control+s");
  await page.waitForFunction(() => window.__e2e.saved.length > 1, null, { timeout: 5000 }).catch(() => {});
  s = await e2e();
  check(s.dialogs.length === 1 && s.saved[1]?.outputPath === `${DIR}invoice - edited.pdf`, `saving the copy again writes over the copy, no dialog (${s.saved[1]?.outputPath})`);
  await shot(page, "text-edit-saved.png");

  // 8. Edited text carried into a working copy (Manage pages › Apply) still
  //    saves to a copy first: the original is not written over.
  await open(`${DIR}letter.pdf`);
  await page.waitForSelector(`${shown} .page-wrapper[data-page="1"] button.text-run`, { timeout: 5000 });
  await page.locator(`${shown} .page-wrapper[data-page="1"] button.text-run`).first().click();
  await field.waitFor({ timeout: 3000 });
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Invoice 2026-01-31");
  await page.keyboard.press("Enter");
  await page.click('.rail-tool[data-tool="pages"]');
  await page.waitForFunction(() => document.querySelectorAll(".page-thumbnail-card").length === 2, null, { timeout: 15000 });
  await page.locator(".page-thumbnail-card", { has: page.locator(".page-number", { hasText: /^2$/ }) }).locator(".page-thumbnail-canvas-wrapper").click();
  await page.keyboard.press("Control+ArrowLeft");
  await page.waitForTimeout(300);
  await page.click(".pm-footer .btn.brand");
  await page.waitForFunction(() => /Pages updated/.test(document.querySelector("#toast")?.textContent ?? ""), null, { timeout: 8000 }).catch(() => {});
  const before = (await e2e()).dialogs.length;
  await page.locator(shown).first().focus();
  await page.keyboard.press("Control+s");
  await page.waitForTimeout(800);
  s = await e2e();
  check(s.dialogs.length === before + 1 && s.dialogs.at(-1).currentPath === `${DIR}letter - edited.pdf` && s.saved.at(-1)?.outputPath === `${DIR}letter - edited.pdf`,
    `after Manage pages, Save still offers a copy (${s.dialogs.at(-1)?.currentPath} → ${s.saved.at(-1)?.outputPath})`);

  // 9. A signed document: the user is told editing breaks the signature
  await open(`${DIR}signed.pdf`);
  await page.waitForTimeout(800);
  check(/digitally signed|signé numériquement/.test(await toast()), `a signed document is flagged (${await toast()})`);
} catch (err) {
  console.error(err);
  failed = true;
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
