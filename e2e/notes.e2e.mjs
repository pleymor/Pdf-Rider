#!/usr/bin/env node
// End-to-end check of sticky notes (the Note tool) in the real viewer, in
// Chromium (see e2e/notes-harness.ts):
// - with the Note tool, a click pins a note: its icon's upper-left corner
//   where the page was clicked (in PDF space), its comment open with the
//   focus in it; the tool goes back to Select;
// - the icon is a button named after the comment, which says whether it is
//   open; a click on it, Enter or Escape shows and hides the comment;
// - the icon moves with the mouse and the arrow keys, Delete deletes it, and
//   each of these is undone and redone;
// - on a page turned a quarter (/Rotate 90) the icon is upright under the
//   pointer, and it stays on its spot when zooming;
// - the Note tool pressed from the keyboard pins a note in view, its text box
//   focused, and Shift+Tab reaches its icon.
//
// With --out DIR, the document and its notes are written there
// (notes-source.pdf, notes.json) for the Rust writer; --stage saved then
// opens the copies it saved and flattened (notes-saved.pdf, notes-flat.pdf)
// without PDF Rider's overlay, and checks with pdf.js, as another reader
// would read them, that every note is a standard Text annotation with its
// comment, on its spot, that is not printed. e2e/notes.sh runs both.
//
//   node e2e/notes.e2e.mjs        (or: npm run e2e:notes)
//   e2e/notes.sh [OUT_DIR]        (with the Rust writer; from WSL, CARGO as for e2e/signature.sh)
//
// Env: CHROMIUM (browser binary; default: playwright-core's), SHOTS (folder
// for screenshots).
// Exit code 1 when a check fails.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5199, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const stage = arg("--stage") ?? "place";
const out = arg("--out") ? resolve(arg("--out")) : undefined;
if (out) mkdirSync(out, { recursive: true });

