#!/usr/bin/env node
// Password-protected PDFs on the real app (Windows, WebView2, the Rust
// backend): files encrypted with a user password (RC4 128-bit, AES-128,
// AES-256) and one with only an owner password, written by
// e2e/encrypted-pdfs.mjs, are opened the way Explorer opens them (a second
// process with the file). Checks:
//   - a protected file asks for its password in the app's own dialog;
//     a wrong one says so and asks again, Cancel opens nothing;
//   - the right one opens the document: pages drawn, text selectable;
//   - a file with only an owner password opens without a question;
//   - Save keeps the password; Remove password writes a copy that opens
//     without one; Protect with password writes an AES-256 copy that needs it
//     (for a file restricted by an owner password, after asking for it), also
//     over the document's own file, which Save then writes again;
//   - Compress, a signed or annotated Save, Split, Merge and Print to PDF
//     keep the password; the pages are drawn for printing and OCR;
//   - the decrypted copies in the temp folder are gone once the tabs close.
// What happens at each step is printed (OBSERVED lines), so a run on an older
// build records how it behaved.
//
// Run with Windows' node, with a build that embeds the frontend:
//   npm run build && cd src-tauri && cargo build --features tauri/custom-protocol
//   node e2e/password-app.e2e.mjs <path\to\pdf-rider-portable.exe>
//
// Windows' Save As dialog is answered with Enter (the name the app suggests),
// or with the file's own name and Yes to replace it (French or English Windows).
// Only the processes this script started are stopped, by their process id.
// Env: PORT (default 9337), SHOTS (folder for screenshots). Exit code 1 when a
// check fails.
import { spawn, execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { buildEncryptedPdf, FIXTURES } from "./encrypted-pdfs.mjs";

const exe = process.argv[2];
if (!exe) { console.error("usage: node e2e/password-app.e2e.mjs <pdf-rider-portable.exe>"); process.exit(2); }
const PORT = Number(process.env.PORT || 9337);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` };
let failed = false;
const check = (ok, what) => { if (!ok) failed = true; console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };
const observed = (what) => console.log(`OBSERVED ${what}`);
const shot = (page, name) => process.env.SHOTS ? page.screenshot({ path: join(process.env.SHOTS, name) }) : null;

const dir = mkdtempSync(join(tmpdir(), "pdf-rider-password-"));
const file = (n) => join(dir, `${n}.pdf`);
const fx = Object.fromEntries(FIXTURES.map((f) => [f.name, f]));
for (const f of FIXTURES) writeFileSync(file(f.name), buildEncryptedPdf({ ...f, title: f.name.toUpperCase() }));

const pids = [];
function launch(...args) {
  const child = spawn(exe, args, { env, stdio: "ignore" });
  pids.push(child.pid);
  return new Promise((resolve) => child.on("exit", (code) => resolve(code)));
}
async function connect(timeout = 30000) {
  const t = Date.now();
  while (Date.now() - t < timeout) {
    try { return await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`); } catch { await sleep(200); }
  }
  throw new Error("WebView2 debugging port did not come up");
}
async function waitFor(fn, ms = 8000) {
  const t = Date.now();
  let v;
  while (Date.now() - t < ms) { v = await fn().catch(() => null); if (v) return v; await sleep(150); }
  return v;
}
/** Answers Windows' Save As dialog with Enter: the name the app suggests. */

/**
 * Answers the Save As dialog with `path`, an existing file, and confirms its
 * replacement (Yes: Alt+O in French, Alt+Y in English) until it is rewritten.
 */
