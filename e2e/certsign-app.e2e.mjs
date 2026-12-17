#!/usr/bin/env node
// Certificate signatures (#64) on the real app (Windows, WebView2, the Rust
// backend and Windows' CryptoAPI), with the test certificate of
// src-tauri/tests/fixtures/certsign (a .pfx: nothing is added to the
// certificate store). Checks:
//   - File › Sign with a certificate…: the sheet, From a file, the .pfx chosen
//     in Windows' Open dialog, its password; the box placed with Enter; the
//     signed copy saved next to the document ("name - signed.pdf");
//   - the copy keeps the original's bytes, then a PAdES signature
//     (ETSI.CAdES.detached); it opens in a tab whose signatures bar names the
//     signer and says the test certificate is not trusted by this PC (the
//     document unchanged since);
//   - an invisible signature on a password-protected PDF: the copy still
//     needs the password, opens with it, and is signed;
//   - Save on a signed document warns first; Cancel leaves the file as it is.
// What happens at each step is printed (OBSERVED lines).
//
// Run with Windows' node, with a build that embeds the frontend:
//   npm run build && cd src-tauri && cargo build --features tauri/custom-protocol
//   node e2e/certsign-app.e2e.mjs <path\to\pdf-rider-portable.exe>
//
// Windows' Open and Save As dialogs are answered with keystrokes (French or
// English Windows): run it on a desktop not in use. Only the processes this
// script started are stopped, by their process id.
// Env: PORT (default 9338), SHOTS (folder for screenshots). Exit code 1 when a check fails.
import { spawn, execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

const exe = process.argv[2];
if (!exe) { console.error("usage: node e2e/certsign-app.e2e.mjs <pdf-rider-portable.exe>"); process.exit(2); }
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT || 9338);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` };
let failed = false;
const check = (ok, what) => { if (!ok) failed = true; console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };
const observed = (what) => console.log(`OBSERVED ${what}`);
const shot = (page, name) => process.env.SHOTS ? page.screenshot({ path: join(process.env.SHOTS, name) }) : null;

const dir = mkdtempSync(join(tmpdir(), "pdf-rider-certsign-"));
const pfx = join(dir, "test-signer.pfx");
copyFileSync(join(root, "src-tauri/tests/fixtures/certsign/signer-rsa.pfx"), pfx);
const protectedPdf = join(dir, "protected.pdf");
copyFileSync(join(root, "src-tauri/tests/fixtures/encrypted/user-aes-256.pdf"), protectedPdf);
const PROTECTED_PASSWORD = "rider-aes256 é";

/** A one-page PDF saying `text`. */
function plainPdf(text) {
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
  ];
  const content = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`;
  objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  objs.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  let out = "%PDF-1.7\n";
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
const contract = join(dir, "contract.pdf");
writeFileSync(contract, plainPdf("CONTRACT TO SIGN"));

const pids = [];
function launch(...args) {
  const child = spawn(exe, args, { env, stdio: "ignore" });
  pids.push(child.pid);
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
const ps = (script) => execSync(`powershell -NoProfile -Command "${script}"`, { stdio: "ignore" });
const sendKeysEscape = (s) => s.replace(/[+^%~(){}\[\]]/g, "{$&}").replace(/'/g, "''");
/** Types `path` into Windows' Open dialog (French or English title) and opens it. */
function answerOpen(path) {
  ps(`$w = New-Object -ComObject WScript.Shell; for ($i = 0; $i -lt 40; $i++) { if ($w.AppActivate('Ouvrir') -or $w.AppActivate('Open')) { Start-Sleep -Milliseconds 400; $w.SendKeys('%n${sendKeysEscape(path)}{ENTER}'); break }; Start-Sleep -Milliseconds 250 }`);
}
/** Answers the Save As dialog with Enter: the name the app suggests. */
function acceptSaveAs() {
  ps(`$w = New-Object -ComObject WScript.Shell; for ($i = 0; $i -lt 40; $i++) { if ($w.AppActivate('Enregistrer sous') -or $w.AppActivate('Save As')) { Start-Sleep -Milliseconds 400; $w.SendKeys('{ENTER}'); break }; Start-Sleep -Milliseconds 250 }`);
}
/** Answers the app's warning (a Windows message box, titled "Signed document") with Escape: Cancel. */
function cancelWarning(title) {
  ps(`$w = New-Object -ComObject WScript.Shell; for ($i = 0; $i -lt 24; $i++) { if ($w.AppActivate('${title.replace(/'/g, "''")}')) { Start-Sleep -Milliseconds 300; $w.SendKeys('{ESC}'); break }; Start-Sleep -Milliseconds 250 }`);
}
const newFile = async (before) => {
  const f = await waitFor(async () => readdirSync(dir).find((n) => n.endsWith(".pdf") && !before.includes(n)), 20000);
  return f ? join(dir, f) : null;
};
async function openWith(path, password) {
  try {
    const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), password, isEvalSupported: false }).promise;
    const text = (await (await doc.getPage(1)).getTextContent()).items.map((i) => i.str).join("");
    await doc.destroy();
    return text;
  } catch (e) {
    return e?.name === "PasswordException" ? "needs" : `error: ${e?.message ?? e}`;
  }
}

