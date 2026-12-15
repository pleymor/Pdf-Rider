#!/usr/bin/env node
// End-to-end check that what is placed upright on a rotated page stays
// upright: on screen, in the saved file (another viewer), reopened in the
// app, printed and flattened. See e2e/rotation-harness.ts for the pages and
// the marks, and `npm run e2e:rotation` (e2e/rotation.sh) for the stages:
//
//   node e2e/rotation.e2e.mjs --out DIR --stage place   # place, measure the screen, write place.json
//   (cargo test --lib save_rotated_fixtures -- --ignored) # the Rust writer saves and flattens
//   node e2e/rotation.e2e.mjs --out DIR --stage check   # measure what was saved
//
// Exit code 1 when a mark is missing or not upright somewhere.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : def;
};
const out = resolve(arg("out", join(root, "e2e", "out", "rotation")));
const stage = arg("stage", "place");
mkdirSync(out, { recursive: true });

const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5198, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 1400 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.on("pageerror", (e) => console.error("page error:", e.message));
await page.goto(`${base}e2e/rotation-harness.html`);
await page.waitForFunction(() => window.rotHarness?.ready);

const savePng = (name, dataUrl) => writeFileSync(join(out, name), Buffer.from(dataUrl.split(",")[1], "base64"));
const MARKS = { imageSig: "image signature", vectorSig: "drawn signature", text: "text" };
let failures = 0;
const report = (name, surface, seen) => {
  for (const [k, label] of Object.entries(MARKS)) {
    const s = seen[k];
    const ok = s.found && s.upright;
    if (!ok) failures++;
    console.log(`${name.padEnd(24)} ${surface.padEnd(20)} ${label.padEnd(16)} ${ok ? "upright ✓" : (s.found ? "TURNED ✗" : "MISSING ✗")}  ${s.detail}`);
  }
};

const cases = await page.evaluate(() => window.rotHarness.cases);

if (stage === "place") {
  const placed = [];
  for (const name of cases) {
    const r = await page.evaluate((n) => window.rotHarness.place(n), name);
    // Type the text as the user does: click with the Text tool, type, click away.
    await page.mouse.click(r.textAt[0], r.textAt[1]);
    const editor = page.locator("[contenteditable=true]");
    await editor.waitFor();
    await editor.focus();
    const text = await page.evaluate(() => window.rotHarness.text);
    await page.keyboard.type(text);
    await page.waitForFunction((t) => document.querySelector("[contenteditable=true]")?.textContent === t, text);
    // A click right after the last key is sometimes not taken as "away"
    // by Chromium headless: click again, as a user would.
    for (let tries = 0; ; tries++) {
      await page.mouse.click(r.away[0], r.away[1]);
      try { await page.waitForFunction(() => window.rotHarness.hasText(), null, { timeout: 2000 }); break; }
      catch (e) { if (tries === 2) throw e; }
    }
    const s = await page.evaluate(() => window.rotHarness.screen());
    savePng(`${name}-screen.png`, s.png);
    writeFileSync(join(out, `${name}.pdf`), Buffer.from(r.pdf, "base64"));
    report(name, "on screen", s.seen);
    placed.push({ name, pdf: `${name}.pdf`, rotationDelta: r.viewRotation, annotations: s.annotations });
  }
  writeFileSync(join(out, "place.json"), JSON.stringify({ cases: placed }, null, 2));
} else {
  for (const name of cases) {
    const saved = readFileSync(join(out, `${name}-saved.pdf`)).toString("base64");
    const flat = readFileSync(join(out, `${name}-flat.pdf`)).toString("base64");
    const reloaded = JSON.parse(readFileSync(join(out, `${name}-reloaded.json`), "utf8"));
    const res = await page.evaluate(([s, f, a]) => window.rotHarness.after(s, f, a), [saved, flat, reloaded]);
    for (const [surface, r] of Object.entries(res)) {
      savePng(`${name}-${surface.replace(/[^a-z]+/g, "-")}.png`, r.png);
      report(name, surface, r.seen);
    }
  }
}

console.log(failures ? `\n${failures} mark(s) not upright (evidence in ${out})` : `\nevery mark upright (evidence in ${out})`);
await browser.close();
await server.close();
process.exit(failures ? 1 : 0);
