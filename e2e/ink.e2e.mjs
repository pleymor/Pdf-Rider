#!/usr/bin/env node
// End-to-end check of freehand drawing (the Draw tool) in the real viewer,
// in Chromium (see e2e/ink-harness.ts):
// - with the pen in hand, a mouse drag draws a stroke under the pointer, in
//   PDF space; the next stroke on the page joins the same drawing; each
//   stroke is one undo step;
// - a pen gives its pressure: the line is thinner where it pressed lightly;
// - a finger draws too, and does not scroll the document while it does;
// - strokes stay on the paper when zooming, and are drawn under the pointer
//   on a page turned a quarter (/Rotate 90);
// - the eraser removes the strokes it crosses, and only those;
// - a drawing can be clicked (on its lines), recoloured, made thicker,
//   deleted, and brought back with undo.
//
// With --out DIR, the drawn document and its drawings are written there
// (ink-source.pdf, ink.json) for the Rust writer; --stage saved then opens
// the copies it saved and flattened (ink-saved.pdf, ink-flat.pdf) without
// PDF Rider's overlay, as another reader would, and checks that every
// stroke shows there in its colour. e2e/ink.sh runs both.
//
//   node e2e/ink.e2e.mjs        (or: npm run e2e:ink)
//   e2e/ink.sh [OUT_DIR]        (with the Rust writer; from WSL, CARGO as for e2e/signature.sh)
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
const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5198, strictPort: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const stage = arg("--stage") ?? "draw";
const out = arg("--out") ? resolve(arg("--out")) : undefined;
if (out) mkdirSync(out, { recursive: true });

