#!/usr/bin/env node
// Store screenshots (1920 × 1080) from the raw captures of capture.mjs: the
// caption of each screenshot, from store/listing/<lang>/listing.json, set as a
// headline and a line under it, above the app's window on a background that
// follows the window's theme. Also writes the README screenshots (1280 × 800,
// the raw captures scaled down) when given a README folder.
//
//   node scripts/store/screenshots/compose.mjs <raw-dir> <listing-dir> [readme-dir]
//
// The headline is the caption's first sentence, with the very short sentences
// that follow it ("Sign it. Done."); the rest goes under it. Rendered by Chrome
// (Windows fonts: Segoe UI) with the app's display font, Bricolage Grotesque.
// Env: BROWSER_CHANNEL (default "chrome").
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const [rawDir, listingDir, readmeDir] = process.argv.slice(2);
if (!rawDir || !listingDir) { console.error("usage: compose.mjs <raw-dir> <listing-dir> [readme-dir]"); process.exit(2); }

const store = JSON.parse(readFileSync(join(listingDir, "store.json"), "utf8"));
/** Raw capture behind each Store screenshot, by its file name in store.json. */
const RAW = {
  "01-sign-dark.png": "sign-dark", "02-ocr-light.png": "ocr-light", "03-clean-dark.png": "clean-dark",
  "04-tabs-light.png": "tabs-light", "05-split-dark.png": "split-dark", "06-annotate-light.png": "annotate-light",
  "07-print-light.png": "print-light", "08-merge-dark.png": "merge-dark", "09-compress-light.png": "compress-light",
  "10-slideshow-dark.png": "slideshow-dark",
};
/** Store languages with their own screenshots, and the language of their raw captures. */
const LANGS = { "en-us": "en", "fr-fr": "fr" };
/** README screenshots: file in docs/screenshots ← raw capture (English). */
const README = {
  "main-page.png": "tabs-dark", "light-theme.png": "tabs-light", "side-by-side.png": "split-dark",
  "annotations.png": "annotate-light", "signature.png": "sign-dark", "ocr.png": "ocr-light", "clean-up.png": "clean-dark",
  "print-preview.png": "print-light", "merge.png": "merge-dark", "compression.png": "compress-light",
};

export function splitCaption(caption) {
  const parts = caption.match(/[^.!?…]+(?:\s?[.!?…]+)(?:\s+|$)|[^.!?…]+$/g)?.map((s) => s.trim()).filter(Boolean) ?? [caption];
  let n = 1;
  while (n < parts.length - 1 && parts[n].split(/\s+/).filter((w) => /\w/u.test(w)).length <= 2) n++;
  return { head: parts.slice(0, n).join(" "), sub: parts.slice(n).join(" ") };
}

