#!/usr/bin/env node
// Memory held by the viewer's canvases (docs/perf-checkup.md): opens a PDF,
// scrolls through all of it, opens it again twice (as File › Open does), and
// after each step forces a garbage collection and counts the canvases still
// alive and the pixels they hold (CDP Runtime.queryObjects).
//
//   node e2e/perf/leak.e2e.mjs [file.pdf]     (default: text-200p.pdf)
// Env: CHROMIUM, DPR (default 1.5), PROTO (as perf.e2e.mjs).
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { resolve, join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const file = process.argv[2] || join(root, "e2e/out/perf-fixtures/text-200p.pdf");
const bytes = readFileSync(file);
const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5200, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: Number(process.env.DPR || 1.5) });
  if (process.env.PROTO) await page.addInitScript((p) => { globalThis.__PROTO = JSON.parse(p); }, process.env.PROTO);
  await page.route("**/__doc.pdf*", (r) => r.fulfill({ body: bytes, contentType: "application/pdf" }));
  await page.goto(`${base}e2e/perf/perf-harness.html`);
  await page.waitForFunction(() => window.ready === true);
  const cdp = await page.context().newCDPSession(page);
  const live = async () => {
    await cdp.send("HeapProfiler.collectGarbage");
    const { result } = await cdp.send("Runtime.evaluate", { expression: "HTMLCanvasElement.prototype" });
    const { objects } = await cdp.send("Runtime.queryObjects", { prototypeObjectId: result.objectId });
    const r = await cdp.send("Runtime.callFunctionOn", {
      objectId: objects.objectId, returnByValue: true,
      functionDeclaration: "function () { let n = 0, sized = 0, b = 0; for (const c of this) { n++; if (c.width > 0 && c.height > 0 && !(c.width === 300 && c.height === 150)) { sized++; b += c.width * c.height * 4; } } return { n, sized, mib: b / 1048576 }; }",
    });
    const l = await page.evaluate(() => document.querySelectorAll("#viewer-scroll canvas").length);
    return { ...r.result.value, inDom: l };
  };
  const show = (step, v) => console.log(`${step.padEnd(34)} canvases alive ${String(v.n).padStart(5)} (in the page ${String(v.inDom).padStart(5)}), sized ${String(v.sized).padStart(4)}, holding ${v.mib.toFixed(0).padStart(5)} MiB`);
  console.log(`## ${basename(file)}${process.env.PROTO ? ` PROTO=${process.env.PROTO}` : ""}`);
  await page.evaluate((u) => window.perf.open(u), `${base}__doc.pdf?t=0`);
  show("opened", await live());
  await page.evaluate(() => window.perf.scroll(6000, 60000));
  show("scrolled to the end", await live());
  for (let i = 1; i <= 2; i++) {
    await page.evaluate((u) => window.perf.open(u), `${base}__doc.pdf?t=${i}`);
    show(`opened again (#${i})`, await live());
  }
} finally {
  await browser.close();
  await server.close();
}