async function saveAsOver(path) {
  const before = readFileSync(path);
  const keys = `%n${path.replace(/[+^%~(){}\[\]]/g, "{$&}").replace(/'/g, "''")}{ENTER}`;
  // Once the Save As window is there (French or English title)
  execSync(`powershell -NoProfile -Command "$w = New-Object -ComObject WScript.Shell; for ($i = 0; $i -lt 40; $i++) { if ($w.AppActivate('Enregistrer sous') -or $w.AppActivate('Save As')) { Start-Sleep -Milliseconds 300; $w.SendKeys('${keys}'); break }; Start-Sleep -Milliseconds 250 }"`, { stdio: "ignore" });
  for (let i = 0; i < 8; i++) {
    await sleep(800);
    if (Buffer.compare(readFileSync(path), before) !== 0) return true;
    // The replacement question: "Confirmer l'enregistrement" / "Confirm Save As"
    execSync(`powershell -NoProfile -Command "$w = New-Object -ComObject WScript.Shell; if ($w.AppActivate('Confirmer') -or $w.AppActivate('Confirm Save As')) { Start-Sleep -Milliseconds 200; $w.SendKeys('${i % 2 ? "%y" : "%o"}') }"`, { stdio: "ignore" });
  }
  return Buffer.compare(readFileSync(path), before) !== 0;
}

function acceptSaveAs() {
  execSync(`powershell -NoProfile -Command "$w = New-Object -ComObject WScript.Shell; if ($w.AppActivate(${pids[0]})) { Start-Sleep -Milliseconds 400; $w.SendKeys('{ENTER}') }"`, { stdio: "ignore" });
}

/** The decrypted copies of protected documents in the temp folder. */
const unlockedCopies = () => readdirSync(tmpdir()).filter((n) => n.startsWith("pdf-rider-unlocked-"));
/** The file that appeared in the test folder since `before` (its names). */
const newFile = async (before) => {
  const f = await waitFor(async () => readdirSync(dir).find((n) => n.endsWith(".pdf") && !before.includes(n)), 15000);
  return f ? join(dir, f) : null;
};

/** How a PDF on disk opens in pdf.js: "needs" (a password), "wrong", or its first page's text. */
async function openWith(path, password) {
  try {
    const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), password, isEvalSupported: false }).promise;
    const text = (await (await doc.getPage(1)).getTextContent()).items.map((i) => i.str).join("");
    await doc.destroy();
    return text;
  } catch (e) {
    return e?.name === "PasswordException" ? (e.code === 1 ? "needs" : "wrong") : `error: ${e?.message ?? e}`;
  }
}

