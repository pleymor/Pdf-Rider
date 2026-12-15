#!/usr/bin/env node
// "Clean up the scan" on the real app (Windows, WebView2, the Rust cleaner and
// Windows' own OCR): a synthetic colour scan (text drawn into an image, turned
// 2°, yellowed paper lit unevenly, a red stamp, specks, the scanner's dark
// edge) opens; the clean sheet previews it; Clean up writes a new file
// "… (cleaned).pdf", which opens in a new tab with its text selectable, the
// original untouched. Windows' Save As dialog is answered with Enter (sent to
// the app's window), which keeps the name the app suggests. The app is driven
// over WebView2's remote debugging port (CDP), as e2e/ocr-app.e2e.mjs does.
//
// Run with Windows' node, with a build that embeds the frontend:
//   npm run build && cd src-tauri && cargo build --release --features tauri/custom-protocol
//   node e2e/clean-app.e2e.mjs <path\to\pdf-rider-portable.exe>
//
// The text checks need one OCR language installed in Windows; without one
// the pages are still cleaned and those checks are skipped. Only the
// processes this script started are stopped, by their process id. Env: PORT
// (default 9336), SHOTS (folder for screenshots). Exit code 1 when a check
// fails.
import { spawn, execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { chromium } from "playwright-core";

const exe = process.argv[2];
if (!exe) { console.error("usage: node e2e/clean-app.e2e.mjs <pdf-rider-portable.exe>"); process.exit(2); }
const PORT = Number(process.env.PORT || 9336);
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

/** A one-page PDF drawing an image (RGB, or gray when `rgb` is false) over the whole A4 page. */
function imagePdf(px, w, h, rgb = true) {
  const data = deflateSync(px);
  const content = Buffer.from("q 595 0 0 842 0 0 cm /Im1 Do Q", "latin1");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>",
    [`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /${rgb ? "DeviceRGB" : "DeviceGray"} /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>`, data],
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

const dir = mkdtempSync(join(tmpdir(), "pdf-rider-clean-"));
const blank = join(dir, "blank.pdf");
const scan = join(dir, "scan.pdf");
// The app needs a document to start with; the scan is drawn in its WebView.
writeFileSync(blank, imagePdf(Buffer.alloc(4, 255), 2, 2, false));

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
  console.log(`OCR languages: ${langs.map((l) => l.tag).join(", ") || "none"}`);

  // 1. Draw the scan: A4 at 200 dpi, colour, turned 2°, yellowed and unevenly lit
  const { w, h, b64 } = await main.evaluate((lines) => {
    const w = 1654, h = 2339;
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true });
    const light = g.createLinearGradient(0, 0, w, h);
    light.addColorStop(0, "#efe7cf"); light.addColorStop(1, "#cfc6ad");
    g.fillStyle = light; g.fillRect(0, 0, w, h);
    g.save();
    g.translate(w / 2, h / 2); g.rotate(2 * Math.PI / 180); g.translate(-w / 2, -h / 2);
    g.fillStyle = "#24221f";
    lines.forEach((line, i) => {
      g.font = i === 0 ? "bold 52px 'Times New Roman'" : "36px Arial";
      g.fillText(line, 160, 300 + i * 90 + (i > 0 ? 40 : 0));
    });
    // A red stamp, filled, and its border
    g.fillStyle = "rgba(200, 30, 40, 0.85)";
    g.beginPath(); g.arc(1250, 1350, 120, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#fff"; g.font = "bold 40px Arial"; g.fillText("PAYÉ", 1195, 1365);
    g.restore();
    // Specks, and the scanner's dark edge on the left
    let seed = 11;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    g.fillStyle = "#333";
    for (let i = 0; i < 400; i++) g.fillRect(rnd() * w, 1300 + rnd() * (h - 1400), 2 + rnd() * 3, 2 + rnd() * 3);
    g.fillStyle = "#1a1a1a"; g.fillRect(0, 0, 28, h);
    const rgba = g.getImageData(0, 0, w, h).data;
    const rgb = new Uint8Array(w * h * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      const n = ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16) % 13 - 6;
      rgb[j] = Math.max(0, Math.min(255, rgba[i] + n));
      rgb[j + 1] = Math.max(0, Math.min(255, rgba[i + 1] + n));
      rgb[j + 2] = Math.max(0, Math.min(255, rgba[i + 2] + n));
    }
    let s = "";
    for (let i = 0; i < rgb.length; i += 0x8000) s += String.fromCharCode(...rgb.subarray(i, i + 0x8000));
    return { w, h, b64: btoa(s) };
  }, LINES);
  writeFileSync(scan, imagePdf(Buffer.from(b64, "base64"), w, h));
  const original = readFileSync(scan);

  // 2. Open it, then Scan › Clean up the scan: a preview, colours kept
  await launch(scan);
  await waitFor(() => main.$$eval(".tab", (t) => t.length === 2));
  await waitFor(() => main.$$eval(".panes > .viewer-scroll:not([hidden]) .page-canvas", (cs) => cs.some((c) => c.width > 0)), 15000);
  await main.click('.rail [data-tool="scan"]');
  await main.click("#scan-clean-btn");
  const p0 = Date.now();
  const previewed = await waitFor(() => main.$eval("#clean-after-img", (i) => i.complete && i.naturalWidth > 0), 30000);
  check(previewed, `the clean sheet shows the cleaned page next to the scan (${((Date.now() - p0) / 1000).toFixed(1)} s)`);
  check(await main.$eval('input[name="clean-mode"][value="color"]', (e) => e.checked), "colours are kept by default");
  await shot(main, "app-clean-preview.png");

  // 3. Clean up: Save As, answered with Enter (the name the app suggests), then the new file opens
  await main.click("#clean-run-btn");
  await sleep(2500);
  execSync(`powershell -NoProfile -Command "$w = New-Object -ComObject WScript.Shell; if ($w.AppActivate(${pids[0]})) { Start-Sleep -Milliseconds 400; $w.SendKeys('{ENTER}') }"`, { stdio: "ignore" });
  const t0 = Date.now();
  const opened = await waitFor(() => main.$$eval(".tab .tab-name", (es) => es.map((e) => e.textContent).find((n) => /\((cleaned|nettoyé)\)\.pdf$/.test(n))), 120000);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const made = readdirSync(dir).find((f) => /\((cleaned|nettoyé)\)\.pdf$/.test(f));
  const suggested = made ? join(dir, made) : null;
  check(!!opened, `the cleaned copy opens in a new tab in ${secs} s (${opened})`);
  check(suggested && suggested.startsWith(dir) && /\((cleaned|nettoyé)\)\.pdf$/.test(suggested), `Save As suggests a new file next to the original (${suggested})`);
  check(Buffer.compare(readFileSync(scan), original) === 0, "the original file is untouched");
  const out = suggested ? readFileSync(suggested) : Buffer.alloc(0);
  check(out.indexOf("CCITTFaxDecode") >= 0 && out.indexOf("ImageMask") >= 0, "the new file holds the text as a black-and-white mask (G4)");
  check(out.indexOf("PdfRiderBg") >= 0 && out.indexOf("DCTDecode") >= 0, "and the red stamp in a JPEG under it");
  check(out.length > 0 && out.length < original.length, `without the old scan: ${(out.length / 1024).toFixed(0)} KB, original ${(original.length / 1024).toFixed(0)} KB`);
  check(!(await main.$$eval(".tab", (ts) => ts.some((t) => t.classList.contains("dirty")))), "no tab is marked modified");

  // 4. The cleaned page: white paper, the stamp still red, the text read again
  const look = await main.evaluate(() => {
    const c = [...document.querySelectorAll(".panes > .viewer-scroll:not([hidden]) .page-canvas")].find((x) => x.width > 0);
    const g = c.getContext("2d");
    const px = (fx, fy) => [...g.getImageData(Math.round(c.width * fx), Math.round(c.height * fy), 1, 1).data].slice(0, 3);
    return { paperTop: px(0.5, 0.95), paperBottomRight: px(0.9, 0.97), edge: px(0.005, 0.5), stamp: px(1250 / 1654, 1330 / 2339) };
  });
  const white = (p) => p.every((v) => v >= 235);
  check(white(look.paperTop) && white(look.paperBottomRight), `the paper is white (${look.paperTop} / ${look.paperBottomRight})`);
  check(white(look.edge), `the scanner's dark edge is gone (${look.edge})`);
  check(look.stamp[0] > 150 && look.stamp[1] < 110 && look.stamp[2] < 110, `the red stamp is kept, in red (${look.stamp})`);
  if (langs.length) {
    const read = await waitFor(() => main.$eval(".panes > .viewer-scroll:not([hidden]) .page-text-layer", (e) => e.textContent).then((s) => (s && s.length > 40 ? s : null)).catch(() => null), 15000);
    const found = WORDS.filter((x) => read?.includes(x));
    check(found.length / WORDS.length >= 0.85, `the text read again is selectable (${found.length}/${WORDS.length} words found)`);
    const missing = WORDS.filter((x) => !read?.includes(x));
    if (missing.length) console.log(`  not found: ${missing.join(" | ")}`);
  } else {
    console.log("SKIP text checks: no OCR language installed in Windows");
  }
  await shot(main, "app-clean-done.png");
  await main.click(".tab >> nth=1");
  await sleep(800);
  await shot(main, "app-clean-original.png");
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
