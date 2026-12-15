#!/usr/bin/env node
// Raw screenshots of the real app for the Store listing and the README: the
// app is driven over WebView2's remote debugging port (CDP), as the real-app
// e2e scripts do, at 1280 × 800 CSS pixels and a display scale of 200 %
// (2560 × 1600 images). Documents come from make-docs.mjs; the scanned page is
// drawn here. Everything shown is synthetic.
//
// Run with Windows' node, with a build that embeds the frontend, whose
// tauri.conf.json "identifier" was changed (e.g. com.pdfrider.app.storeshots):
// the single-instance lock is keyed on it, so the capture never hands its
// files to a PDF Rider that is already running, and its settings stay apart.
//   node scripts/store/screenshots/capture.mjs <exe> <docs-dir> <out-dir> <en|fr|de> [scene ...]
//
// Scenes: tabs split annotate sign print ocr clean merge compress slideshow settings.
// Printer names are replaced by a generic one in the Print sheet. Only the
// process this script started is stopped, by its process id.
import { spawn, execSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { chromium } from "playwright-core";

const [exe, docsRoot, outRoot, lang = "en", ...only] = process.argv.slice(2);
if (!exe || !docsRoot || !outRoot) { console.error("usage: capture.mjs <exe> <docs-dir> <out-dir> <en|fr|de> [scene ...]"); process.exit(2); }
const PORT = Number(process.env.PORT || 9352);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), "pdf-rider-shots-"));
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`, WEBVIEW2_USER_DATA_FOLDER: profile };
const docLang = lang === "fr" ? "fr" : "en";
let docs = join(docsRoot, docLang);
const out = join(outRoot, lang);
mkdirSync(out, { recursive: true });

const F = docLang === "fr"
  ? { report: "bilan-2026.pdf", guide: "sentiers.pdf", quote: "devis-031.pdf", minutes: "assemblee.pdf", budget: "budget-2027.pdf", slides: "portes-ouvertes.pdf", scan: "facture-scan.pdf" }
  : { report: "report-2026.pdf", guide: "trail-guide.pdf", quote: "quote-031.pdf", minutes: "minutes.pdf", budget: "budget-2027.pdf", slides: "open-day.pdf", scan: "invoice-scan.pdf" };
const RECORD = { en: "Record!", fr: "Record !", de: "Rekord!" }[lang];
const NOTE = { en: "OK, start in March", fr: "OK, début en mars", de: "OK, Beginn im März" }[lang];
const PRINTER = { en: "Office printer", fr: "Imprimante du bureau", de: "Bürodrucker" }[lang];

/** The scanned invoice: lines drawn into the image (synthetic). */
const SCAN = docLang === "fr" ? {
  head: "Atelier Vélo du Canal", sub: "Réparation et entretien de vélos",
  title: "FACTURE N° 2026-0417", meta: ["Date : 3 décembre 2026", "Client : C. Dubois"],
  rows: [["Révision complète", "1", "65,00"], ["Pneu 700x28 et chambre à air", "2", "58,00"], ["Câbles et gaines de frein", "1", "24,50"], ["Réglage du dérailleur", "1", "15,00"]],
  head3: ["Désignation", "Qté", "Montant"], total: "Total TTC : 162,50 EUR", stamp: "PAYÉ", thanks: "Merci de votre visite !",
} : {
  head: "Canal Street Bike Workshop", sub: "Bicycle repairs and servicing",
  title: "INVOICE No. 2026-0417", meta: ["Date: 3 December 2026", "Customer: C. Dawson"],
  rows: [["Full service", "1", "65.00"], ["Tyre 700x28 and inner tube", "2", "58.00"], ["Brake cables and housing", "1", "24.50"], ["Derailleur adjustment", "1", "15.00"]],
  head3: ["Description", "Qty", "Amount"], total: "Total: 162.50 EUR", stamp: "PAID", thanks: "Thank you for your visit!",
};

/** A one-page PDF drawing an RGB image over the whole A4 page. */
function imagePdf(px, w, h) {
  const data = deflateSync(px);
  const content = Buffer.from("q 595 0 0 842 0 0 cm /Im1 Do Q", "latin1");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>",
    [`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>`, data],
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

const pids = [];
function launch(...args) {
  const child = spawn(exe, args, { env, stdio: "ignore" });
  pids.push(child.pid);
  return new Promise((resolve) => child.on("exit", resolve));
}
async function waitFor(fn, ms = 15000) {
  const t = Date.now();
  let v;
  while (Date.now() - t < ms) { v = await fn().catch(() => null); if (v) return v; await sleep(200); }
  return v;
}

let browser, page;
const shot = async (name) => { await sleep(900); await page.screenshot({ path: join(out, `${name}.png`) }); console.log(`shot ${lang}/${name}.png`); };
const pane = ".panes > .viewer-scroll:not([hidden])";
const tabs = () => page.$$eval(".tab", (els) => els.map((e) => ({ name: e.querySelector(".tab-name").textContent, active: e.classList.contains("active") })));
async function drawn() {
  await waitFor(() => page.$$eval(`${pane} .page-canvas`, (cs) => cs.some((c) => c.width > 0)));
  await sleep(700);
}
async function open(file) {
  const n = (await tabs()).length;
  await launch(join(docs, file));
  await waitFor(async () => (await tabs()).length > n);
  await drawn();
}
async function activate(file) {
  await page.click(`.tab:has(.tab-name:text-is("${file}"))`);
  await drawn();
  await page.click('.rail [data-tool="read"]');
  await sleep(300);
}
async function closeTab(file) {
  await page.click(`.tab:has(.tab-name:text-is("${file}")) .tab-close`).catch(() => page.click(`.tab:has(.tab-name:text-is("${file}"))`, { button: "middle" }));
  await sleep(500);
}
/** Fit buttons of the context bar, by their label in the interface language. */
const FIT = { en: ["Fit to width", "Fit to height"], fr: ["Ajuster \u00e0 la largeur", "Ajuster \u00e0 la hauteur"] }[docLang];
async function fitBy(label) {
  await page.locator(`#context-toolbar button.ib[aria-label="${label}"]:visible`).first().click();
  await sleep(900);
}
const fitHeight = () => fitBy(FIT[1]);
const fitWidth = () => fitBy(FIT[0]);
async function setTheme(theme) {
  const cur = await page.evaluate(() => document.documentElement.dataset.theme || "");
  if (cur === theme) return;
  await page.click('.rail [data-tool="settings"]');
  await page.click(`input[name="settings-theme"][value="${theme}"]`, { force: true });
  await sleep(300);
  await page.click("#settings-close-btn");
  await sleep(500);
}
async function gotoPage(n) {
  const input = page.locator("#context-toolbar input.pill-input:not(.zoom-input)").first();
  await input.fill(String(n));
  await input.press("Enter");
  await page.evaluate(() => document.activeElement?.blur());
  await sleep(900);
}
/** Screen point at fractions (fx, fy) of page n (1-based) of the front pane. */
async function at(n, fx, fy) {
  const r = await page.$$eval(`${pane} .page-canvas`, (cs, i) => { const b = cs[i].getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; }, n - 1);
  return { x: r.x + r.w * fx, y: r.y + r.h * fy };
}
async function drag(a, b, steps = 12) {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps });
  await page.mouse.up();
  await sleep(300);
}
async function closeSheets() {
  await page.keyboard.press("Escape");
  await sleep(500);
}

