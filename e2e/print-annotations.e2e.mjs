#!/usr/bin/env node
// End-to-end check that what is printed carries the document's annotations,
// and that the print preview shows the same thing.
//
// Opens the real PdfViewer in Chromium on the synthetic document of
// e2e/print-annotations-harness.ts, then renders page 1 twice:
//   - as the Print sheet's preview draws it (renderPageForPreview);
//   - as it is sent to the printer (renderPagesForPrint: the JPEG that
//     print_pages hands to GDI);
// and looks, in each, for the ink of every annotation at its place.
//
//   node e2e/print-annotations.e2e.mjs        (or: npm run e2e:print-annotations)
//
// Env: CHROMIUM (browser binary; default: playwright-core's).
// Exit code 1 when an annotation is missing from either rendering.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5199, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];

/**
 * What to look for: a box in PDF points ([x0, y0, x1, y1], origin bottom-left
 * of the 595 × 842 page), the colour of the ink and how many pixels of it
 * (at 2 px per point) make it "there".
 */
const CHECKS = [
  { name: "highlight from another tool", box: [60, 705, 240, 715], ink: "yellow", min: 200 },
  { name: "ink drawing from another tool", box: [310, 706, 490, 714], ink: "green", min: 200 },
  { name: "text field filled in the app", box: [52, 602, 248, 628], ink: "dark", min: 40 },
  { name: "checkbox ticked in the app", box: [301, 601, 319, 619], ink: "dark", min: 40 },
  { name: "PDF Rider rectangle", box: [45, 395, 205, 485], ink: "red", min: 200 },
  { name: "PDF Rider circle", box: [295, 395, 455, 485], ink: "blue", min: 200 },
  { name: "PDF Rider text", box: [45, 290, 400, 380], ink: "magenta", min: 200 },
  { name: "PDF Rider image signature", box: [55, 155, 195, 195], ink: "navy", min: 500 },
  { name: "PDF Rider drawn signature", box: [295, 140, 455, 210], ink: "dark", min: 200 },
];

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
let failed = false;
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 900 }, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => { console.error("page error:", e.message); failed = true; });
  await page.goto(`${base}e2e/print-annotations-harness.html`);
  await page.waitForFunction(() => window.harness?.ready === true, null, { timeout: 30000 });

  const results = await page.evaluate(async (checks) => {
    const viewer = window.harness.viewer;
    const PX_PER_PT = 2;
    const pixels = (canvas) => canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    const preview = await viewer.renderPageForPreview(1, 595 * PX_PER_PT);
    const [jpeg] = await viewer.renderPagesForPrint([1], 72 * PX_PER_PT);
    const img = new Image();
    img.src = `data:image/jpeg;base64,${jpeg}`;
    await img.decode();
    const printed = document.createElement("canvas");
    printed.width = img.naturalWidth; printed.height = img.naturalHeight;
    printed.getContext("2d").drawImage(img, 0, 0);
    const inks = {
      yellow: (r, g, b) => r > 200 && g > 200 && b < 110,
      green: (r, g, b) => g > 100 && r < 90 && b < 90,
      dark: (r, g, b) => r < 110 && g < 110 && b < 110,
      red: (r, g, b) => r > 150 && g < 90 && b < 90,
      blue: (r, g, b) => b > 150 && r < 90 && g < 90,
      magenta: (r, g, b) => r > 140 && b > 140 && g < 100,
      navy: (r, g, b) => b > 110 && r < 90 && g < 100,
    };
    const count = (data, [x0, y0, x1, y1], ink) => {
      let n = 0;
      const test = inks[ink];
      for (let y = Math.round((842 - y1) * PX_PER_PT); y < Math.round((842 - y0) * PX_PER_PT); y++) {
        for (let x = Math.round(x0 * PX_PER_PT); x < Math.round(x1 * PX_PER_PT); x++) {
          const i = (y * data.width + x) * 4;
          if (test(data.data[i], data.data[i + 1], data.data[i + 2])) n++;
        }
      }
      return n;
    };
    const p = pixels(preview), q = pixels(printed);
    return {
      sizes: [`${preview.width}x${preview.height}`, `${printed.width}x${printed.height}`],
      rows: checks.map((c) => ({ ...c, preview: count(p, c.box, c.ink), printed: count(q, c.box, c.ink) })),
    };
  }, CHECKS);

  console.log(`preview ${results.sizes[0]} px, printed ${results.sizes[1]} px`);
  for (const r of results.rows) {
    const ok = r.preview >= r.min && r.printed >= r.min;
    if (!ok) failed = true;
    console.log(`${ok ? "PASS" : "FAIL"} ${r.name}: ${r.ink} pixels in preview ${r.preview}, printed ${r.printed} (need ${r.min})`);
  }

  // The overlay on screen draws PDF Rider's annotations with the same code.
  await page.waitForFunction(() => window.harness.viewer.pageViews[0]?.rendered === true, null, { timeout: 30000 });
  await page.waitForTimeout(300); // image signatures are drawn once decoded
  const onScreen = await page.evaluate(() => {
    const c = document.querySelector(".page-annotation-canvas");
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    const seen = { red: 0, blue: 0, magenta: 0, navy: 0 };
    for (let i = 0; i < d.length; i += 4) {
      const [r, g, b, a] = [d[i], d[i + 1], d[i + 2], d[i + 3]];
      if (a < 200) continue;
      if (r > 150 && g < 90 && b < 90) seen.red++;
      else if (b > 200 && r < 60 && g < 25) seen.blue++;          // rgb(0, 0, 220)
      else if (r > 140 && b > 140 && g < 100) seen.magenta++;
      else if (b > 120 && b < 200 && g > 25 && g < 60) seen.navy++; // rgb(20, 40, 160)
    }
    return seen;
  });
  const screenOk = Object.values(onScreen).every((n) => n > 50);
  if (!screenOk) failed = true;
  console.log(`${screenOk ? "PASS" : "FAIL"} on-screen overlay: ${JSON.stringify(onScreen)}`);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