let browser;
try {
  void launch();
  browser = await connect();
  const main = await waitFor(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|^tauri:/.test(p.url())));
  await main.waitForLoadState("domcontentloaded");

  // What an older build does: window.prompt() (answered here with the right
  // password, to see whether the document would then open) and its toasts.
  let promptAnswer = null;
  const prompts = [];
  main.on("dialog", (d) => { prompts.push(d.message()); void (promptAnswer !== null ? d.accept(promptAnswer) : d.dismiss()); });
  const tabs = () => main.$$eval(".tab .tab-name", (es) => es.map((e) => e.textContent));
  const toasts = () => main.$$eval(".toast .toast-msg", (es) => es.map((e) => e.textContent.trim()));
  const drawn = () => main.$$eval(".panes > .viewer-scroll:not([hidden]) .page-canvas", (cs) => cs.filter((c) => c.width > 0).length);
  const pageText = () => main.$$eval(".panes > .viewer-scroll:not([hidden]) .page-text-layer", (es) => es.map((e) => e.textContent).join(" "));
  const dialogShown = () => main.$eval("#password-dialog", (e) => !e.classList.contains("hidden") && e.getAttribute("role") === "dialog").catch(() => false);
  async function report(name) {
    await sleep(1500);
    observed(`${name}: window.prompt ${prompts.length ? JSON.stringify(prompts.at(-1)) : "none"}; app dialog ${await dialogShown() ? "shown" : "none"}; tabs [${await tabs()}]; pages drawn ${await drawn()}; toasts ${JSON.stringify(await toasts())}`);
  }

  // 1. Owner password only: opens without a question
  void launch(file("owner-only"));
  const ownerOpened = await waitFor(async () => (await tabs()).includes("owner-only.pdf") && (await drawn()) > 0 ? true : null, 12000);
  await report("owner-only");
  check(!!ownerOpened && !(await dialogShown()) && prompts.length === 0, "a file with only an owner password opens without asking for a password");
  check(/OWNER-ONLY - page 1/.test(await waitFor(pageText)), "and its text is selectable");

  // 2. A user password: the app's dialog, labelled, focused on the password field
  prompts.length = 0;
  void launch(file("user-rc4-128"));
  const asked = await waitFor(dialogShown, 12000);
  await report("user-rc4-128, no password given");
  check(!!asked, "a file with a user password asks for it in the app's dialog");
  if (asked) {
    const a11y = await main.evaluate(() => {
      const d = document.getElementById("password-dialog");
      const input = document.getElementById("password-input");
      const label = d.getAttribute("aria-labelledby") && document.getElementById(d.getAttribute("aria-labelledby"))?.textContent;
      return { modal: d.getAttribute("aria-modal"), label, type: input?.type, focused: document.activeElement === input,
        inputLabel: input?.labels?.[0]?.textContent ?? input?.getAttribute("aria-label"), names: d.textContent };
    });
    check(a11y.modal === "true" && !!a11y.label && a11y.type === "password" && a11y.focused && !!a11y.inputLabel,
      `the dialog is modal, titled, its password field labelled and focused (${JSON.stringify({ ...a11y, names: undefined })})`);
    check(a11y.names.includes("user-rc4-128.pdf"), "it names the file");
    await shot(main, "password-dialog.png");

    // Cancel (Escape): nothing opened
    await main.keyboard.press("Escape");
    await sleep(800);
    check(!(await dialogShown()) && !(await tabs()).includes("user-rc4-128.pdf"), `Cancel closes the dialog and opens nothing (tabs [${await tabs()}])`);
  }

  // 3. Each method: a wrong password says so and asks again; the right one opens
  for (const name of ["user-rc4-128", "user-aes-128", "user-aes-256"]) {
    prompts.length = 0;
    // An older build's prompt: answered wrong once (AES-128), else right
    promptAnswer = name === "user-aes-128" ? "not-the-password" : fx[name].password;
    void launch(file(name));
    // This file's question (not the last one's sheet, still closing)
    const shown = await waitFor(async () => (await dialogShown()) &&
      (await main.$eval("#password-lede", (e, n) => e.textContent.includes(n), `${name}.pdf`)), 12000);
    if (!shown) {
      await report(`${name}, window.prompt answered with ${promptAnswer === fx[name].password ? "the right" : "a wrong"} password`);
      check(false, `${name}: the app's password dialog appears`);
      continue;
    }
    promptAnswer = null;
    await main.fill("#password-input", "not-the-password");
    await main.keyboard.press("Enter");
    const err = await waitFor(() => main.$eval("#password-error", (e) => (!e.hidden && e.getAttribute("role") === "alert" && e.textContent.trim()) || null));
    const retry = await main.evaluate(() => ({ value: document.getElementById("password-input").value, invalid: document.getElementById("password-input").getAttribute("aria-invalid"), focused: document.activeElement?.id }));
    check(!!err && (await dialogShown()) && retry.invalid === "true" && retry.focused === "password-input",
      `${name}: a wrong password says so (${JSON.stringify(err)}) and asks again (${JSON.stringify(retry)})`);
    if (name === "user-aes-256") await shot(main, "password-wrong.png");
    await main.fill("#password-input", fx[name].password);
    await main.keyboard.press("Enter");
    const opened = await waitFor(async () => !(await dialogShown()) && (await tabs()).includes(`${name}.pdf`) && (await drawn()) > 0, 15000);
    await report(`${name}, right password`);
    check(!!opened, `${name}: the right password opens the document and draws its pages`);
    const text = await waitFor(async () => { const s = await pageText(); return s.includes("page 1") ? s : null; });
    check(new RegExp(`${name.toUpperCase()} - page 1`).test(text ?? ""), `${name}: its text is selectable`);
  }

  // 4. Save keeps the password (the AES-256 document is in front)
  const aes = file("user-aes-256");
  const before = readFileSync(aes);
  await main.locator(".panes > .viewer-scroll:not([hidden])").first().click({ position: { x: 30, y: 30 } });
  await main.keyboard.press("Control+s");
  await waitFor(async () => Buffer.compare(readFileSync(aes), before) !== 0, 10000);
  const changed = Buffer.compare(readFileSync(aes), before) !== 0;
  const saved = [await openWith(aes), await openWith(aes, fx["user-aes-256"].password)];
  observed(`Save of user-aes-256: file ${changed ? "rewritten" : "unchanged"}; without password: ${saved[0]}; with it: ${saved[1]}; toasts ${JSON.stringify(await toasts())}`);
  check(changed && saved[0] === "needs" && /USER-AES-256 - page 1/.test(saved[1]), `Save keeps the document protected by its password (${saved.join(" / ")})`);

  // 5. Remove password: a copy next to it that opens without one
  check(unlockedCopies().length > 0, `the open protected documents are read from decrypted copies in the temp folder (${unlockedCopies().length})`);
  const menu = async (event) => {
    await main.click("#menu-btn-file");
    const entry = main.locator(`.menu-entry[data-event="${event}"]`);
    if (!(await entry.count()) || await entry.isDisabled()) { await main.keyboard.press("Escape"); return false; }
    if (event === "remove-password") await shot(main, "file-menu.png");
    await entry.click();
    return true;
  };
  let unprotectedCopy = null;
  const removed = await menu("remove-password");
  check(removed, "File › Remove password is offered for a document opened with its password");
  if (removed) {
    const before = readdirSync(dir);
    await sleep(2000);
    acceptSaveAs();
    const unprotected = await newFile(before);
    unprotectedCopy = unprotected;
    const plain = unprotected ? await openWith(unprotected) : "no file";
    check(/^user-aes-256 - .+\.pdf$/.test(unprotected?.split(/[\\/]/).pop() ?? "") && /USER-AES-256 - page 1/.test(plain),
      `Remove password writes a copy next to it (${unprotected?.split(/[\\/]/).pop()}), which opens without a password (${plain})`);
    check((await openWith(aes)) === "needs", "the protected original keeps its password");
  }

  // 6. Protect with password: AES-256, the password typed twice; a copy that needs it.
  // The owner-only file restricts what can be done: its owner password first.
  await main.click(`.tab:has(.tab-name:text-is("owner-only.pdf"))`);
  await sleep(500);
  const offered = await menu("add-password");
  const gate = offered && await waitFor(dialogShown);
  check(!!gate && /owner|propriétaire/i.test(await main.$eval("#password-title", (e) => e.textContent)),
    "changing the protection of a restricted file asks for its owner password first");
  if (gate) {
    await main.fill("#password-input", "not-the-owner");
    await main.keyboard.press("Enter");
    const err = await waitFor(() => main.$eval("#password-error", (e) => (!e.hidden && e.textContent.trim()) || null));
    check(!!err, `a wrong owner password says so (${JSON.stringify(err)})`);
    await main.fill("#password-input", "owner-only");
    await main.keyboard.press("Enter");
  }
  const sheet = offered && await waitFor(() => main.$eval("#protect-dialog", (e) => !e.classList.contains("hidden")));
  check(!!sheet, "File › Protect with password opens its dialog");
  if (sheet) {
    await main.fill("#protect-password", "new-secret");
    await main.fill("#protect-confirm", "new-secrex");
    await main.click("#protect-ok");
    const mismatch = await waitFor(() => main.$eval("#protect-error", (e) => (!e.hidden && e.textContent.trim()) || null));
    check(!!mismatch && await main.$eval("#protect-dialog", (e) => !e.classList.contains("hidden")), `two different passwords are refused (${JSON.stringify(mismatch)})`);
    await shot(main, "protect-dialog.png");
    await main.fill("#protect-confirm", "new-secret");
    await main.fill("#protect-owner", "new-owner");
    const before = readdirSync(dir);
    await main.click("#protect-ok");
    await sleep(2000);
    acceptSaveAs();
    const protectedCopy = await newFile(before);
    const bytes = protectedCopy ? readFileSync(protectedCopy).toString("latin1") : "";
    const results = bytes ? [await openWith(protectedCopy), await openWith(protectedCopy, "wrong"), await openWith(protectedCopy, "new-secret"), await openWith(protectedCopy, "new-owner")] : ["no file"];
    check(results[0] === "needs" && results[1] === "wrong" && /OWNER-ONLY - page 1/.test(results[2]) && /OWNER-ONLY - page 1/.test(results[3]),
      `the copy needs its password; the user and owner passwords open it (${results.join(" / ")})`);
    check(/\/V 5/.test(bytes) && /\/R 6/.test(bytes) && /AESV3/.test(bytes), "it is encrypted with AES-256 (V5 R6, AESV3)");
  }

  // 8. The other features on a protected document (AES-128, opened with its password)
  const a128 = file("user-aes-128");
  const pw128 = fx["user-aes-128"].password;
  const keeps = async (path, marker) => {
    const r = path ? [await openWith(path), await openWith(path, pw128)] : ["no file", ""];
    return { ok: r[0] === "needs" && r[1].includes(marker), r };
  };
  await main.click(`.tab:has(.tab-name:text-is("user-aes-128.pdf"))`);
  await sleep(500);
  // Compress, from the rail: a smaller copy next to it, with the same password
  {
    await main.click('.rail [data-tool="compress"]');
    await main.click("#compress-apply-btn");
    const before = readdirSync(dir);
    await sleep(2000);
    acceptSaveAs();
    const k = await keeps(await newFile(before), "USER-AES-128 - page 1");
    check(k.ok, `Compress writes a copy that keeps the password (${k.r.join(" / ")})`);
  }
  // Sign or annotate, then Save; Split, Merge and Print to PDF: what the app
  // sends the backend for them, on the file the tab holds
  const out = await main.evaluate(async ({ src, pw, dir, tmp }) => {
    const inv = window.__TAURI_INTERNALS__.invoke;
    const lock = { source: src, password: pw };
    const sep = src.includes("\\") ? "\\" : "/";
    const plain = `${tmp}${sep}pdf-rider-unlocked-e2e-${Date.now()}.pdf`;
    const res = {};
    const step = async (name, f) => { try { res[name] = await f(); } catch (e) { res[name] = `error: ${e}`; } };
    await step("unlock", () => inv("unlock_pdf", { filePath: src, password: pw, outPath: plain }));
    const ann = { kind: "text", page: 1, x: 60, y: 600, width: 400, content: "SIGNED BY RIDER", color: { r: 0, g: 0, b: 0 }, fontSize: 24, bold: false, italic: false, underline: false, alignment: "left" };
    const annotated = `${dir}${sep}annotated.pdf`;
    await step("save", () => inv("save_annotated_pdf", { inputPath: plain, outputPath: annotated, annotations: [ann], rotationDelta: 0, formFields: [], lock }));
    await step("split", () => inv("split_pdf", { inputPath: plain, outputDir: dir, baseName: "part", ranges: [{ start: 1, end: 1 }, { start: 2, end: 2 }], lock }));
    await step("merge", () => inv("merge_pdfs", { inputPaths: [plain, plain], outputPath: `${dir}${sep}merged.pdf`, lock }));
    await step("extract", () => inv("extract_pdf_pages", { inputPath: plain, outputPath: `${dir}${sep}printed.pdf`, pages: [2], lock }));
    await step("remove", () => inv("remove_unlocked", { path: plain }));
    return { res };
  }, { src: a128, pw: pw128, dir, tmp: tmpdir() });
  if (out.res.unlock?.startsWith?.("error")) console.log(`  unlock: ${out.res.unlock}`);
  const annotated = await keeps(join(dir, "annotated.pdf"), "SIGNED BY RIDER");
  check(annotated.ok, `an annotated or signed document saves with its password, the annotation in it (${annotated.r.join(" / ")}${typeof out.res.save === "string" ? `; ${out.res.save}` : ""})`);
  const parts = Array.isArray(out.res.split) ? out.res.split : [];
  const partResults = await Promise.all(parts.map((p) => keeps(p, "page")));
  check(parts.length === 2 && partResults.every((k) => k.ok), `Split writes parts that keep the password (${parts.length} parts${typeof out.res.split === "string" ? `; ${out.res.split}` : ""})`);
  const merged = await keeps(join(dir, "merged.pdf"), "USER-AES-128 - page 1");
  check(merged.ok && out.res.merge === 4, `Merge writes a file that keeps the password (${out.res.merge} pages; ${merged.r.join(" / ")})`);
  const printed = await keeps(join(dir, "printed.pdf"), "USER-AES-128 - page 2");
  check(printed.ok, `Print to PDF writes the chosen pages with the password (${printed.r.join(" / ")})`);
  // Print to a printer and OCR draw the pages the viewer shows: they render
  const rendered = await main.evaluate(() => {
    const c = [...document.querySelectorAll(".panes > .viewer-scroll:not([hidden]) .page-canvas")].find((x) => x.width > 0);
    if (!c) return 0;
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let dark = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 100) dark++;
    return dark;
  });
  check(rendered > 100, `its pages are drawn for printing and text recognition (${rendered} dark pixels on page 1)`);

  // 9. Protect a document over its own file, then keep working on it: Save
  // still writes it, protected (the tab must not read the file it encrypted)
  if (unprotectedCopy) {
    const tabName = unprotectedCopy.split(/[\\/]/).pop();
    void launch(unprotectedCopy);
    const shown = await waitFor(async () => (await tabs()).includes(tabName) && (await drawn()) > 0, 12000);
    const offered = shown && await menu("add-password");
    if (offered && await waitFor(() => main.$eval("#protect-dialog", (e) => !e.classList.contains("hidden")))) {
      await main.fill("#protect-password", "self-secret");
      await main.fill("#protect-confirm", "self-secret");
      const plainBytes = readFileSync(unprotectedCopy);
      await main.click("#protect-ok");
      await sleep(2000);
      await saveAsOver(unprotectedCopy);
      await waitFor(async () => Buffer.compare(readFileSync(unprotectedCopy), plainBytes) !== 0, 5000);
      check((await openWith(unprotectedCopy)) === "needs", `Protect with password can write over the document's own file (toasts ${JSON.stringify(await toasts())}; folder ${JSON.stringify(readdirSync(dir))})`);
      const protectedBytes = readFileSync(unprotectedCopy);
      await main.locator(".panes > .viewer-scroll:not([hidden])").first().click({ position: { x: 30, y: 30 } });
      await main.keyboard.press("Control+s");
      await waitFor(async () => Buffer.compare(readFileSync(unprotectedCopy), protectedBytes) !== 0, 10000);
      const after = [await openWith(unprotectedCopy), await openWith(unprotectedCopy, "self-secret")];
      check(after[0] === "needs" && /USER-AES-256 - page 1/.test(after[1]),
        `then Save writes it again, with the new password (${after.join(" / ")}; toasts ${JSON.stringify(await toasts())})`);
    } else check(false, `Protect with password is offered for the unprotected copy (${shown ? "tab open" : "not opened"})`);
  }

  // 7. Closing the tabs deletes their decrypted copies
  for (let i = 0; i < 8 && (await tabs()).length; i++) {
    await main.locator(".panes > .viewer-scroll:not([hidden])").first().click({ position: { x: 30, y: 30 } }).catch(() => {});
    await main.keyboard.press("Control+w");
    await sleep(400);
  }
  const left = await waitFor(async () => (unlockedCopies().length === 0 ? [] : null), 5000);
  check(Array.isArray(left), `no decrypted copy is left once the tabs are closed (${unlockedCopies().join(", ") || "none"})`);
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  await browser?.close().catch(() => {});
  for (const pid of pids) { try { execSync(`taskkill /F /T /PID ${pid}`, { stdio: "ignore" }); } catch { /* gone */ } }
  await sleep(500);
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
