#!/usr/bin/env node
// Images and comics on the real app (Windows, WebView2, the Rust backend),
// opened the way Explorer's "Open with" opens them (a second process with the
// file), #69. Checks:
//   - a PNG, a JPEG turned by its EXIF orientation, a GIF, a BMP and a WebP
//     each open in their own tab, one page drawn;
//   - a CBZ opens with one page per image, in reading order (page2 before
//     page10), the files the system adds left out;
//   - zoom, rotate and the slideshow work; rotating does not ask to save;
//   - Annotate and Compress say the file is open for reading only, with a
//     "Save as PDF…" button; Save writes "name.pdf" beside the image (the
//     image itself untouched), and the tab then annotates like any PDF;
//   - a damaged image, an empty CBZ and a CBR say why they cannot be opened;
//   - the PDFs made in the temp folder are gone once the tabs close.
// The test images are drawn by the app's own WebView (canvas), the CBZ is
// written here (node:zlib). What happens at each step is printed (OBSERVED
// lines), so a run on an older build records how it behaved.
//
// Run with Windows' node, with a build that embeds the frontend:
//   npm run build && cd src-tauri && cargo build --features tauri/custom-protocol
//   node e2e/formats-app.e2e.mjs <path\to\pdf-rider-portable.exe>
//
// Windows' Save As dialog is answered with Enter (the name the app suggests).
// Only the processes this script started are stopped, by their process id.
// Env: PORT (default 9338), SHOTS (folder for screenshots), NO_DIALOGS (skip
// the step that answers the Save As dialog). Exit code 1 when a
// check fails.
import { spawn, execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync, crc32 } from "node:zlib";
import { chromium } from "playwright-core";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

