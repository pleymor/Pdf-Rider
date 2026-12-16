#!/usr/bin/env node
// Certificate signatures (#64) in Chromium, with the app's own sheet, bar and
// CSS (see e2e/certsign-harness.ts; Windows is stood in for):
//   - the Sign sheet from the keyboard only: the list of certificates as
//     radio buttons (arrows choose), the "From a file" pane (the .pfx picker,
//     a wrong password said and focused, the right one accepted), the
//     visible and drawn-signature options; Escape cancels;
//   - with no certificate, the sheet says so in a status message;
//   - it fits a small window in English, German and Arabic (right to left):
//     no control outside the window, long certificate names wrap;
//   - the signatures bar: its text in a status region, Details opens the
//     list from the keyboard (aria-expanded), each signature in it;
//   - the signature box drawn for long names and other scripts (Chinese,
//     Arabic, Hindi) keeps its text inside the box.
//
//   node e2e/certsign.e2e.mjs        (or: npm run e2e:certsign)
//
// Env: CHROMIUM (browser binary; default: playwright-core's), SHOTS (folder
// for screenshots of the sheet, the bar and the boxes). Exit code 1 when a
// check fails.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5207, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

let failed = false;
const check = (ok, what) => { if (!ok) failed = true; console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  await page.goto(`${base}e2e/certsign-harness.html`);
  await page.waitForSelector("body[data-ready='1']");
  const focused = () => page.evaluate(() => {
    const a = document.activeElement;
    return a ? { id: a.id, name: a.getAttribute("name"), value: a.value, label: a.closest("label")?.textContent?.trim() ?? a.textContent?.trim() } : null;
  });
  const answer = () => page.evaluate(() => window.harness.answer());
  const open = () => page.evaluate(() => !document.getElementById("certsign-dialog").classList.contains("hidden"));
  const tabTo = async (pred, max = 25) => {
    for (let i = 0; i < max; i++) {
      const f = await focused();
      if (f && pred(f)) return f;
      await page.keyboard.press("Tab");
    }
    return null;
  };

  // 1. The store, from the keyboard
  await page.evaluate(() => window.harness.ask(true));
  await page.waitForFunction(() => document.querySelectorAll("#certsign-list input").length === 2);
  let f = await focused();
  check(f?.name === "certsign-cert", `focus starts on the list of certificates (${JSON.stringify(f)})`);
  await page.keyboard.press("ArrowDown");
  f = await focused();
  check(f?.name === "certsign-cert" && f.value === "B".repeat(40), "ArrowDown moves to the second certificate");
  const chosen = await page.$eval("#certsign-list input:checked", (e) => e.value).catch(() => null);
  check(chosen === "B".repeat(40), "and chooses it");
  if (shots) await page.screenshot({ path: join(shots, "certsign-sheet-store.png") });
  f = await tabTo((x) => x.id === "certsign-drawn");
  check(!!f, "Tab reaches the drawn-signature option");
  await page.keyboard.press("Space");
  f = await tabTo((x) => x.id === "certsign-ok");
  check(!!f, "and the Sign button");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.harness.answer() !== undefined);
  let a = await answer();
  check(a?.source?.kind === "store" && a.source.id === "B".repeat(40) && a.visible === true && a.includeDrawn === true,
    `Enter signs with the chosen certificate, visible, with the drawn signature (${JSON.stringify(a)})`);
  check(!(await open()), "and the sheet closes");
  check((await focused())?.id === "opener", "focus returns to what opened it");

  // 2. A .pfx file, from the keyboard: a wrong password, then the right one
  await page.evaluate(() => window.harness.ask(false));
  await page.waitForFunction(() => document.querySelectorAll("#certsign-list input").length === 2);
  f = await tabTo((x) => x.name === "certsign-source");
  check(!!f, "Tab reaches the source choice");
  await page.keyboard.press(f?.value === "store" ? "ArrowRight" : "Space");
  check(await page.$eval("#certsign-file", (e) => !e.hidden), "an arrow key switches to From a file");
  f = await tabTo((x) => x.id === "certsign-file-btn");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.getElementById("certsign-file-name").textContent === "my certificate.pfx");
  check((await focused())?.id === "certsign-password", "the file chosen, focus goes to its password");
  await page.keyboard.type("wrong");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !document.getElementById("certsign-error").hidden);
  const err = await page.evaluate(() => ({ text: document.getElementById("certsign-error").textContent, role: document.getElementById("certsign-error").getAttribute("role"),
    invalid: document.getElementById("certsign-password").getAttribute("aria-invalid"), focus: document.activeElement.id }));
  check(err.role === "alert" && err.invalid === "true" && err.focus === "certsign-password" && /wrong password/i.test(err.text),
    `a wrong password is said in an alert, the field marked and focused (${JSON.stringify(err)})`);
  if (shots) await page.screenshot({ path: join(shots, "certsign-sheet-file-wrong.png") });
  await page.fill("#certsign-password", "secret");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.harness.answer() !== undefined);
  a = await answer();
  check(a?.source?.kind === "pfx" && a.source.password === "secret" && a.signer === "Grace Hopper" && a.includeDrawn === false,
    `the right password signs with the file's certificate (${JSON.stringify({ ...a, source: { ...a?.source, password: a?.source?.password ? "…" : "" } })})`);
  check(await page.$eval("#certsign-password", (e) => e.value === ""), "the password field is emptied");

  // 3. Escape cancels; no certificate: said in a status message
  await page.evaluate(() => { window.harness.setCerts(true); });
  await page.evaluate(() => { document.querySelector("input[name=certsign-source][value=store]").checked = true; window.harness.ask(false); });
  await page.waitForFunction(() => document.getElementById("certsign-store-status").textContent.length > 0 && !/Looking/.test(document.getElementById("certsign-store-status").textContent));
  const empty = await page.$eval("#certsign-store-status", (e) => ({ text: e.textContent, role: e.getAttribute("role") }));
  check(empty.role === "status" && /No certificate/.test(empty.text), `no certificate is said in a status message (${empty.text})`);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.harness.answer() !== undefined);
  check((await answer()) === null && !(await open()), "Escape cancels");
  await page.evaluate(() => window.harness.setCerts(false));

  // 4. A small window, three languages: every control inside, names wrap
  for (const lang of ["en", "de", "ar"]) {
    await page.setViewportSize({ width: 800, height: 600 });
    await page.evaluate((l) => window.harness.setLang(l), lang);
    await page.evaluate(() => window.harness.ask(true));
    await page.waitForFunction(() => document.querySelectorAll("#certsign-list input").length === 2);
    const out = await page.evaluate(() => {
      const d = document.getElementById("certsign-dialog");
      const bad = [];
      for (const el of d.querySelectorAll("button, input, label, .certsign-cert-name, .certsign-cert-meta")) {
        if (el.closest("[hidden]")) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0) continue;
        if (r.left < -0.5 || r.right > innerWidth + 0.5) bad.push(`${el.id || el.className || el.tagName}: ${Math.round(r.left)}–${Math.round(r.right)}`);
      }
      return { bad, scrollX: d.scrollWidth - d.clientWidth };
    });
    check(out.bad.length === 0 && out.scrollX <= 1, `${lang}: the sheet fits an 800×600 window (${JSON.stringify(out)})`);
    if (shots) await page.screenshot({ path: join(shots, `certsign-sheet-${lang}.png`) });
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => window.harness.answer() !== undefined);
  }
  await page.evaluate(() => window.harness.setLang("en"));
  await page.setViewportSize({ width: 1100, height: 760 });

  // 5. The signatures bar
  await page.evaluate(() => window.harness.showBar([
    { field: "Signature1", signer: "Ada Lovelace", issuer: "Analytical Engines CA", time: "D:20261216120000+01'00'", intact: true, coversWholeFile: false, trusted: true },
    { field: "Signature2", signer: "Grace Hopper", issuer: "Navy CA", time: "D:20261217093000+01'00'", intact: true, coversWholeFile: true, trusted: false },
  ]));
  const barState = await page.evaluate(() => ({ hidden: document.getElementById("sig-bar").hidden, text: document.getElementById("sig-bar-text").textContent,
    role: document.getElementById("sig-bar-text").getAttribute("role"), tone: document.getElementById("sig-bar").dataset.tone }));
  check(!barState.hidden && barState.role === "status" && barState.text === "Signatures in this document: 2" && barState.tone === "warn",
    `the bar counts the signatures in a status region (${JSON.stringify(barState)})`);
  await page.focus("#sig-bar-details");
  await page.keyboard.press("Enter");
  const list = await page.evaluate(() => ({ expanded: document.getElementById("sig-bar-details").getAttribute("aria-expanded"),
    items: [...document.querySelectorAll("#sig-bar-list li")].filter((li) => li.getBoundingClientRect().height > 0).map((li) => li.textContent) }));
  check(list.expanded === "true" && list.items.length === 2 && /changed after/.test(list.items[0]) && /does not trust/.test(list.items[1]),
    `Details opens the list from the keyboard (${JSON.stringify(list)})`);
  if (shots) await page.screenshot({ path: join(shots, "sig-bar.png"), clip: { x: 0, y: 0, width: 1100, height: 200 } });

  // 6. Signature boxes: the text stays inside, in every script
  for (const [name, lang, drawn] of [["Ada Lovelace", "en", false], ["Jean-Baptiste Émile de La Rochefoucauld-Liancourt", "fr", true], ["王小明", "zh", false], ["محمد عبد الله", "ar", true], ["राहुल शर्मा", "hi", false]]) {
    const png = await page.evaluate(([n, l, d]) => window.harness.appearance(n, l, d), [name, lang, drawn]);
    const stats = await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width; c.height = img.height;
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      const data = g.getImageData(0, 0, c.width, c.height).data;
      let ink = 0, edge = 0;
      for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
        const a = data[(y * c.width + x) * 4 + 3];
        if (a > 40) { ink++; if ((x > 8 && x < 20) || (x > c.width - 20 && x < c.width - 8)) edge++; }
      }
      return { w: c.width, h: c.height, ink, edge };
    }, png);
    check(stats.ink > 2000 && stats.edge < 400, `${lang}: the box for "${name}" is drawn, its text inside (${JSON.stringify(stats)})`);
    if (shots) writeFileSync(join(shots, `appearance-${lang}.png`), Buffer.from(png, "base64"));
  }
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