const scenes = {
  async tabs() {
    for (const f of [F.report, F.guide, F.quote, F.minutes]) await open(f);
    await activate(F.report);
    await gotoPage(2);
    await setTheme("light");
    await shot("tabs-light");
    await setTheme("dark");
    await shot("tabs-dark");
  },
  async split() {
    await setTheme("dark");
    await activate(F.report);
    await gotoPage(2);
    await page.click(`.tab:has(.tab-name:text-is("${F.guide}"))`, { button: "right" });
    const items = page.locator(".tab-menu .menu-item");
    const texts = await items.allTextContents();
    const i = texts.findIndex((t) => /right|droite|rechts/i.test(t));
    await items.nth(i).click();
    await sleep(1500);
    await drawn();
    await shot("split-dark");
    await page.click("#split-close").catch(() => page.keyboard.press("Control+\\"));
    await sleep(600);
    // Fewer tabs from here on, so that each name shows whole
    await closeTab(F.minutes);
    await closeTab(F.guide);
  },
  async annotate() {
    await setTheme("light");
    await activate(F.report);
    await gotoPage(2);
    await page.click('.rail [data-tool="annotate"]');
    await sleep(500);
    const ctx = "#context-toolbar";
    const crimson = async () => { await page.locator(`${ctx} .swatch[data-color="#b3133d"]:visible`).first().click().catch((e) => console.log("swatch:", e.message.split("\n")[0])); };
    await page.click(`${ctx} .seg-btn[data-tool="rect"]`);
    await crimson();
    await drag(await at(2, 0.355, 0.163), await at(2, 0.645, 0.268));
    await page.click(`${ctx} .seg-btn[data-tool="circle"]`);
    await crimson();
    await drag(await at(2, 0.545, 0.318), await at(2, 0.69, 0.405));
    await page.click(`${ctx} .seg-btn[data-tool="text"]`);
    await crimson();
    const size = page.locator(`${ctx} .size-input:visible`).first();
    if (await size.count()) { await size.fill("20"); await size.press("Enter"); }
    const p = await at(2, 0.71, 0.335);
    await page.mouse.click(p.x, p.y);
    await sleep(400);
    await page.keyboard.type(RECORD);
    await page.click(`${ctx} .seg-btn[data-tool="select"]`);
    await page.mouse.click((await at(2, 0.2, 0.9)).x, (await at(2, 0.2, 0.9)).y);
    await shot("annotate-light");
  },
  async sign() {
    await setTheme("dark");
    await activate(F.quote);
    await fitHeight();
    await page.click('.rail [data-tool="sign"]');
    await sleep(700);
    const pad = await page.$eval("#signature-canvas", (c) => { const b = c.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
    // A made-up signature: a looped capital, a run of arches, an underline
    const P = (fx, fy) => ({ x: pad.x + pad.w * fx, y: pad.y + pad.h * fy });
    const bez = (p0, p1, p2, p3, n) => Array.from({ length: n }, (_, k) => {
      const t = k / (n - 1), u = 1 - t;
      const c = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      return P(c[0] * p0[0] + c[1] * p1[0] + c[2] * p2[0] + c[3] * p3[0], c[0] * p0[1] + c[1] * p1[1] + c[2] * p2[1] + c[3] * p3[1]);
    });
    const strokes = [
      // a tall loop, then arches that shrink, then a quick underline
      [...bez([0.1, 0.82], [0.3, 0.02], [0.02, 0.0], [0.19, 0.74], 50),
        ...Array.from({ length: 110 }, (_, k) => { const t = k / 109; return P(0.19 + 0.6 * t, 0.74 - 0.3 * Math.abs(Math.sin(t * Math.PI * 4)) * (1 - 0.45 * t) - 0.04 * t); }),
        ...bez([0.79, 0.66], [0.84, 0.56], [0.88, 0.5], [0.93, 0.47], 14)],
      bez([0.14, 0.86], [0.4, 0.78], [0.62, 0.8], [0.86, 0.88], 40),
    ];
    for (const s of strokes) {
      await page.mouse.move(s[0].x, s[0].y);
      await page.mouse.down();
      for (const q of s.slice(1)) await page.mouse.move(q.x, q.y);
      await page.mouse.up();
      await sleep(150);
    }
    await shot("sign-dark");
    await page.click("#sig-place-btn");
    await sleep(700);
    const box = await at(1, 0.725, 0.725);
    await page.mouse.move(box.x - 40, box.y - 40, { steps: 5 });
    await page.mouse.move(box.x, box.y, { steps: 5 });
    await page.mouse.click(box.x, box.y);
    await sleep(800);
    await page.keyboard.press("Escape");
    // A note in blue next to the signature box: printed with the page too
    await page.click('.rail [data-tool="annotate"]');
    await sleep(400);
    await page.click('#context-toolbar .seg-btn[data-tool="text"]');
    await page.locator('#context-toolbar .swatch[data-color="#1f6fd1"]:visible').first().click().catch(() => {});
    const size = page.locator("#context-toolbar .size-input:visible").first();
    if (await size.count()) { await size.fill("16"); await size.press("Enter"); }
    const note = await at(1, 0.12, 0.66);
    await page.mouse.click(note.x, note.y);
    await sleep(400);
    await page.keyboard.type(NOTE);
    await page.click('#context-toolbar .seg-btn[data-tool="select"]');
    await page.click('.rail [data-tool="read"]');
    await sleep(500);
    await shot("signed-dark");
  },
  async print() {
    await setTheme("light");
    await activate(F.quote);
    await page.click('.rail [data-tool="print"]');
    await waitFor(() => page.$eval("#print-preview-canvas", (c) => c.width > 0));
    await waitFor(() => page.$eval("#print-printer-select", (s) => s.options.length > 0));
    await sleep(1500);
    await page.evaluate((name) => {
      const sel = document.getElementById("print-printer-select");
      for (const o of sel.options) o.textContent = name;
    }, PRINTER);
    await shot("print-light");
    await page.click("#print-cancel-btn");
    await sleep(500);
  },
  async ocr() {
    await setTheme("light");
    const { w, h, b64 } = await page.evaluate((S) => {
      const w = 1654, h = 2339;
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const g = c.getContext("2d");
      const light = g.createLinearGradient(0, 0, w, h);
      light.addColorStop(0, "#f3ecd8"); light.addColorStop(1, "#ddd3b8");
      g.fillStyle = light; g.fillRect(0, 0, w, h);
      g.save();
      g.translate(w / 2, h / 2); g.rotate(1.2 * Math.PI / 180); g.translate(-w / 2, -h / 2);
      g.fillStyle = "#2a2622";
      g.beginPath(); g.arc(210, 250, 56, 0, Math.PI * 2); g.lineWidth = 10; g.strokeStyle = "#2a2622"; g.stroke();
      g.beginPath(); g.arc(210, 250, 20, 0, Math.PI * 2); g.fill();
      g.font = "bold 58px Georgia"; g.fillText(S.head, 300, 250);
      g.font = "34px Arial"; g.fillText(S.sub, 300, 300);
      g.font = "bold 50px Arial"; g.fillText(S.title, 160, 500);
      g.font = "38px Arial"; S.meta.forEach((m, i) => g.fillText(m, 160, 580 + i * 58));
      let y = 820;
      g.font = "bold 36px Arial";
      g.fillText(S.head3[0], 160, y); g.fillText(S.head3[1], 1040, y); g.fillText(S.head3[2], 1260, y);
      g.fillRect(160, y + 24, 1330, 4);
      g.font = "38px Arial";
      for (const r of S.rows) { y += 96; g.fillText(r[0], 160, y); g.fillText(r[1], 1060, y); g.fillText(r[2], 1280, y); }
      g.fillRect(860, y + 50, 630, 4);
      g.font = "bold 44px Arial"; g.fillText(S.total, 880, y + 130);
      g.font = "italic 38px Georgia"; g.fillText(S.thanks, 160, y + 330);
      // A blue rubber stamp, a little crooked
      g.save(); g.translate(1180, y + 420); g.rotate(-0.22);
      g.strokeStyle = "rgba(30, 70, 170, 0.8)"; g.lineWidth = 9; g.strokeRect(-170, -70, 340, 140);
      g.fillStyle = "rgba(30, 70, 170, 0.8)"; g.font = "bold 84px Arial"; g.textAlign = "center"; g.fillText(S.stamp, 0, 30);
      g.restore();
      g.restore();
      let seed = 7;
      const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
      g.fillStyle = "#3a3530";
      for (let i = 0; i < 260; i++) g.fillRect(rnd() * w, 1500 + rnd() * (h - 1600), 2 + rnd() * 3, 2 + rnd() * 3);
      g.fillStyle = "#1c1a18"; g.fillRect(0, 0, 22, h);
      const rgba = g.getImageData(0, 0, w, h).data;
      const rgb = new Uint8Array(w * h * 3);
      for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
        const n = ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16) % 11 - 5;
        rgb[j] = Math.max(0, Math.min(255, rgba[i] + n));
        rgb[j + 1] = Math.max(0, Math.min(255, rgba[i + 1] + n));
        rgb[j + 2] = Math.max(0, Math.min(255, rgba[i + 2] + n));
      }
      let s = "";
      for (let i = 0; i < rgb.length; i += 0x8000) s += String.fromCharCode(...rgb.subarray(i, i + 0x8000));
      return { w, h, b64: btoa(s) };
    }, SCAN);
    writeFileSync(join(scanDir, F.scan), imagePdf(Buffer.from(b64, "base64"), w, h));
    const n = (await tabs()).length;
    await launch(join(scanDir, F.scan));
    await waitFor(async () => (await tabs()).length > n);
    await drawn();
    await page.click('.rail [data-tool="read"]');
    const zoom = page.locator("#context-toolbar input.zoom-input:visible").first();
    await zoom.fill("100");
    await zoom.press("Enter");
    await page.evaluate(() => document.activeElement?.blur());
    await sleep(1200);
    await waitFor(() => page.$eval("#ocr-bar", (e) => !e.hidden && e.dataset.state === "offer"), 20000);
    await shot("ocr-offer-light");
    await page.click("#ocr-bar-run");
    await waitFor(() => page.$eval(`${pane} .page-text-layer`, (e) => (e.textContent || "").length > 40), 60000);
    await sleep(1500);
    // Select the invoice's lines, as a mouse drag would
    await page.evaluate((pane) => {
      const spans = [...document.querySelectorAll(`${pane} .page-text-layer span`)].filter((s) => s.textContent.trim());
      const from = spans.findIndex((s) => /^(INVOICE|FACTURE)/.test(s.textContent));
      const to = spans.findIndex((s) => /^(Total)/.test(s.textContent));
      const r = document.createRange();
      r.setStart(spans[Math.max(0, from)], 0);
      const end = spans[to > 0 ? to : spans.length - 1];
      r.setEnd(end, end.childNodes.length);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    }, pane);
    await shot("ocr-light");
    await page.evaluate(() => getSelection().removeAllRanges());
  },
  async clean() {
    await setTheme("dark");
    await activate(F.scan);
    await page.click('.rail [data-tool="scan"]');
    await sleep(500);
    await page.click("#scan-clean-btn");
    await waitFor(() => page.$eval("#clean-after-img", (i) => i.complete && i.naturalWidth > 0), 60000);
    await shot("clean-dark");
    await closeSheets();
  },
  async merge() {
    await setTheme("dark");
    await activate(F.report);
    await page.click('.rail [data-tool="merge"]');
    await sleep(800);
    const res = await page.evaluate(async ({ paths }) => {
      try {
        await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "tauri://drag-drop", payload: { paths, position: { x: 400, y: 300 } } });
        return "ok";
      } catch (e) { return String(e); }
    }, { paths: [join(docs, F.minutes), join(docs, F.budget)] });
    console.log("drop:", res);
    await waitFor(() => page.$$eval("#merge-list > *", (e) => e.length >= 3), 8000);
    await sleep(2000);
    await shot("merge-dark");
    await page.click("#merge-cancel-btn");
    await sleep(500);
  },
  async compress() {
    await setTheme("light");
    await activate(F.report);
    await gotoPage(1);
    await page.click('.rail [data-tool="compress"]');
    await sleep(1200);
    await shot("compress-light");
    await page.click("#compress-cancel-btn");
    await sleep(500);
  },
  async slideshow() {
    await setTheme("dark");
    await open(F.slides);
    await page.click('.rail [data-tool="present"]');
    await sleep(600);
    await page.click("#slideshow-start-btn");
    await sleep(2500);
    await shot("slideshow-dark");
    await page.keyboard.press("Escape");
    await sleep(1200);
  },
  async settings() {
    if (!(await tabs()).length) await open(F.report);
    await page.click('.rail [data-tool="settings"]');
    await sleep(800);
    await shot("settings-light");
    await page.click("#settings-close-btn");
  },
};

