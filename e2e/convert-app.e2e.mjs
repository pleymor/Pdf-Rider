#!/usr/bin/env node
// Conversions on the real app (Windows, WebView2, the Rust backend):
//   - Create PDF from images: from the start screen, a JPEG, a PNG and a
//     two-page TIFF are chosen in Windows' Open dialog, ordered in the sheet,
//     Letter landscape; Save As keeps the name the app suggests (the first
//     image's, in its folder). The PDF has 4 Letter landscape pages, the JPEG
//     embedded as it is (DCTDecode), and opens in a tab;
//   - Export pages as images: the new PDF's pages as PNG at 150 dpi in a
//     folder chosen in Windows' folder picker: "<name>-1.png"… 1650×1275 px
//     with 150 dpi recorded; exported again, the app asks before replacing.
// What happens at each step is printed (OBSERVED lines), so a run on an older
// build records how it behaved.
//
// Run with Windows' node, with a build that embeds the frontend:
//   npm run build && cd src-tauri && cargo build --features tauri/custom-protocol
//   node e2e/convert-app.e2e.mjs <path\to\pdf-rider-portable.exe>
//
// Windows' dialogs are answered with keystrokes (French or English Windows):
// the script brings its windows to the front and types into them, so run it
// on a desktop nobody is using.
// Only the processes this script started are stopped, by their process id.
// Env: PORT (default 9338), SHOTS (folder for screenshots). Exit code 1 when a
// check fails.
import { spawn, execSync, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { chromium } from "playwright-core";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

const exe = process.argv[2];
if (!exe) { console.error("usage: node e2e/convert-app.e2e.mjs <pdf-rider-portable.exe>"); process.exit(2); }
const PORT = Number(process.env.PORT || 9338);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` };
let failed = false;
const check = (ok, what) => { if (!ok) failed = true; console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };
const observed = (what) => console.log(`OBSERVED ${what}`);
const shot = (page, name) => process.env.SHOTS ? page.screenshot({ path: join(process.env.SHOTS, name) }) : null;

// ── Test images ───────────────────────────────────────────────────────────────

function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}
/** An RGB PNG, a blue block on white. */
function png(w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h, 255);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) if (x > w / 4 && x < w / 2 && y > h / 4 && y < h / 2) raw.set([30, 60, 200], y * (w * 3 + 1) + 1 + x * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
/** An uncompressed 8-bit gray TIFF, one page per [width, height, gray]. */
function tiff(pages) {
  const parts = [Buffer.from("II*\0\0\0\0\0", "latin1")];
  let offset = 8;
  const ifdAt = [];
  const pixels = pages.map(([w, h, g]) => Buffer.alloc(w * h, g));
  // Pixels first, then the IFDs (each pointing to the next).
  const pixAt = [];
  for (const px of pixels) { pixAt.push(offset); parts.push(px); offset += px.length; if (offset % 2) { parts.push(Buffer.alloc(1)); offset++; } }
  pages.forEach(([w, h], i) => {
    const entries = [[256, 4, w], [257, 4, h], [258, 3, 8], [259, 3, 1], [262, 3, 1], [273, 4, pixAt[i]], [277, 3, 1], [278, 4, h], [279, 4, w * h]];
    const ifd = Buffer.alloc(2 + entries.length * 12 + 4);
    ifd.writeUInt16LE(entries.length, 0);
    entries.forEach(([tag, type, v], k) => {
      const o = 2 + k * 12;
      ifd.writeUInt16LE(tag, o); ifd.writeUInt16LE(type, o + 2); ifd.writeUInt32LE(1, o + 4);
      if (type === 3) ifd.writeUInt16LE(v, o + 8); else ifd.writeUInt32LE(v, o + 8);
    });
    ifdAt.push(offset);
    parts.push(ifd);
    offset += ifd.length;
  });
  const out = Buffer.concat(parts);
  out.writeUInt32LE(ifdAt[0], 4);
  ifdAt.forEach((at, i) => out.writeUInt32LE(ifdAt[i + 1] ?? 0, at + 2 + 9 * 12));
  return out;
}

const dir = mkdtempSync(join(tmpdir(), "pdf-rider-convert-"));
const images = join(dir, "images");
const out = join(dir, "pages");
mkdirSync(images);
mkdirSync(out);
writeFileSync(join(images, "b-diagram.png"), png(400, 300));
writeFileSync(join(images, "c-scans.tif"), tiff([[300, 400, 200], [400, 300, 120]]));

// ── The app ───────────────────────────────────────────────────────────────────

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
  while (Date.now() - t < ms) { v = await fn().catch(() => null); if (v) return v; await sleep(200); }
  return v;
}
const keys = (s) => s.replace(/[+^%~(){}\[\]]/g, "{$&}").replace(/'/g, "''");
/** Sends `seq` to the first window whose title is one of `titles`, once it is there. */
function sendTo(titles, seq) {
  const cond = titles.map((t) => `$w.AppActivate('${t}')`).join(" -or ");
  // No shell: the keys may hold double quotes (several file names).
  const script = `$w = New-Object -ComObject WScript.Shell; for ($i = 0; $i -lt 60; $i++) { if (${cond}) { Start-Sleep -Milliseconds 500; $w.SendKeys('${seq}'); exit 0 }; Start-Sleep -Milliseconds 250 }; exit 1`;
  execFileSync("powershell", ["-NoProfile", "-Command", script.replace(/"/g, '\\"')], { stdio: "ignore" });
}
const OPEN = ["Ouvrir", "Open"];
const SAVE = ["Enregistrer sous", "Save As"];
const FOLDER = ["Sélectionner un dossier", "Select Folder", "Choisir un dossier"];

/** Reads a PDF: page sizes, and whether a JPEG is embedded as it is. */
async function readPdf(path) {
  const bytes = readFileSync(path);
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
  const sizes = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const v = (await doc.getPage(i)).getViewport({ scale: 1 });
    sizes.push([Math.round(v.width), Math.round(v.height)]);
  }
  await doc.destroy();
  return { pages: doc.numPages, sizes, dct: bytes.includes("/DCTDecode") };
}
/** A PNG's size and recorded resolution. */
function pngInfo(path) {
  const b = readFileSync(path);
  let dpi = null;
  for (let i = 8; i + 12 <= b.length;) {
    const len = b.readUInt32BE(i);
    if (b.toString("latin1", i + 4, i + 8) === "pHYs") { dpi = Math.round(b.readUInt32BE(i + 8) * 0.0254); break; }
    i += 12 + len;
  }
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), dpi };
}

let browser;
try {
  void launch();
  browser = await connect();
  const main = await waitFor(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|^tauri:/.test(p.url())));
  await main.waitForLoadState("domcontentloaded");
  await sleep(1500);
  const tabs = () => main.$$eval(".tab .tab-name", (es) => es.map((e) => e.textContent));

  // The JPEG, drawn in the WebView (as a camera would write it: no resolution recorded).
  const jpeg = await main.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 640; c.height = 480;
    const g = c.getContext("2d");
    g.fillStyle = "#f4e2c0"; g.fillRect(0, 0, 640, 480);
    g.fillStyle = "#b03020"; g.beginPath(); g.arc(320, 240, 150, 0, Math.PI * 2); g.fill();
    return c.toDataURL("image/jpeg", 0.9).split(",")[1];
  });
  writeFileSync(join(images, "a-photo.jpg"), Buffer.from(jpeg, "base64"));

  // 1. Create PDF from images, from the start screen
  const button = await main.$("#welcome-images-btn");
  observed(`start screen button: ${button ? await button.textContent() : "none"}`);
  check(!!button, "the start screen has Create PDF from images");
  if (!button) throw new Error("no Create PDF from images on this build");
  await button.click();
  await sleep(500);
  check(await main.$eval("#images-modal", (e) => !e.classList.contains("hidden")), "its sheet opens");

  // Windows' Open dialog: go to the images' folder, then pick the three files.
  await main.click("#images-add-btn");
  await sleep(1500);
  sendTo(OPEN, `${keys(images)}{ENTER}`);
  await sleep(1200);
  sendTo(OPEN, `${keys('"a-photo.jpg" "b-diagram.png" "c-scans.tif"')}{ENTER}`);
  const listed = await waitFor(async () => {
    const r = await main.$$eval("#images-list .merge-row", (rs) => rs.map((r) => ({ name: r.querySelector(".merge-name").textContent, meta: r.querySelector(".merge-meta").textContent })));
    return r.length === 3 && r.every((x) => !x.meta.endsWith("…")) ? r : null;
  }, 15000);
  observed(`listed: ${JSON.stringify(listed)}`);
  check(listed?.length === 3, "the three images chosen are listed");
  check(listed?.find((r) => r.name === "c-scans.tif")?.meta.startsWith("2 "), "the TIFF says it has 2 pages");

  // Order them a, b, c with the Move up buttons.
  for (const [i, name] of ["a-photo.jpg", "b-diagram.png", "c-scans.tif"].entries()) {
    for (let n = 0; n < 3; n++) {
      const names = await main.$$eval("#images-list .merge-name", (es) => es.map((e) => e.textContent));
      const at = names.indexOf(name);
      if (at <= i) break;
      await main.click(`#images-list li:nth-child(${at + 1}) button[data-role="up"]`);
    }
  }
  const ordered = await main.$$eval("#images-list .merge-name", (es) => es.map((e) => e.textContent));
  check(ordered.join(",") === "a-photo.jpg,b-diagram.png,c-scans.tif", `ordered in the sheet (${ordered.join(", ")})`);
  await main.click('label:has(input[name="images-size"][value="letter"])');
  await main.click('label:has(input[name="images-orient"][value="landscape"])');
  await shot(main, "convert-app-images.png");
  await main.click("#images-run-btn");
  sendTo(SAVE, "{ENTER}");
  const pdf = join(images, "a-photo.pdf");
  const made = await waitFor(async () => existsSync(pdf) && readFileSync(pdf).length > 0, 15000);
  check(made, "Save As keeps the name suggested: the first image's, in its folder (a-photo.pdf)");
  if (made) {
    const r = await readPdf(pdf);
    observed(`PDF: ${JSON.stringify(r)}`);
    check(r.pages === 4, `one page per image and per TIFF page: ${r.pages} pages`);
    check(r.sizes.every(([w, h]) => w === 792 && h === 612), `Letter landscape pages (${r.sizes.map((s) => s.join("×")).join(", ")})`);
    check(r.dct, "the JPEG is embedded as it is (DCTDecode)");
  }
  const opened = await waitFor(async () => (await tabs()).includes("a-photo.pdf"), 10000);
  check(opened, `the new PDF opens in a tab (${(await tabs()).join(", ")})`);
  await waitFor(() => main.$$eval(".panes > .viewer-scroll:not([hidden]) .page-canvas", (cs) => cs.some((c) => c.width > 0)), 10000);
  await shot(main, "convert-app-opened.png");

  // 2. Export pages as images, from the File menu
  await main.click("#menu-btn-file");
  const entry = main.locator('.menu-entry[data-event="export-images"]');
  check(await entry.count() === 1, "the File menu has Export pages as images");
  await entry.click();
  await sleep(400);
  await main.click("#export-run-btn");
  sendTo(FOLDER, `${keys(out)}{ENTER}`);
  await sleep(800);
  // Some versions of the picker go into the folder first, then select it.
  if (!(await waitFor(async () => readdirSync(out).length > 0, 3000))) sendTo(FOLDER, "{ENTER}");
  const names = await waitFor(async () => { const n = readdirSync(out).sort(); return n.length >= 4 ? n : null; }, 20000) ?? readdirSync(out);
  observed(`exported: ${names.join(", ")}`);
  check(names.join(",") === "a-photo-1.png,a-photo-2.png,a-photo-3.png,a-photo-4.png", "one PNG per page, named after the document");
  const infos = names.map((n) => pngInfo(join(out, n)));
  observed(`sizes: ${JSON.stringify(infos)}`);
  check(infos.length === 4 && infos.every((i) => i.w === 1650 && i.h === 1275 && i.dpi === 150), "1650×1275 px: Letter landscape at 150 dpi, recorded in each file");

  // 3. Again in the same folder: the app asks before replacing
  const before = readFileSync(join(out, "a-photo-1.png"));
  await main.click("#menu-btn-file");
  await main.locator('.menu-entry[data-event="export-images"]').click();
  await sleep(400);
  await main.click('label:has(input[name="export-range"][value="current"])');
  await main.click('label:has(input[name="export-dpi"][value="96"])');
  await main.click("#export-run-btn");
  sendTo(FOLDER, `${keys(out)}{ENTER}`);
  await sleep(800);
  try { sendTo(["Export pages as images", "Exporter les pages en images"], "{ENTER}"); } catch { /* no question */ }
  const replaced = await waitFor(async () => Buffer.compare(readFileSync(join(out, "a-photo-1.png")), before) !== 0, 10000);
  check(replaced && pngInfo(join(out, "a-photo-1.png")).w === 1056, "asked, the current page is replaced at 96 dpi (1056 px wide)");
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser?.close().catch(() => {});
  for (const pid of pids) { try { execSync(`taskkill /PID ${pid} /T /F`, { stdio: "ignore" }); } catch { /* gone */ } }
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
