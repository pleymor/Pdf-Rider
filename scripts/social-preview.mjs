#!/usr/bin/env node
// GitHub social preview (Settings › Social preview), 1280 × 640: the Store
// super hero art (store/listing/en-us/media/hero/), with the app's name and
// what it is set in the empty band under the art, since the custom preview
// replaces GitHub's own card (which shows the repository name).
// Rendered by Chromium with the app's display font, Bricolage Grotesque.
//
//   node scripts/social-preview.mjs [out]      (default docs/social-preview.png)
//
// Env: CHROMIUM (path to a Chromium executable, optional).
// GitHub's limits: at least 640 × 320, 1280 × 640 advised, under 1 MB.
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const out = resolve(process.argv[2] ?? "docs/social-preview.png");
const url = (p) => pathToFileURL(resolve(p)).href;
const hero = url("store/listing/en-us/media/hero/super-hero-art-16x9-3840x2160.png");
const font = url("public/fonts/bricolage-grotesque-latin.woff2");

const html = `<!DOCTYPE html><meta charset="utf-8"><style>
@font-face { font-family: "Bricolage Grotesque"; src: url("${font}") format("woff2"); font-weight: 200 800; }
html, body { margin: 0; width: 1280px; height: 640px; overflow: hidden; background: #1e1624; }
/* The art scaled to 1280 × 720, moved up so the papers sit in the top half */
.art { position: absolute; left: 0; top: -40px; width: 1280px; height: 720px; }
.text { position: absolute; left: 0; right: 0; bottom: 52px; text-align: center; color: #fff;
  font-family: "Bricolage Grotesque", sans-serif; }
h1 { margin: 0; font-size: 76px; font-weight: 800; letter-spacing: -1.5px; line-height: 1; }
p { margin: 14px 0 0; font-size: 28px; font-weight: 500; color: #f3c6d1; }
</style>
<img class="art" src="${hero}" alt="">
<div class="text"><h1>PDF Rider</h1>
<p>Free, open-source PDF reader for Windows · annotate, sign, merge, compress, OCR</p></div>`;

const work = mkdtempSync(join(tmpdir(), "pdf-rider-social-"));
const page = join(work, "page.html");
writeFileSync(page, html);

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
try {
  const tab = await browser.newPage({ viewport: { width: 1280, height: 640 }, deviceScaleFactor: 1 });
  await tab.goto(pathToFileURL(page).href);
  await tab.evaluate(() => document.fonts.ready);
  await tab.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0));
  if (!(await tab.evaluate(() => document.fonts.check('800 76px "Bricolage Grotesque"')))) throw new Error("display font not loaded");
  await tab.screenshot({ path: out });
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}
const size = statSync(out).size;
console.log(`${out}: 1280 × 640, ${(size / 1024).toFixed(0)} KiB`);
if (size >= 1024 * 1024) { console.error("over GitHub's 1 MB limit"); process.exit(1); }