let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${what}`);
  if (!ok) failures++;
};

/** Opens the harness (on `pdf`, a local file, when given) at 100 %, page 1 drawn. */
async function open(pdf) {
  const page = await browser.newPage({ viewport: { width: 1300, height: 1300 }, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => { console.error("page error:", e.message); failures++; });
  let query = "";
  if (pdf) {
    const bytes = readFileSync(pdf);
    await page.route("**/__local.pdf", (r) => r.fulfill({ body: bytes, contentType: "application/pdf" }));
    query = `?pdf=${encodeURIComponent(`${base}__local.pdf`)}`;
  }
  await page.goto(`${base}e2e/notes-harness.html${query}`);
  await page.waitForFunction(() => window.harness?.ready === true, null, { timeout: 30000 });
  await page.evaluate(() => window.harness.viewer.setScale(96 / 72));
  await pageReady(page, 1);
  await page.waitForTimeout(200);
  return page;
}

function pageReady(page, n) {
  return page.waitForFunction((n) => {
    const w = document.querySelector(`.page-wrapper[data-page="${n}"]`);
    return w?.querySelector(".page-canvas")?.width > 0 && w.querySelector(".page-text-layer span");
  }, n, { timeout: 15000 });
}

/** Shows page `n` at the top and waits for it drawn at the current zoom, in place. */
async function goTo(page, n) {
  await page.evaluate((n) => window.harness.viewer.goToPage(n, "instant"), n);
  await pageReady(page, n);
  await page.waitForFunction(async (n) => {
    const v = window.harness.viewer;
    const pv = v.pageViews[n - 1];
    if (!pv?.viewport || Math.abs(pv.viewport.scale - v.scale) > 1e-6) return false;
    const at = () => { const r = pv.wrapper.getBoundingClientRect(); return `${r.left},${r.top},${r.width}`; };
    const first = at();
    for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
    return at() === first;
  }, n, { timeout: 15000, polling: 100 });
  await page.waitForTimeout(150);
}

/** Window point of PDF point (x, y) on page `n`. */
const toScreen = (page, n, x, y) => page.evaluate(([n, x, y]) => {
  const pv = window.harness.viewer.pageViews[n - 1];
  const w = pv.wrapper.getBoundingClientRect();
  const [vx, vy] = pv.viewport.convertToViewportPoint(x, y);
  return [vx + w.left, vy + w.top];
}, [n, x, y]);

/** PDF point of window point (sx, sy) on page `n`. */
const toPdf = (page, n, sx, sy) => page.evaluate(([n, sx, sy]) => {
  const pv = window.harness.viewer.pageViews[n - 1];
  const w = pv.wrapper.getBoundingClientRect();
  return pv.viewport.convertToPdfPoint(sx - w.left, sy - w.top);
}, [n, sx, sy]);

const pageBox = (page, n) => page.evaluate((n) => {
  const r = window.harness.viewer.pageViews[n - 1].wrapper.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}, n);

/** The notes in the document's store. */
const notes = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.harness.store.getAll().filter((a) => a.kind === "note"))));

/** The icons of page `n`, and their comments, as the page shows them. */
const icons = (page, n) => page.evaluate((n) => [...document.querySelectorAll(`.page-wrapper[data-page="${n}"] .note-icon`)].map((b) => {
  const r = b.getBoundingClientRect();
  const popup = b.nextElementSibling;
  return {
    tag: b.tagName, label: b.getAttribute("aria-label"), expanded: b.getAttribute("aria-expanded"),
    left: r.left, top: r.top, width: r.width, height: r.height,
    open: !!popup && !popup.hidden && popup.getBoundingClientRect().width > 0,
    focused: document.activeElement === b,
    textFocused: !!popup && document.activeElement === popup.querySelector("textarea"),
  };
}), n);

const near = (a, b, tol) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;
const iconCenter = (i) => [i.left + i.width / 2, i.top + i.height / 2];

async function drag(page, from, to) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(80);
}

async function place() {
  const page = await open();
  const scale = await page.evaluate(() => window.harness.viewer.scale);

  // ── Placing a note ────────────────────────────────────────────────────────
  const b1 = await pageBox(page, 1);
  await page.evaluate(() => window.harness.setTool("note"));
  const click = [b1.left + 300, b1.top + 200];
  await page.mouse.click(...click);
  await page.waitForTimeout(100);
  let all = await notes(page);
  check(all.length === 1 && all[0].page === 1, `a click with the Note tool pins a note on page 1 (${all.length} note(s))`);
  const corner = await toPdf(page, 1, ...click);
  const n0 = all[0];
  check(!!n0 && near([n0.x, n0.y + n0.height], corner, 0.5),
    `its icon's upper-left corner is where the page was clicked, in PDF space (${n0 && [n0.x, n0.y + n0.height].map((v) => v.toFixed(1))} vs ${corner.map((v) => v.toFixed(1))})`);
  let [ic] = await icons(page, 1);
  check(!!ic && near([ic.left, ic.top], click, 1.5) && Math.abs(ic.width - 20 * scale) < 1,
    `its icon is drawn there, ${20} pt wide (${ic && [ic.left, ic.top, ic.width].map((v) => v.toFixed(1))})`);
  check(!!ic?.open && ic.textFocused, "its comment opens, with the focus in its text box");
  check(await page.evaluate(() => window.harness.viewer.pageViews[0].overlay.currentTool) === "select", "the tool goes back to Select");

  await page.keyboard.type("Check this figure");
  all = await notes(page);
  check(all[0]?.contents === "Check this figure", `the comment is typed in (${JSON.stringify(all[0]?.contents)})`);
  [ic] = await icons(page, 1);
  check(ic?.tag === "BUTTON" && ic.label === "Note: Check this figure" && ic.expanded === "true",
    `its icon is a button named after the comment, said to be open (${ic?.tag}, ${JSON.stringify(ic?.label)}, expanded ${ic?.expanded})`);

  // ── Its header and colour ───────────────────────────────────────────────
  const head = await page.evaluate(() => document.querySelector(".note-popup:not([hidden]) .note-meta")?.textContent ?? "");
  check(/^You · .*\d/.test(head), `its comment is headed by who wrote it and when (${JSON.stringify(head)})`);
  const colorOf = async () => (await notes(page))[0].color;
  const iconColor = () => page.evaluate(() => getComputedStyle(document.querySelector(".note-icon .note-fill")).fill);
  const yellow = await colorOf();
  await page.click(".note-popup:not([hidden]) button[data-note-color]:nth-child(2)");
  await page.waitForTimeout(80);
  const green = await colorOf();
  check(green.g > green.r && green.g > green.b, `a colour button gives the note that colour (${JSON.stringify(green)})`);
  check(await iconColor() === `rgb(${green.r}, ${green.g}, ${green.b})`, `…its icon too (${await iconColor()})`);
  await page.evaluate(() => window.harness.undo());
  await page.waitForTimeout(80);
  check(JSON.stringify(await colorOf()) === JSON.stringify(yellow), "Undo gives its colour back");
  await page.evaluate(() => window.harness.redo());
  await page.waitForTimeout(80);
  check(JSON.stringify(await colorOf()) === JSON.stringify(green), "…and Redo the new one");
  await page.focus(".note-popup:not([hidden]) textarea");

  if (shots) await page.screenshot({ path: join(shots, "note-open.png"), clip: { x: ic.left - 40, y: ic.top - 40, width: 360, height: 220 } });

  // ── Showing and hiding the comment ───────────────────────────────────────
  await page.keyboard.press("Escape");
  [ic] = await icons(page, 1);
  check(!ic.open && ic.focused && ic.expanded === "false", "Escape hides the comment, the focus back on its icon");
  await page.keyboard.press("Enter");
  [ic] = await icons(page, 1);
  check(ic.open && ic.expanded === "true", "Enter on the icon shows it again");
  await page.mouse.click(...iconCenter(ic));
  [ic] = await icons(page, 1);
  check(!ic.open, "a click on the icon hides it");
  await page.mouse.click(...iconCenter(ic));
  [ic] = await icons(page, 1);
  check(ic.open, "…and a click shows it");
  await page.mouse.click(...iconCenter(ic));
  [ic] = await icons(page, 1);
  if (shots) await page.screenshot({ path: join(shots, "note-closed.png"), clip: { x: ic.left - 40, y: ic.top - 40, width: 340, height: 200 } });

  // ── Moving ───────────────────────────────────────────────────────────────
  const before = (await notes(page))[0];
  await drag(page, iconCenter(ic), [iconCenter(ic)[0] + 80, iconCenter(ic)[1] + 40]);
  let moved = (await notes(page))[0];
  check(Math.abs(moved.x - before.x - 80 / scale) < 0.6 && Math.abs(moved.y - before.y + 40 / scale) < 0.6,
    `dragging the icon moves the note with the pointer (by ${(moved.x - before.x).toFixed(1)}, ${(moved.y - before.y).toFixed(1)} pt)`);
  [ic] = await icons(page, 1);
  check(!ic.open, "…without opening it");

  await page.focus(".page-wrapper[data-page=\"1\"] .note-icon");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowUp");
  const keyed = (await notes(page))[0];
  check(Math.abs(keyed.x - moved.x - 3) < 0.01 && Math.abs(keyed.y - moved.y - 10) < 0.01,
    `the arrow keys move it a point at a time, ten with Shift (by ${(keyed.x - moved.x).toFixed(2)}, ${(keyed.y - moved.y).toFixed(2)} pt)`);

  // ── Deleting, undo and redo ──────────────────────────────────────────────
  await page.keyboard.press("Delete");
  check((await notes(page)).length === 0 && (await icons(page, 1)).length === 0, "Delete on the icon deletes the note");
  await page.evaluate(() => window.harness.undo());
  all = await notes(page);
  check(all.length === 1 && all[0].contents === "Check this figure" && Math.abs(all[0].x - keyed.x) < 0.01, "undo brings it back, with its comment, where it was");
  check((await icons(page, 1)).length === 1, "…and its icon");
  await page.evaluate(() => window.harness.redo());
  check((await notes(page)).length === 0, "redo deletes it again");
  // Back through the keys, the drag, the colour, the typing.
  for (let i = 0; i < 6; i++) await page.evaluate(() => window.harness.undo());
  moved = (await notes(page))[0];
  check(!!moved && Math.abs(moved.x - before.x) < 0.01 && Math.abs(moved.y - before.y) < 0.01, "undo takes back the moves, one by one");
  await page.evaluate(() => window.harness.undo());
  check(JSON.stringify((await notes(page))[0]?.color) === JSON.stringify(yellow), "…then the colour");
  await page.evaluate(() => window.harness.undo());
  check((await notes(page))[0]?.contents === "", "…then the typing, in one step");
  await page.evaluate(() => window.harness.undo());
  check((await notes(page)).length === 0, "…then the note");
  while (await page.evaluate(() => window.harness.history.canRedo)) await page.evaluate(() => window.harness.redo());
  all = await notes(page);
  check(all.length === 0, "redo all the way: deleted again");
  await page.evaluate(() => window.harness.undo());
  all = await notes(page);
  check(all.length === 1 && all[0].contents === "Check this figure", "one undo: the note as it was");

  // ── A page turned a quarter ──────────────────────────────────────────────
  await goTo(page, 2);
  const b2 = await pageBox(page, 2);
  await page.evaluate(() => window.harness.setTool("note"));
  const click2 = [b2.left + 260, b2.top + 180];
  await page.mouse.click(...click2);
  await page.waitForTimeout(100);
  await page.keyboard.type("Rotated page");
  await page.keyboard.press("Escape");
  const [ic2] = await icons(page, 2);
  check(!!ic2 && near([ic2.left, ic2.top], click2, 1.5) && Math.abs(ic2.width - ic2.height) < 0.5,
    `on a page turned by /Rotate 90 the icon is upright, under the pointer (${ic2 && [ic2.left, ic2.top].map((v) => v.toFixed(1))} vs ${click2})`);
  const n2 = (await notes(page)).find((a) => a.page === 2);
  const corner2 = await toScreen(page, 2, n2.x, n2.y + n2.height);
  const corner2b = await toScreen(page, 2, n2.x + n2.width, n2.y);
  check(near([Math.min(corner2[0], corner2b[0]), Math.min(corner2[1], corner2b[1])], click2, 1.5), "…on its spot in PDF space");

  // ── Zoom ─────────────────────────────────────────────────────────────────
  await page.evaluate(() => window.harness.viewer.setScale(2 * 96 / 72));
  await goTo(page, 1);
  const n1 = (await notes(page)).find((a) => a.page === 1);
  const [ic1] = await icons(page, 1);
  const at = await toScreen(page, 1, n1.x, n1.y + n1.height);
  check(!!ic1 && near([ic1.left, ic1.top], at, 1.5) && Math.abs(ic1.width - 20 * 2 * 96 / 72) < 1,
    `at 200 % the icon stays on its spot, twice as big (${ic1 && [ic1.left, ic1.top, ic1.width].map((v) => v.toFixed(1))})`);

  // ── From the keyboard ────────────────────────────────────────────────────
  // Page 1 scrolled half out of view, at 200 %: the note goes in view.
  await page.evaluate(() => { const s = document.getElementById("viewer-scroll"); s.scrollTop += 500; });
  await page.waitForTimeout(150);
  const count = (await notes(page)).length;
  await page.evaluate(() => window.harness.placeInView());
  await page.waitForTimeout(100);
  const view = await page.evaluate(() => document.getElementById("viewer-scroll").getBoundingClientRect().toJSON());
  const kb = (await icons(page, 1)).find((i) => i.textFocused);
  check((await notes(page)).length === count + 1 && !!kb, "the Note tool pressed from the keyboard pins a note, its text box focused");
  check(!!kb && kb.left >= view.left && kb.top >= view.top && kb.left + kb.width <= view.right && kb.top + kb.height <= view.bottom,
    `…in view on the current page (${kb && [kb.left, kb.top].map((v) => v.toFixed(0))})`);
  await page.keyboard.type("From the keyboard");
  await page.keyboard.press("Shift+Tab");
  check((await icons(page, 1)).some((i) => i.focused && i.label === "Note: From the keyboard"), "Shift+Tab reaches its icon, named after the comment");

  if (out) {
    const b64 = await page.evaluate(() => window.harness.pdfBase64);
    writeFileSync(join(out, "notes-source.pdf"), Buffer.from(b64, "base64"));
    writeFileSync(join(out, "notes.json"), JSON.stringify(await notes(page), null, 1));
  }
  await page.close();
}

