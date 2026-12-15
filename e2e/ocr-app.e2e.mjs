#!/usr/bin/env node
// Text recognition (OCR) on the real app (Windows, WebView2, Windows' own OCR
// engine): a synthetic scanned page (text drawn into an image, slightly
// turned, grainy paper) opens with the bar; Recognize text reads it, the text
// becomes selectable, Ctrl+S writes it under the image, and the file reopened
// has the text and no bar. The app is driven over WebView2's remote debugging
// port (CDP), as e2e/tabs-app.e2e.mjs does.
//
// Run with Windows' node, with a build that embeds the frontend:
//   npm run build && cd src-tauri && cargo build --features tauri/custom-protocol
//   node e2e/ocr-app.e2e.mjs <path\to\pdf-rider-portable.exe>
//
// Needs one OCR language installed in Windows (Settings › Time & language ›
// Language & region); the check is skipped (exit 0) without one, unless
// PDF_RIDER_REQUIRE_OCR=1. Only the processes this script started are
// stopped, by their process id. Env: PORT (default 9335), SHOTS (folder for
// screenshots). Exit code 1 when a check fails.
import { spawn, execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { chromium } from "playwright-core";

const exe = process.argv[2];
if (!exe) { console.error("usage: node e2e/ocr-app.e2e.mjs <pdf-rider-portable.exe>"); process.exit(2); }
const PORT = Number(process.env.PORT || 9335);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` };
let failed = false;
const check = (ok, what) => { if (!ok) failed = true; console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };
const shot = (page, name) => process.env.SHOTS ? page.screenshot({ path: join(process.env.SHOTS, name) }) : null;

/** The text on the scanned page (synthetic), line by line. */
const LINES = [
  "FACTURE N° 2026-0417",
  "Date : 14 décembre 2026",
  "Client : Atelier Bernard, 12 rue des Lilas, 69003 Lyon",
  "Désignation              Qté      Prix      Total",
  "Garçon de café (forfait)    2    450,00    900,00",
  "Révision annuelle           1    249,60    249,60",
  "Total TTC : 1 149,60 EUR",
  "IBAN : FR76 3000 6000 0112 3456 7890 189",
];
const WORDS = LINES.join(" ").split(/\s+/).filter((w) => w.length > 1);

/** A one-page PDF drawing a grayscale image over the whole A4 page. */
function imagePdf(gray, w, h) {
  const data = deflateSync(gray);
  const content = Buffer.from("q 595 0 0 842 0 0 cm /Im1 Do Q", "latin1");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>",
    [`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>`, data],
    [`<< /Length ${content.length} >>`, content],
  ];
  const parts = [Buffer.from("%PDF-1.4\n", "latin1")];
  let len = parts[0].length;
  const offsets = [];
  for (const [i, o] of objs.entries()) {
    offsets.push(len);
    const b = typeof o === "string"
      ? Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, "latin1")
      : Buffer.concat([Buffer.from(`${i + 1} 0 obj\n${o[0]}\nstream\n`, "latin1"), o[1], Buffer.from("\nendstream\nendobj\n", "latin1")]);
    parts.push(b); len += b.length;
  }
  let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) tail += `${String(off).padStart(10, "0")} 00000 n \n`;
  tail += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`;
  parts.push(Buffer.from(tail, "latin1"));
  return Buffer.concat(parts);
}

const dir = mkdtempSync(join(tmpdir(), "pdf-rider-ocr-"));
const blank = join(dir, "blank.pdf");
const scan = join(dir, "scan.pdf");
// The app needs a document to start with; the scan is drawn in its WebView.
writeFileSync(blank, imagePdf(Buffer.alloc(4, 255), 2, 2));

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
async function waitFor(fn, ms = 10000) {
  const t = Date.now();
  let v;
  while (Date.now() - t < ms) { v = await fn(); if (v) return v; await sleep(200); }
  return v;
}