let failures = 0;
const check = (ok, what) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${what}`);
  if (!ok) failures++;
};


/** Opens the harness (on `pdf`, a local file, when given) at 100 %, page 1 drawn. */
async function open(pdf) {
  const page = await browser.newPage({ viewport: { width: 1300, height: 1300 }, deviceScaleFactor: 1, hasTouch: true });
  page.on("pageerror", (e) => { console.error("page error:", e.message); failures++; });
  let query = "";
  if (pdf) {
    const bytes = readFileSync(pdf);
    await page.route("**/__local.pdf", (r) => r.fulfill({ body: bytes, contentType: "application/pdf" }));
    query = `?pdf=${encodeURIComponent(`${base}__local.pdf`)}`;
  }
  await page.goto(`${base}e2e/ink-harness.html${query}`);
  await page.waitForFunction(() => window.harness?.ready === true, null, { timeout: 30000 });
  await page.evaluate(() => window.harness.viewer.setScale(96 / 72));
  await pageReady(page, 1);
  await page.waitForTimeout(200);
  return page;
}

/** Shows page `n` at the top and waits for it drawn at the current zoom, in place. */
async function goTo(page, n) {
  await page.evaluate((n) => window.harness.viewer.goToPage(n, "instant"), n);
  await pageReady(page, n);
  await settle(page, n);
}

/** Waits until page `n` is drawn at the viewer's scale and stays put over a few frames. */
async function settle(page, n) {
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

function pageReady(page, n) {
  return page.waitForFunction((n) => {
    const w = document.querySelector(`.page-wrapper[data-page="${n}"]`);
    return w?.querySelector(".page-canvas")?.width > 0 && w.querySelector(".page-text-layer span");
  }, n, { timeout: 15000 });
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

/** Window box of page `n`. */
const pageBox = (page, n) => page.evaluate((n) => {
  const r = window.harness.viewer.pageViews[n - 1].wrapper.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}, n);

/** Decodes a PNG screenshot in the page (as selection-metrics.mjs does). */
function decode(page, buf) {
  return page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const ctx = c.getContext("2d");
    ctx.drawImage(bmp, 0, 0);
    return { width: bmp.width, height: bmp.height, data: Array.from(ctx.getImageData(0, 0, bmp.width, bmp.height).data) };
  }, buf.toString("base64"));
}

/** Pixels around window point (x, y), `r` px each way. */
async function around(page, [x, y], r, name) {
  const buf = await page.screenshot({ clip: { x: Math.round(x) - r, y: Math.round(y) - r, width: 2 * r + 1, height: 2 * r + 1 }, animations: "disabled" });
  if (shots && name) writeFileSync(join(shots, `${name}.png`), buf);
  return decode(page, buf);
}

const isBlue = (r, g, b) => b > 100 && b > r + 50 && b > g + 30;
const isCrimson = (r, g, b) => r > 120 && r > g + 60 && r > b + 30;

/** Share of the pixels around (x, y) that pass `colour`. */
async function share(page, pt, colour, r = 3, name) {
  const img = await around(page, pt, r, name);
  let n = 0;
  for (let i = 0; i < img.data.length; i += 4) if (colour(img.data[i], img.data[i + 1], img.data[i + 2])) n++;
  return n / (img.width * img.height);
}

/** Rows of a vertical strip through (x, y) ± r that pass `colour`: the line's thickness there. */
async function thickness(page, [x, y], colour, r = 14) {
  const img = await around(page, [x, y], r);
  let rows = 0;
  for (let row = 0; row < img.height; row++) {
    const k = (row * img.width + r) * 4;
    if (colour(img.data[k], img.data[k + 1], img.data[k + 2])) rows++;
  }
  return rows;
}

/** Columns of a horizontal strip through (x, y) ± r that pass `colour`: a vertical line's thickness there. */
async function thicknessAcross(page, [x, y], colour, r = 14) {
  const img = await around(page, [x, y], r);
  let cols = 0;
  for (let col = 0; col < img.width; col++) {
    const k = (r * img.width + col) * 4;
    if (colour(img.data[k], img.data[k + 1], img.data[k + 2])) cols++;
  }
  return cols;
}

const near = (a, b, tol) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol;
const pt = (s, i) => [s[2 * i], s[2 * i + 1]];
const last = (s) => [s[s.length - 2], s[s.length - 1]];

/** Every stroke of every drawing in the document's store. */
const anns = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.harness.store.getAll())));

async function drag(page, points, steps = 10) {
  await page.mouse.move(...points[0]);
  await page.mouse.down();
  for (const p of points.slice(1)) await page.mouse.move(...p, { steps });
  await page.mouse.up();
  await page.waitForTimeout(80);
}

/** A pen stroke along `points`, its pressure going from `p0` to `p1`, through the DevTools protocol. */
async function penStroke(cdp, page, points, p0, p1) {
  const all = [];
  for (let i = 0; i < points.length - 1; i++) {
    for (let k = 0; k < 12; k++) {
      const t = k / 12;
      all.push([points[i][0] + (points[i + 1][0] - points[i][0]) * t, points[i][1] + (points[i + 1][1] - points[i][1]) * t]);
    }
  }
  all.push(points.at(-1));
  const ev = (type, [x, y], force, extra = {}) => cdp.send("Input.dispatchMouseEvent", {
    type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, pointerType: "pen", force, ...extra,
  });
  await ev("mouseMoved", all[0], 0, { buttons: 0, button: "none" });
  await ev("mousePressed", all[0], p0);
  for (const [i, q] of all.entries()) await ev("mouseMoved", q, p0 + (p1 - p0) * (i / (all.length - 1)));
  await ev("mouseReleased", all.at(-1), 0);
  await page.waitForTimeout(80);
}

/** A finger stroke along `points`, through the DevTools protocol. */
async function touchStroke(cdp, page, points) {
  const all = [];
  for (let i = 0; i < points.length - 1; i++) {
    for (let k = 0; k < 10; k++) {
      const t = k / 10;
      all.push([points[i][0] + (points[i + 1][0] - points[i][0]) * t, points[i][1] + (points[i + 1][1] - points[i][1]) * t]);
    }
  }
  all.push(points.at(-1));
  const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y]) => ({ x, y, id: 1 })) });
  await touch("touchStart", [all[0]]);
  for (const q of all.slice(1)) await touch("touchMove", [q]);
  await touch("touchEnd", []);
  await page.waitForTimeout(80);
}

async function draw() {
  const page = await open();
  const cdp = await page.context().newCDPSession(page);
  const p1 = await pageBox(page, 1);

  // ── 1. A mouse stroke, drawn under the pointer ─────────────────────────────
  await page.evaluate(() => window.harness.setTool("ink"));
  const v = [[p1.left + 200, p1.top + 200], [p1.left + 260, p1.top + 300], [p1.left + 320, p1.top + 200]];
  await drag(page, v);
  let list = await anns(page);
  check(list.length === 1 && list[0].kind === "ink" && list[0].page === 1, `a stroke makes a drawing on page 1 (${list.map((a) => `${a.kind}@${a.page}`).join(", ")})`);
  const d1 = list[0];
  check(d1?.strokes.length === 1 && d1.strokes[0].length >= 6, `one stroke, its points kept (${d1?.strokes[0]?.length / 2} points)`);
  check(!d1?.pressures, "a mouse gives no pressure");
  if (d1) {
    const [a, c] = [await toPdf(page, 1, ...v[0]), await toPdf(page, 1, ...v[2])];
    check(near(pt(d1.strokes[0], 0), a, 1) && near(last(d1.strokes[0]), c, 1),
      `in PDF space, from where the pointer went down to where it went up (${pt(d1.strokes[0], 0).map((n) => n.toFixed(1))} → ${last(d1.strokes[0]).map((n) => n.toFixed(1))})`);
    check(d1.strokeWidth === 2 && d1.color.b === 0x8a, "in the pen's colour and width");
  }
  const mid1 = [(v[0][0] + v[1][0]) / 2, (v[0][1] + v[1][1]) / 2];
  check(await share(page, mid1, isBlue, 2, "stroke-1") > 0.2, "the page shows the stroke under the pointer");

  // ── 2. The next stroke joins the drawing; each stroke is one undo step ────
  await drag(page, [[p1.left + 200, p1.top + 340], [p1.left + 320, p1.top + 340]]);
  list = await anns(page);
  check(list.length === 1 && list[0].strokes.length === 2, `a second stroke joins the same drawing (${list.length} drawing(s), ${list[0]?.strokes.length} strokes)`);
  await page.evaluate(() => window.harness.undo());
  list = await anns(page);
  check(list.length === 1 && list[0].strokes.length === 1, "undo takes back the last stroke only");

  // ── 3. A pen, its pressure rising along the line ──────────────────────────
  const penY = p1.top + 420;
  await penStroke(cdp, page, [[p1.left + 150, penY], [p1.left + 450, penY]], 0.1, 1);
  list = await anns(page);
  const penStrokes = list.flatMap((a) => a.strokes.map((s, i) => ({ s, p: a.pressures?.[i] })));
  // (Strokes of the drawing drawn without pressure count as medium pressure.)
  const pen = penStrokes.find((x) => x.p && new Set(x.p).size > 1);
  check(!!pen, `a pen gives its pressure (${penStrokes.length} strokes, pressures: ${list.map((a) => !!a.pressures).join(", ")})`);
  if (pen) check(pen.p[0] < 0.35 && pen.p.at(-1) > 0.8, `…rising along the line (${pen.p[0].toFixed(2)} → ${pen.p.at(-1).toFixed(2)})`);
  const thin = await thickness(page, [p1.left + 170, penY], isBlue);
  const thick = await thickness(page, [p1.left + 430, penY], isBlue);
  check(thick >= thin + 2, `the line is thicker where the pen pressed harder (${thin} px → ${thick} px)`);

  // ── 4. A finger draws, and does not scroll the document ───────────────────
  const scroller = () => page.evaluate(() => document.getElementById("viewer-scroll").scrollTop);
  const top0 = await scroller();
  const before = (await anns(page)).reduce((n, a) => n + a.strokes.length, 0);
  await touchStroke(cdp, page, [[p1.left + 200, p1.top + 520], [p1.left + 220, p1.top + 640], [p1.left + 330, p1.top + 640]]);
  const afterTouch = (await anns(page)).reduce((n, a) => n + a.strokes.length, 0);
  check(afterTouch === before + 1, `a finger draws a stroke (${before} → ${afterTouch})`);
  check(await scroller() === top0, "…without scrolling the document");

  // ── 5. Zoom: the strokes stay on the paper ─────────────────────────────────
  const first = (await anns(page))[0].strokes[0];
  const midPdf = pt(first, Math.floor(first.length / 4));
  await page.evaluate(() => window.harness.viewer.setScale(2 * 96 / 72));
  await pageReady(page, 1);
  await page.waitForTimeout(300);
  await page.evaluate(() => window.harness.viewer.goToPage(1, "instant"));
  await page.waitForTimeout(200);
  check(await share(page, await toScreen(page, 1, ...midPdf), isBlue, 3, "zoomed") > 0.2, "at 200 %, the stroke is drawn where it is on the paper");
  await page.evaluate(() => window.harness.viewer.setScale(96 / 72));
  await pageReady(page, 1);
  await settle(page, 1);

  // ── 6. A page turned a quarter ─────────────────────────────────────────────
  await goTo(page, 2);
  const p2 = await pageBox(page, 2);
  const h = [[p2.left + 300, p2.top + 300], [p2.left + 600, p2.top + 300]];
  await drag(page, h);
  list = await anns(page);
  const d2 = list.find((a) => a.page === 2);
  check(!!d2 && list.filter((a) => a.page === 2).length === 1, `a stroke on page 2 is a drawing of page 2 (${list.map((a) => `p${a.page}`).join(", ")})`);
  if (d2) {
    const s = d2.strokes[0];
    check(near(await toScreen(page, 2, ...pt(s, 0)), h[0], 1.5) && near(await toScreen(page, 2, ...last(s)), h[1], 1.5),
      "on the turned page, the stroke starts and ends under the pointer");
    check(Math.abs(s[0] - last(s)[0]) < 2 && Math.abs(s[1] - last(s)[1]) > 150,
      `…across the screen is along the page's y axis in PDF space (${pt(s, 0).map((n) => n.toFixed(0))} → ${last(s).map((n) => n.toFixed(0))})`);
    check(await share(page, [450, p2.top + 300], isBlue, 2, "rotated") > 0.2, "…and the page shows it there");
  }

  // ── 7. The eraser removes the strokes it crosses ──────────────────────────
  await goTo(page, 1);
  const q1 = await pageBox(page, 1);
  const total = () => anns(page).then((l) => l.reduce((n, a) => n + a.strokes.length, 0));
  const t0 = await total();
  await page.evaluate(() => window.harness.setTool("eraser"));
  // Across the left arm of the V only.
  await drag(page, [[q1.left + 200, q1.top + 250], [q1.left + 260, q1.top + 250]]);
  check(await total() === t0 - 1, `the eraser removes the stroke it crossed, only it (${t0} → ${await total()} strokes)`);
  check(await share(page, [q1.left + 230, q1.top + 250], isBlue, 2) < 0.05, "…and it is gone from the page");
  await page.evaluate(() => window.harness.undo());
  check(await total() === t0, "undo brings it back");

  // ── 8. Select, recolour, thicken, delete, undo ─────────────────────────────
  await goTo(page, 2);
  await page.evaluate(() => window.harness.setTool("select"));
  const r2 = await pageBox(page, 2);
  // Inside the drawing's box but off its line: nothing.
  await page.mouse.move(r2.left + 450, r2.top + 340);
  await page.mouse.move(r2.left + 451, r2.top + 340);
  await page.mouse.down();
  await page.mouse.up();
  check(await page.evaluate(() => window.harness.selected) === null, "a click beside the line does not select the drawing");
  await page.mouse.move(r2.left + 450, r2.top + 300);
  await page.mouse.move(r2.left + 451, r2.top + 300);
  await page.mouse.down();
  await page.mouse.up();
  check(await page.evaluate(() => window.harness.selected?.kind === "ink"), "a click on its line selects it");
  await page.evaluate(() => window.harness.setStyle(0xb3, 0x13, 0x3d, 4));
  const d2b = (await anns(page)).find((a) => a.page === 2);
  check(d2b?.color.r === 0xb3 && d2b.strokeWidth === 4, "it is recoloured and made thicker");
  check(await share(page, [r2.left + 400, r2.top + 300], isCrimson, 2, "recoloured") > 0.2, "…on the page too");
  await page.keyboard.press("Delete");
  check(!(await anns(page)).some((a) => a.page === 2), "Delete removes it");
  await page.evaluate(() => window.harness.undo());
  check((await anns(page)).some((a) => a.page === 2), "undo brings it back");

  // ── 9. Drawings stay on their page; a nearly flat line is widened, not bent ──────
  await page.evaluate(() => window.harness.setTool("ink"));
  const onP1 = () => anns(page).then((l) => l.filter((a) => a.page === 1));
  const n1 = (await onP1()).length;
  await goTo(page, 1);
  let b1 = await pageBox(page, 1);
  await drag(page, [[b1.left + 500, b1.top + 200], [b1.left + 600, b1.top + 260]]);
  await goTo(page, 2);
  const b2 = await pageBox(page, 2);
  await drag(page, [[b2.left + 300, b2.top + 500], [b2.left + 500, b2.top + 520]]);
  await goTo(page, 1);
  b1 = await pageBox(page, 1);
  // Nearly flat, as a hand draws an underline: 3 px of rise.
  await drag(page, [[b1.left + 200, b1.top + 760], [b1.left + 400, b1.top + 763]]);
  const p1Now = await onP1();
  check(p1Now.length === n1 + 2, `back on page 1 after drawing on page 2, a stroke starts a new drawing (${n1} → ${p1Now.length} drawings on page 1)`);
  const line = p1Now.at(-1);
  const lineAt = (await anns(page)).findIndex((a) => JSON.stringify(a) === JSON.stringify(line));
  if (line) {
    await page.evaluate(() => window.harness.setTool("select"));
    await page.mouse.move(b1.left + 300, b1.top + 760);
    await page.mouse.down();
    await page.mouse.up();
    // Its bottom-right corner handle (the box is drawn 5 px out), dragged
    // sideways; held at its lower half, as the box is too thin to tell it from
    // the right edge's handle higher up.
    const [cx, cy] = await toScreen(page, 1, line.x + line.width, line.y);
    const [cornerX, cornerY] = [cx + 5, cy + 8];
    await drag(page, [[cornerX, cornerY], [cornerX + 100, cornerY]]);
    const widened = (await anns(page))[lineAt];
    check(!!widened && widened.width > line.width + 50, `dragging its corner sideways widens a nearly flat line (${line.width.toFixed(1)} → ${widened?.width.toFixed(1)} pt)`);
    check(!!widened && line.height > 1 && Math.abs(widened.height - line.height) < 0.5 && Math.abs(widened.y - line.y) < 0.5,
      `…without bending or moving it (height ${line.height.toFixed(1)} → ${widened?.height.toFixed(1)} pt, y ${line.y.toFixed(1)} → ${widened?.y.toFixed(1)})`);
  }

  // ── 10. What is drawn while drawing is what is kept; the calligraphy nib ─
  await goTo(page, 1);
  const c1 = await pageBox(page, 1);
  // Nothing selected (a click on an empty spot), so the styles go to the pen.
  await page.evaluate(() => window.harness.setTool("select"));
  await page.mouse.click(c1.left + 700, c1.top + 900);
  check(await page.evaluate(() => window.harness.selected) === null, "a click on an empty spot deselects");
  await page.evaluate(() => { window.harness.setTool("ink"); window.harness.setStyle(0x1e, 0x3a, 0x8a, 2, "round"); });
  const wave = Array.from({ length: 9 }, (_, i) => [c1.left + 520 + i * 25, c1.top + 660 + (i % 2 ? -18 : 18)]);
  await page.mouse.move(...wave[0]);
  await page.mouse.down();
  for (const q of wave.slice(1)) await page.mouse.move(...q, { steps: 8 });
  await page.waitForTimeout(80);
  const box = { x: Math.round(c1.left + 505), y: Math.round(c1.top + 630), width: 240, height: 60 };
  const during = await decode(page, await page.screenshot({ clip: box, animations: "disabled" }));
  await page.mouse.up();
  await page.waitForTimeout(120);
  const after = await decode(page, await page.screenshot({ clip: box, animations: "disabled" }));
  let inked = 0, changed = 0;
  for (let i = 0; i < during.data.length; i += 4) {
    const a = isBlue(during.data[i], during.data[i + 1], during.data[i + 2]), b = isBlue(after.data[i], after.data[i + 1], after.data[i + 2]);
    if (a || b) inked++;
    if (a !== b) changed++;
  }
  check(inked > 200 && changed / inked < 0.01, `the line drawn while the mouse is down is the one kept when it lifts (${changed} of ${inked} inked pixels change)`);

  await page.evaluate(() => window.harness.setStyle(0x1e, 0x3a, 0x8a, 10, "calligraphy"));
  await drag(page, [[c1.left + 520, c1.top + 560], [c1.left + 700, c1.top + 560]]);
  await drag(page, [[c1.left + 750, c1.top + 420], [c1.left + 750, c1.top + 560]]);
  const nibbed = (await anns(page)).filter((a) => a.nib === "calligraphy");
  check(nibbed.length === 1 && nibbed[0].nib === "calligraphy" && nibbed[0].strokes.length === 2,
    `with the calligraphy nib, the strokes make one drawing that keeps its nib (${nibbed.map((a) => `${a.nib ?? "round"}×${a.strokes.length}`).join(", ")})`);
  const flat = await thickness(page, [c1.left + 610, c1.top + 560], isBlue, 20);
  const upright = await thicknessAcross(page, [c1.left + 750, c1.top + 490], isBlue, 20);
  check(upright >= flat + 3, `the nib draws thin along its slant and thick across it (across: ${flat} px, down: ${upright} px)`);
  await page.evaluate(() => window.harness.setStyle(0x1e, 0x3a, 0x8a, 2, "round"));

  // For the Rust writer (stage saved): the document and its drawings.
  if (out) {
    const b64 = await page.evaluate(() => window.harness.pdfBase64);
    writeFileSync(join(out, "ink-source.pdf"), Buffer.from(b64, "base64"));
    writeFileSync(join(out, "ink.json"), JSON.stringify(await anns(page), null, 1));
  }
  await page.close();
}