/** Every note of notes.json is a standard Text annotation of `file`, as pdf.js reads it. */
async function checkSaved(file) {
  const saved = JSON.parse(readFileSync(join(out, "notes.json"), "utf8"));
  const page = await open(join(out, file));
  check(await page.evaluate(() => window.harness.store.isEmpty()), `${file}: nothing shown by PDF Rider's overlay`);
  for (const n of saved) {
    const found = (await page.evaluate((p) => window.harness.fileAnnotations(p), n.page)).filter((a) => a.annotationType === 1);
    const a = found.find((a) => a.contentsObj?.str === n.contents);
    check(!!a, `${file}: the note "${n.contents}" on page ${n.page} is a Text annotation with its comment (${found.length} Text annotation(s))`);
    if (!a) continue;
    const [x0, y0, x1, y1] = a.rect;
    check(Math.abs(x0 - n.x) < 0.5 && Math.abs(y1 - (n.y + n.height)) < 0.5 && Math.abs(x1 - x0 - n.width) < 0.5,
      `${file}: …on its spot (${a.rect.map((v) => v.toFixed(1))})`);
    check((a.annotationFlags & 4) === 0, `${file}: …not printed (flags ${a.annotationFlags})`);
    const c = Object.values(a.color ?? {});
    check(c.length === 3 && Math.abs(c[0] - n.color.r) <= 1 && Math.abs(c[1] - n.color.g) <= 1 && Math.abs(c[2] - n.color.b) <= 1,
      `${file}: …in its colour (${c} vs ${[n.color.r, n.color.g, n.color.b]})`);
    check(/^D:\d{14}/.test(a.modificationDate ?? ""), `${file}: …dated (${a.modificationDate})`);
  }
  await page.close();
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
try {
  if (stage === "saved") {
    for (const file of ["notes-saved.pdf", "notes-flat.pdf"]) await checkSaved(file);
  } else {
    await place();
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(failures ? `${failures} check(s) failed` : "all checks passed");
process.exit(failures ? 1 : 0);