const scanDir = mkdtempSync(join(tmpdir(), "pdf-rider-shots-scan-"));
const docRoot = mkdtempSync(join(tmpdir(), "pdf-rider-shots-docs-"));
try {
  // Copy the documents under their short names (tab titles stay whole)
  // A folder named "Documents": the Merge sheet shows each file's folder
  const docDir = join(docRoot, "Documents");
  mkdirSync(docDir);
  const src = {
    en: { report: "garden-annual-report-2026.pdf", guide: "spring-trail-guide.pdf", quote: "quote-kitchen-renovation.pdf", minutes: "minutes-general-meeting.pdf", budget: "budget-2027.pdf", slides: "open-day-2027.pdf" },
    fr: { report: "rapport-annuel-jardin-2026.pdf", guide: "guide-des-sentiers.pdf", quote: "devis-renovation-cuisine.pdf", minutes: "compte-rendu-assemblee.pdf", budget: "budget-2027.pdf", slides: "portes-ouvertes-2027.pdf" },
  }[docLang];
  for (const k of Object.keys(src)) copyFileSync(join(docs, src[k]), join(docDir, F[k]));
  docs = docDir;

  void launch();
  for (let i = 0; i < 150 && !browser; i++) { try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`); } catch { await sleep(200); } }
  page = await waitFor(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost|^tauri:/.test(p.url())));
  await page.waitForLoadState("domcontentloaded");
  await page.evaluate((language) => localStorage.setItem("pdf-rider-settings", JSON.stringify({ language, theme: "light", ocrLanguage: "" })), lang);
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await sleep(1500);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 2, mobile: false });
  await sleep(800);
  // Merge and Compress before any annotation (no "unsaved changes" note)
  const order = ["tabs", "split", "merge", "compress", "annotate", "sign", "print", "ocr", "clean", "slideshow", "settings"];
  const run = only.length ? only : order.filter((s) => s !== "settings");
  if (!run.includes("tabs") && run.some((s) => ["split", "annotate", "sign", "print", "merge", "compress"].includes(s))) {
    for (const f of [F.report, F.guide, F.quote, F.minutes]) await open(f);
  }
  for (const s of order.filter((x) => run.includes(x))) {
    try { await scenes[s](); } catch (err) { console.error(`scene ${s} failed:`, err.message); await closeSheets().catch(() => {}); }
  }
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  for (const pid of pids) { try { execSync(`taskkill /F /T /PID ${pid}`, { stdio: "ignore" }); } catch { /* gone */ } }
  await sleep(500);
  for (const d of [scanDir, docRoot, profile]) { try { rmSync(d, { recursive: true, force: true, maxRetries: 5 }); } catch { /* still locked by WebView2 */ } }
}