/** Every stroke of ink.json shows, in its colour, in `file` opened without the overlay. */
async function checkSaved(file) {
  const drawings = JSON.parse(readFileSync(join(out, "ink.json"), "utf8"));
  const page = await open(join(out, file));
  check(await page.evaluate(() => window.harness.store.isEmpty()), `${file}: nothing drawn by PDF Rider's overlay`);
  for (const [k, d] of drawings.entries()) {
    await goTo(page, d.page);
    const { r, g, b } = d.color;
    const looks = (pr, pg, pb) => Math.abs(pr - r) < 60 && Math.abs(pg - g) < 60 && Math.abs(pb - b) < 60;
    for (const [j, s] of d.strokes.entries()) {
      const i = Math.floor(s.length / 4);
      const at = await toScreen(page, d.page, ...pt(s, i));
      const got = await share(page, at, looks, 2, shots ? `${file}-${k}-${j}` : undefined);
      check(got > 0.2, `${file}: stroke ${j + 1} of the drawing on page ${d.page} shows in its colour (${(got * 100).toFixed(0)} % around it)`);
    }
  }
  await page.close();
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
try {
  if (stage === "saved") {
    for (const file of ["ink-saved.pdf", "ink-flat.pdf"]) await checkSaved(file);
  } else {
    await draw();
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(failures ? `${failures} check(s) failed` : "all checks passed");
process.exit(failures ? 1 : 0);