let browser;
try {
  void launch(blank);
  browser = await connect();
  const main = await waitFor(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|^tauri:/.test(p.url())));
  await main.waitForLoadState("domcontentloaded");

  const langs = await main.evaluate(() => window.__TAURI_INTERNALS__.invoke("ocr_languages"));
  if (!langs.length) {
    console.log(`SKIP no OCR language installed in Windows${process.env.PDF_RIDER_REQUIRE_OCR === "1" ? " (required)" : ""}`);
    if (process.env.PDF_RIDER_REQUIRE_OCR === "1") failed = true;
  } else {
    console.log(`OCR languages: ${langs.map((l) => l.tag).join(", ")}`);

    // 1. Draw the scan: A4 at 200 dpi, turned 0.6°, grainy off-white paper
    const { w, h, b64 } = await main.evaluate((lines) => {
      const w = 1654, h = 2339;
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.fillStyle = "#f2efe6"; g.fillRect(0, 0, w, h);
      g.translate(w / 2, h / 2); g.rotate(0.6 * Math.PI / 180); g.translate(-w / 2, -h / 2);
      g.fillStyle = "#1c1c1c";
      lines.forEach((line, i) => {
        g.font = i === 0 ? "bold 52px 'Times New Roman'" : "36px Arial";
        g.fillText(line, 160, 300 + i * 90 + (i > 0 ? 40 : 0));
      });
      const rgba = g.getImageData(0, 0, w, h).data;
      const gray = new Uint8Array(w * h);
      let seed = 7;
      for (let i = 0; i < gray.length; i++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        const l = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
        gray[i] = Math.max(0, Math.min(255, Math.round(l + ((seed >> 16) % 13) - 6)));
      }
      let s = "";
      for (let i = 0; i < gray.length; i += 0x8000) s += String.fromCharCode(...gray.subarray(i, i + 0x8000));
      return { w, h, b64: btoa(s) };
    }, LINES);
    writeFileSync(scan, imagePdf(Buffer.from(b64, "base64"), w, h));

    // 2. Open it from "Explorer": the bar offers recognition
    await launch(scan);
    await waitFor(() => main.$$eval(".tab", (t) => t.length === 2));
    const offered = await waitFor(() => main.$eval("#ocr-bar", (e) => !e.hidden && e.dataset.state === "offer"), 15000);
    check(offered, "a scanned document opens with the OCR bar");
    await shot(main, "app-ocr-bar.png");

    // 3. Recognize: Windows' engine reads it, the text becomes selectable
    const t0 = Date.now();
    await main.click("#ocr-bar-run");
    const read = await waitFor(() => main.$eval(".panes > .viewer-scroll:not([hidden]) .page-text-layer", (e) => e.textContent).then((s) => (s && s.length > 40 ? s : null)).catch(() => null), 60000);
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    const found = WORDS.filter((x) => read?.includes(x));
    check(found.length / WORDS.length >= 0.85, `the text is read and selectable in ${secs} s (${found.length}/${WORDS.length} words found)`);
    const missing = WORDS.filter((x) => !read?.includes(x));
    if (missing.length) console.log(`  not found: ${missing.join(" | ")}`);
    check(/2026-0417/.test(read ?? "") && /1 149,60|1149,60/.test(read ?? ""), "numbers come out right (invoice number, total)");
    check(await main.$eval(".tab.active", (e) => e.classList.contains("dirty")), "the tab is marked modified");
    check(readFileSync(scan).indexOf("PdfRiderOcr") < 0, "the file itself is untouched until saved");
    await shot(main, "app-ocr-done.png");

    // 4. Ctrl+S writes the text under the image
    await main.locator(".panes > .viewer-scroll:not([hidden])").first().click({ position: { x: 30, y: 30 } });
    await main.keyboard.press("Control+s");
    const saved = await waitFor(() => readFileSync(scan).indexOf("PdfRiderOcr") >= 0, 10000);
    check(saved, "Ctrl+S writes the invisible text into the file");
    await waitFor(() => main.$eval(".tab.active", (e) => !e.classList.contains("dirty")));

    // 5. Closed and reopened: the text is there, no bar
    await main.keyboard.press("Control+w");
    await waitFor(() => main.$$eval(".tab", (t) => t.length === 1));
    await launch(scan);
    await waitFor(() => main.$$eval(".tab", (t) => t.length === 2));
    const again = await waitFor(() => main.$eval(".panes > .viewer-scroll:not([hidden]) .page-text-layer", (e) => e.textContent).then((s) => (s && s.includes("2026-0417") ? s : null)).catch(() => null), 15000);
    check(!!again, "the saved file reopens with selectable text");
    await sleep(2500);
    check(await main.$eval("#ocr-bar", (e) => e.hidden), "and without the OCR bar");
  }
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