const exe = process.argv[2];
if (!exe) { console.error("usage: node e2e/formats-app.e2e.mjs <pdf-rider-portable.exe>"); process.exit(2); }
const PORT = Number(process.env.PORT || 9338);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` };
let failed = false;
const check = (ok, what) => { if (!ok) failed = true; console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };
const observed = (what) => console.log(`OBSERVED ${what}`);
const shot = (page, name) => process.env.SHOTS ? page.screenshot({ path: join(process.env.SHOTS, name) }) : null;

const dir = mkdtempSync(join(tmpdir(), "pdf-rider-formats-"));
const file = (n) => join(dir, n);

/** A ZIP of [name, bytes] entries (stored, or deflated when `deflate`). */
function zip(entries, deflate = true) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = deflate ? deflateRawSync(content) : content;
    const n = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x800, 6);
    head.writeUInt16LE(deflate ? 8 : 0, 8); head.writeUInt32LE(crc32(content), 14);
    head.writeUInt32LE(data.length, 18); head.writeUInt32LE(content.length, 22); head.writeUInt16LE(n.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(0x800, 8);
    cd.writeUInt16LE(deflate ? 8 : 0, 10); cd.writeUInt32LE(crc32(content), 16);
    cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(content.length, 24); cd.writeUInt16LE(n.length, 28);
    cd.writeUInt32LE(offset, 42);
    parts.push(head, n, data);
    central.push(cd, n);
    offset += head.length + n.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}

/** A JPEG with an EXIF orientation tag after SOI. */
function withOrientation(jpeg, orientation) {
  const tiff = Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0]);
  const app1 = Buffer.concat([Buffer.from("Exif\0\0", "binary"), tiff]);
  const len = Buffer.alloc(2); len.writeUInt16BE(app1.length + 2);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1]), len, app1, jpeg.subarray(2)]);
}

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
function acceptSaveAs() {
  execSync(`powershell -NoProfile -Command "$w = New-Object -ComObject WScript.Shell; for ($i = 0; $i -lt 40; $i++) { if ($w.AppActivate('Enregistrer sous') -or $w.AppActivate('Save As')) { Start-Sleep -Milliseconds 400; $w.SendKeys('{ENTER}'); break }; Start-Sleep -Milliseconds 250 }"`, { stdio: "ignore" });
}
/** The PDFs made from images and comics in the temp folder. */
const convertedCopies = () => readdirSync(tmpdir()).filter((n) => n.startsWith("pdf-rider-unlocked-converted-"));

async function pdfPages(path) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), isEvalSupported: false }).promise;
  const sizes = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const v = (await doc.getPage(i)).getViewport({ scale: 1 });
    sizes.push([Math.round(v.width), Math.round(v.height)]);
  }
  await doc.destroy();
  return sizes;
}

let browser;
try {
  void launch();
  browser = await connect();
  const main = await waitFor(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|^tauri:/.test(p.url())));
  await main.waitForLoadState("domcontentloaded");

  // Test images, drawn by the WebView: a coloured square with a mark in the top-left corner.
  const draw = (type, w, h, label) => main.evaluate(async ([type, w, h, label]) => {
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d");
    g.fillStyle = "#3a7bd5"; g.fillRect(0, 0, w, h);
    g.fillStyle = "#ffffff"; g.fillRect(0, 0, w / 4, h / 4);
    g.fillStyle = "#000000"; g.font = `${Math.round(h / 6)}px sans-serif`; g.fillText(label, w / 3, h / 2);
    const blob = await new Promise((r) => c.toBlob(r, type, 0.9));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, [type, w, h, label]).then((a) => Buffer.from(a));
  const png = await draw("image/png", 400, 300, "PNG");
  const jpeg = await draw("image/jpeg", 400, 200, "JPEG");
  const webp = await draw("image/webp", 300, 300, "WebP");
  writeFileSync(file("photo.png"), png);
  writeFileSync(file("turned.jpg"), withOrientation(jpeg, 6));
  writeFileSync(file("still.webp"), webp);
  // GIF and BMP: tiny files written by hand (1×1 and 2×2 pixels)
  writeFileSync(file("tiny.gif"), Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"));
  const bmp = Buffer.alloc(70);
  bmp.write("BM", 0); bmp.writeUInt32LE(70, 2); bmp.writeUInt32LE(54, 10); bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(2, 18); bmp.writeInt32LE(2, 22); bmp.writeUInt16LE(1, 26); bmp.writeUInt16LE(24, 28);
  bmp.fill(0x80, 54);
  writeFileSync(file("tiny.bmp"), bmp);
  const pages = await Promise.all([1, 2, 3].map((n) => draw("image/jpeg", 200 + n * 40, 300, `P${n}`)));
  writeFileSync(file("comic.cbz"), zip([
    ["Comic/page10.jpg", pages[2]],
    ["Comic/page2.jpg", pages[1]],
    ["Comic/ComicInfo.xml", Buffer.from("<ComicInfo/>")],
    ["__MACOSX/Comic/._page1.jpg", Buffer.from("junk")],
    ["Comic/page1.jpg", pages[0]],
  ]));
  writeFileSync(file("damaged.png"), png.subarray(0, 60));
  writeFileSync(file("empty.cbz"), zip([["readme.txt", Buffer.from("no pages")]]));
  writeFileSync(file("comic.cbr"), Buffer.from("Rar!\x1a\x07\x01\x00rest", "binary"));

  const tabs = () => main.$$eval(".tab .tab-name", (es) => es.map((e) => e.textContent));
  const toasts = () => main.$$eval(".toast", (es) => es.map((e) => e.textContent.trim()));
  const drawn = () => main.$$eval(".panes > .viewer-scroll:not([hidden]) .page-canvas", (cs) => cs.filter((c) => c.width > 0).length);
  const pageCount = () => main.$eval("#page-flag", (e) => e.textContent).catch(() => "");
  async function opened(name, ms = 15000) {
    return waitFor(async () => (await tabs()).includes(name) && (await drawn()) > 0 ? true : null, ms);
  }
  const closeAllToasts = () => main.$$eval(".toast .toast-x", (xs) => xs.forEach((x) => x.click())).catch(() => {});

  // 1. Images: each in its own tab
  for (const name of ["photo.png", "turned.jpg", "still.webp", "tiny.gif", "tiny.bmp"]) {
    void launch(file(name));
    const ok = await opened(name);
    observed(`${name}: tabs [${await tabs()}]; pages drawn ${await drawn()}; ${await pageCount()}; toasts ${JSON.stringify(await toasts())}`);
    check(!!ok, `${name} opens in its own tab, its page drawn`);
  }
  await shot(main, "formats-image.png");

  // The JPEG turned by its EXIF orientation: shown taller than wide
  await main.click(`.tab:has-text("turned.jpg")`).catch(() => {});
  await sleep(800);
  const box = await main.$eval(".panes > .viewer-scroll:not([hidden]) .page-canvas", (c) => [c.clientWidth, c.clientHeight]).catch(() => [0, 0]);
  observed(`turned.jpg page on screen ${box[0]}×${box[1]}`);
  check(box[1] > box[0], "a photo is shown the way its EXIF orientation says (portrait)");

  // 2. Comic: pages in reading order, the system's files left out
  void launch(file("comic.cbz"));
  check(!!(await opened("comic.cbz")), "comic.cbz opens in its own tab");
  await sleep(800);
  observed(`comic.cbz: ${await pageCount()}`);
  check(/\b3\b/.test(await pageCount()), "the comic has one page per image (3)");
  const widths = await main.$$eval(".panes > .viewer-scroll:not([hidden]) .page-wrapper", (es) => es.map((e) => Math.round(e.getBoundingClientRect().width))).catch(() => []);
  observed(`comic page widths ${JSON.stringify(widths)}`);
  check(widths.length === 3 && widths[0] < widths[1] && widths[1] < widths[2], "pages in reading order: page1, page2, page10");
  await shot(main, "formats-comic.png");

  // 3. Reading tools: zoom, rotate (no question on close), slideshow
  await main.keyboard.press("Control+Equal");
  await sleep(400);
  await main.evaluate(() => [...document.querySelectorAll("#context-toolbar button")].find((b) => /rotat|pivot/i.test(b.title))?.click());
  await sleep(600);
  const dirty = await main.$$eval(".tab", (es) => es.some((e) => e.textContent.includes("comic.cbz") && e.classList.contains("dirty")));
  check(!dirty, "rotating the view of a comic is not a change to save");
  await main.keyboard.press("F5");
  await sleep(800);
  const present = await waitFor(async () => (await main.$("#slideshow-modal:not(.hidden)")) ? true : null, 3000);
  observed(`slideshow dialog ${present ? "shown" : "none"}`);
  check(!!present, "the slideshow offers to present the comic");
  await main.keyboard.press("Escape");
  await sleep(400);

  // 4. Tools that write: read-only message with "Save as PDF…"
  await closeAllToasts();
  await main.click(`.tab:has-text("photo.png")`);
  await sleep(500);
  await main.click(".rail-tool[data-tool='annotate']");
  const readOnly = await waitFor(async () => (await toasts()).find((t) => /photo\.png/.test(t) && /PDF/.test(t)) ?? null, 4000);
  observed(`Annotate on photo.png: toasts ${JSON.stringify(await toasts())}`);
  check(!!readOnly, "Annotate on an image says it is open for reading only and offers Save as PDF");
  const annotating = await main.$eval(".rail-tool[data-tool='annotate']", (b) => b.classList.contains("on")).catch(() => false);
  check(!annotating, "annotate mode is not entered on an image");
  await closeAllToasts();
  await main.click(".rail-tool[data-tool='compress']");
  check(!!(await waitFor(async () => (await toasts()).find((t) => /photo\.png/.test(t)) ?? null, 4000)), "Compress on an image says the same");
  const compressOpen = await main.$eval("#compress-modal", (e) => !e.classList.contains("hidden")).catch(() => false);
  check(!compressOpen, "the Compress sheet does not open on an image");

  // Save as PDF from the toast's button: "photo.pdf" beside the image
  // (answers Windows' Save As dialog with keystrokes: NO_DIALOGS=1 skips it
  // when the desktop is in use).
  const imageBefore = readFileSync(file("photo.png"));
  if (process.env.NO_DIALOGS) console.log("SKIP Save as PDF (NO_DIALOGS)");
  else {
  await main.click(".toast .toast-act");
  acceptSaveAs();
  const saved = await waitFor(async () => existsSync(file("photo.pdf")) && statSync(file("photo.pdf")).size > 0 ? true : null, 15000);
  observed(`after Save as PDF: files [${readdirSync(dir)}]; tabs [${await tabs()}]; toasts ${JSON.stringify(await toasts())}`);
  check(!!saved, "Save as PDF writes photo.pdf beside the image");
  check(Buffer.compare(readFileSync(file("photo.png")), imageBefore) === 0, "the image itself is not written");
  if (saved) {
    await sleep(500);
    const sizes = await pdfPages(file("photo.pdf"));
    observed(`photo.pdf pages ${JSON.stringify(sizes)}`);
    check(sizes.length === 1 && sizes[0][0] === 300 && sizes[0][1] === 225, "photo.pdf holds the image as one page, at 96 dpi (300×225 pt)");
    check((await tabs()).includes("photo.pdf"), "the tab now holds photo.pdf");
    await closeAllToasts();
    await main.click(".rail-tool[data-tool='annotate']");
    await sleep(800);
    const blocked = (await toasts()).some((t) => /photo\.pdf/.test(t) && /PDF/.test(t));
    check(!blocked, "once saved as a PDF, Annotate works");
    await main.click(".rail-tool[data-tool='read']").catch(() => {});
  }
  }

  // 5. Files that cannot be opened say why
  for (const [name, why] of [["damaged.png", /damaged|endommagé/i], ["empty.cbz", /no images|aucune image/i], ["comic.cbr", /CBR/]]) {
    await closeAllToasts();
    void launch(file(name));
    const said = await waitFor(async () => (await toasts()).find((t) => t.includes(name)) ?? null, 10000);
    observed(`${name}: tabs [${await tabs()}]; toasts ${JSON.stringify(await toasts())}`);
    check(!!said && why.test(said), `${name} says why it cannot be opened`);
    check(!(await tabs()).includes(name), `${name} leaves no tab behind`);
  }

  // 6. The temp PDFs go with their tabs
  const before = convertedCopies();
  observed(`converted copies while open: ${before.length}`);
  check(before.length > 0, "images and comics are shown from a PDF made in the temp folder");
  for (let i = 0; i < 12 && (await tabs()).length > 0; i++) {
    await main.keyboard.press("Control+w");
    await sleep(400);
  }
  await sleep(1000);
  const left = convertedCopies().filter((n) => before.includes(n));
  observed(`converted copies after closing the tabs: ${left.length}`);
  check(left.length === 0, "the temp PDFs are deleted when their tabs close");
} catch (e) {
  failed = true;
  console.log(`FAIL ${e?.stack ?? e}`);
} finally {
  await browser?.close().catch(() => {});
  for (const pid of pids) { try { process.kill(pid); } catch { /* already gone */ } }
  await sleep(500);
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