let browser;
try {
  launch(contract);
  browser = await connect();
  const main = await waitFor(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|^tauri:/.test(p.url())));
  await main.waitForLoadState("domcontentloaded");
  const tabs = () => main.$$eval(".tab .tab-name", (es) => es.map((e) => e.textContent));
  const toasts = () => main.$$eval(".toast .toast-msg", (es) => es.map((e) => e.textContent.trim()));
  const sheetOpen = () => main.$eval("#certsign-dialog", (e) => !e.classList.contains("hidden"));
  const barText = () => main.$eval("#sig-bar", (e) => (e.hidden ? "" : document.getElementById("sig-bar-text").textContent));
  const menu = async (event) => {
    await main.click("#menu-btn-file");
    const entry = main.locator(`.menu-entry[data-event="${event}"]`);
    if (!(await entry.count()) || await entry.isDisabled()) { await main.keyboard.press("Escape"); return false; }
    await shot(main, "certsign-file-menu.png");
    await entry.click();
    return true;
  };
  await waitFor(async () => (await tabs()).includes("contract.pdf"), 15000);
  check((await barText()) === "", "an unsigned document shows no signatures bar");

  /** Signs the document in front with the test .pfx; `visible`: the box placed with Enter. Returns the copy's path. */
  async function signInFront(visible) {
    const offered = await menu("cert-sign");
    check(offered, "File › Sign with a certificate… is offered");
    if (!offered || !(await waitFor(sheetOpen))) { check(false, "its sheet opens"); return null; }
    await main.click("input[name=certsign-source][value=file]");
    await main.click("#certsign-file-btn");
    answerOpen(pfx);
    const named = await waitFor(() => main.$eval("#certsign-file-name", (e) => e.textContent === "test-signer.pfx"), 15000);
    check(!!named, "the .pfx chosen in Windows' Open dialog is named in the sheet");
    await main.fill("#certsign-password", "not-it");
    await main.keyboard.press("Enter");
    const wrong = await waitFor(() => main.$eval("#certsign-error", (e) => (!e.hidden && e.textContent.trim()) || null));
    check(!!wrong && await sheetOpen(), `a wrong .pfx password is said (${JSON.stringify(wrong)})`);
    await main.fill("#certsign-password", "rider-sign");
    if (!visible) await main.uncheck("#certsign-visible");
    await shot(main, `certsign-sheet-${visible ? "visible" : "invisible"}.png`);
    const before = readdirSync(dir);
    await main.keyboard.press("Enter");
    await waitFor(async () => !(await sheetOpen()), 10000);
    if (visible) {
      await sleep(600);
      await main.locator(".panes > .viewer-scroll:not([hidden])").first().focus();
      await main.keyboard.press("Enter");
    }
    await sleep(1500);
    acceptSaveAs();
    const out = await newFile(before);
    observed(`signed copy ${out?.split(/[\\/]/).pop()}; toasts ${JSON.stringify(await toasts())}; tabs [${await tabs()}]`);
    return out;
  }

  // 1. A visible signature
  const original = readFileSync(contract);
  const signed = await signInFront(true);
  check(/contract - .+\.pdf$/.test(signed ?? ""), `the signed copy is saved next to the document (${signed})`);
  if (signed) {
    const bytes = readFileSync(signed);
    check(Buffer.compare(bytes.subarray(0, original.length), original) === 0, "it keeps every byte of the original (an incremental update)");
    check(bytes.includes("/ETSI.CAdES.detached") && bytes.includes("/ByteRange"), "it holds a PAdES signature");
    check(/CONTRACT TO SIGN/.test(await openWith(signed)), "it opens in pdf.js");
    const bar = await waitFor(async () => { const s = await barText(); return /PDF Rider Test Signer/.test(s) ? s : null; }, 15000);
    await shot(main, "certsign-signed-tab.png");
    check(!!bar && /does not trust/.test(bar), `the copy opens with a signatures bar naming the signer, not trusted by this PC (${JSON.stringify(bar)})`);

    // 2. Save warns first: Cancel keeps the file
    const t0 = readFileSync(signed);
    await main.locator(".panes > .viewer-scroll:not([hidden])").first().click({ position: { x: 30, y: 30 } });
    await main.keyboard.press("Control+s");
    await sleep(1200);
    cancelWarning("Signed document");
    await sleep(1500);
    check(Buffer.compare(readFileSync(signed), t0) === 0, "Save on a signed document warns, and Cancel leaves it as it is");
  }

  // 3. An invisible signature on a password-protected PDF
  launch(protectedPdf);
  const asked = await waitFor(() => main.$eval("#password-dialog", (e) => !e.classList.contains("hidden")), 15000);
  if (asked) {
    await main.fill("#password-input", PROTECTED_PASSWORD);
    await main.keyboard.press("Enter");
  }
  await waitFor(async () => (await tabs()).includes("protected.pdf"), 15000);
  const signedProtected = await signInFront(false);
  if (signedProtected) {
    check((await openWith(signedProtected)) === "needs", "the signed copy of a protected PDF still needs its password");
    check(/page 1/.test(await openWith(signedProtected, PROTECTED_PASSWORD)), "and opens with it");
    const bar = await waitFor(async () => { const s = await barText(); return /PDF Rider Test Signer/.test(s) ? s : null; }, 15000);
    check(!!bar, `it opens signed, without asking the password again (${JSON.stringify(bar)}; tabs [${await tabs()}])`);
  } else check(false, "a protected PDF can be signed");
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