const font = pathToFileURL(resolve("public/fonts/bricolage-grotesque-latin.woff2")).href;
const fontExt = pathToFileURL(resolve("public/fonts/bricolage-grotesque-latin-ext.woff2")).href;
const work = mkdtempSync(join(tmpdir(), "pdf-rider-compose-"));
/** Loads HTML from a file, so that file:// images and fonts load. */
async function show(tab, html) {
  const f = join(work, "page.html");
  writeFileSync(f, html);
  await tab.goto(pathToFileURL(f).href);
  await tab.evaluate(() => document.fonts.ready);
  await tab.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0));
}
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function page({ img, head, sub, dark, full }) {
  const bg = dark
    ? "radial-gradient(1200px 700px at 8% -10%, rgba(178, 40, 78, .42), transparent 60%), radial-gradient(900px 600px at 100% 110%, rgba(178, 40, 78, .22), transparent 60%), #17121b"
    : "radial-gradient(1200px 700px at 8% -10%, rgba(230, 120, 160, .30), transparent 60%), radial-gradient(900px 600px at 100% 110%, rgba(230, 120, 160, .18), transparent 60%), #f6f2f4";
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: Bricolage; src: url(${font}) format("woff2"); font-weight: 200 800; unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-206F, U+20AC, U+2122; }
@font-face { font-family: Bricolage; src: url(${fontExt}) format("woff2"); font-weight: 200 800; unicode-range: U+0100-024F, U+1E00-1EFF, U+2020, U+20A0-20AB, U+20AD-20CF, U+2C60-2C7F, U+A720-A7FF; }
html, body { margin: 0; width: 1920px; height: 1080px; overflow: hidden; }
body { background: ${bg}; color: ${dark ? "#f5f1f6" : "#1c1820"}; font-family: "Segoe UI", sans-serif; position: relative; }
h1 { position: absolute; top: 58px; left: 80px; right: 80px; margin: 0; text-align: center; font: 800 86px/1.08 Bricolage, "Segoe UI", sans-serif; letter-spacing: -0.045em; }
p { position: absolute; top: 168px; left: 120px; right: 120px; margin: 0; text-align: center; font: 300 33px/1.3 "Segoe UI", sans-serif; letter-spacing: .005em; color: ${dark ? "#cdc4d1" : "#4b4452"}; }
.win { position: absolute; left: 320px; top: 268px; width: 1280px; height: ${full ? 720 : 800}px; border-radius: 12px; overflow: hidden;
  box-shadow: 0 30px 80px rgba(0,0,0,${dark ? 0.55 : 0.22}), 0 0 0 1px ${dark ? "rgba(255,255,255,.10)" : "rgba(0,0,0,.10)"}; }
.win img { width: 100%; height: 100%; display: block; }
</style></head><body><h1>${esc(head)}</h1>${sub ? `<p>${esc(sub)}</p>` : ""}<div class="win"><img src="${img}"></div></body></html>`;
}

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "chrome", headless: true });
try {
  const tab = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  for (const [lang, rawLang] of Object.entries(LANGS)) {
    const listing = JSON.parse(readFileSync(join(listingDir, lang, "listing.json"), "utf8"));
    for (const [i, rel] of store.media.screenshots.entries()) {
      const name = rel.split("/").pop();
      const raw = join(rawDir, rawLang, `${RAW[name]}.png`);
      if (!RAW[name] || !existsSync(raw)) { console.error(`no raw capture for ${lang}/${name}`); process.exitCode = 1; continue; }
      const { head, sub } = splitCaption(listing.screenshotCaptions[i]);
      const dark = /-dark\.png$/.test(name);
      await show(tab, page({ img: pathToFileURL(raw).href, head, sub, dark, full: /slideshow/.test(name) }));
      const outFile = join(listingDir, lang, "media", rel);
      await tab.screenshot({ path: outFile });
      // The headline must fit on one line, the line under it on one or two
      const fits = await tab.evaluate(() => ({ h: document.querySelector("h1").getBoundingClientRect().height, p: document.querySelector("p")?.getBoundingClientRect().height ?? 0 }));
      if (fits.h > 100 || fits.p > 90) console.warn(`WARN ${lang}/${name}: headline ${fits.h}px, line ${fits.p}px high`);
      console.log(`${outFile}  «${head}» / «${sub}»`);
    }
  }
  if (readmeDir) {
    const small = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 });
    for (const [file, raw] of Object.entries(README)) {
      const src = join(rawDir, "en", `${raw}.png`);
      await show(small, `<html><body style="margin:0"><img src="${pathToFileURL(src).href}" style="width:1280px;height:800px;display:block"></body></html>`);
      await small.screenshot({ path: join(readmeDir, file) });
      console.log(join(readmeDir, file));
    }
    const de = join(rawDir, "de", "settings-light.png");
    if (existsSync(de)) {
      await show(small, `<html><body style="margin:0"><img src="${pathToFileURL(de).href}" style="width:1280px;height:800px;display:block"></body></html>`);
      await small.screenshot({ path: join(readmeDir, "i18n.png") });
      console.log(join(readmeDir, "i18n.png"));
    }
  }
} finally {
  await browser.close();
}
