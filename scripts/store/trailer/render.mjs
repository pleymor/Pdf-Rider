#!/usr/bin/env node
// Renders the trailer's frames (1920 × 1080, JPEG) and its thumbnail (PNG)
// from the clips of record.mjs, following edit.mjs: the app's window on the
// background of the Store screenshots, the caption above it, the mouse
// pointer drawn from the recorded moves and clicks, crossfades between
// scenes. Drawn in a canvas by Chrome (Windows fonts: Segoe UI) with the
// app's display font, Bricolage Grotesque, like ../screenshots/compose.mjs.
//
//   node scripts/store/trailer/render.mjs <clips-dir> <out-dir> <en|fr>
//
// Writes <out-dir>/<lang>/frames/NNNNN.jpg and <out-dir>/<lang>/thumbnail.png.
// Env: BROWSER_CHANNEL (default "chrome").
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { CAPTIONS, FPS, SCENES, THUMBNAIL_AT, XFADE } from "./edit.mjs";

const [clipsDir, outRoot, lang = "en"] = process.argv.slice(2);
if (!clipsDir || !outRoot) { console.error("usage: render.mjs <clips-dir> <out-dir> <en|fr>"); process.exit(2); }
const out = join(outRoot, lang);
const framesDir = join(out, "frames");
rmSync(framesDir, { recursive: true, force: true });
mkdirSync(framesDir, { recursive: true });

// Resolve each scene against its clip: clip times, speed, start on the timeline
const clips = {};
const clipOf = (name) => (clips[name] ??= JSON.parse(readFileSync(join(clipsDir, lang, name, "clip.json"), "utf8")));
function at(clip, spec) {
  const m = /^([a-z]+)([+-][\d.]+)?$/.exec(spec);
  const ev = clip.events.find((e) => e.mark === m[1]);
  if (!ev) throw new Error(`clip ${clip.name}: no mark "${m[1]}"`);
  return ev.t + Number(m[2] || 0);
}
let t = 0;
const timeline = SCENES.map((s) => {
  const c = clipOf(s.clip);
  const from = at(c, s.from), to = at(c, s.to);
  let switchAt = null;
  if (s.bgSwitch) {
    const th = at(c, "theme");
    const click = c.events.find((e) => e.t > th && e.click);
    switchAt = (click ? click.t : th) + 0.08;
  }
  const scene = { ...s, start: t, from, to, speed: (to - from) / s.dur, switchAt, base: pathToFileURL(join(clipsDir, lang, s.clip)).href + "/" };
  t += s.dur;
  return scene;
});
const total = t;
console.log(`${lang}: ${SCENES.length} scenes, ${total.toFixed(2)} s, ${Math.round(total * FPS)} frames`);
for (const s of timeline) console.log(`  ${s.start.toFixed(2).padStart(6)}  ${s.clip.padEnd(10)} ${s.dur.toFixed(1)} s  ×${s.speed.toFixed(2)}  ${s.bg}${s.bgSwitch ? "→" + s.bgSwitch : ""}`);
const dark = timeline.reduce((a, s) => a + (s.bgSwitch ? s.dur / 2 : s.bg === "dark" ? s.dur : 0), 0);
console.log(`  dark ${dark.toFixed(1)} s, light ${(total - dark).toFixed(1)} s`);

const font = pathToFileURL(resolve("public/fonts/bricolage-grotesque-latin.woff2")).href;
const fontExt = pathToFileURL(resolve("public/fonts/bricolage-grotesque-latin-ext.woff2")).href;
const data = {
  timeline: timeline.map((s) => ({ ...s, frames: clipOf(s.clip).frames, events: clipOf(s.clip).events.filter((e) => !e.mark) })),
  captions: CAPTIONS[lang], fps: FPS, xfade: XFADE, font, fontExt,
};

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "chrome", headless: true, args: ["--allow-file-access-from-files"] });
try {
  const tab = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = join(out, "render.html");
  writeFileSync(page, `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face { font-family: Bricolage; src: url(${font}) format("woff2"); font-weight: 200 800; unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-206F, U+20AC, U+2122; }
@font-face { font-family: Bricolage; src: url(${fontExt}) format("woff2"); font-weight: 200 800; unicode-range: U+0100-024F, U+1E00-1EFF, U+2020, U+20A0-20AB, U+20AD-20CF, U+2C60-2C7F, U+A720-A7FF; }
html, body { margin: 0; background: #000; }</style></head><body><canvas id="c" width="1920" height="1080"></canvas>
<span style="font: 800 20px Bricolage; position: absolute; opacity: 0">Aé</span></body></html>`);
  await tab.goto(pathToFileURL(page).href);
  await tab.evaluate(() => document.fonts.ready);
  await tab.evaluate(async () => { await document.fonts.load('800 72px Bricolage'); await document.fonts.load('800 72px Bricolage', "é"); });
  await tab.evaluate(setup, data);
  const n = Math.round(total * FPS);
  const started = Date.now();
  for (let i = 0; i < n; i++) {
    const jpg = await tab.evaluate((i) => window.renderFrame(i / window.R.fps, "image/jpeg"), i);
    writeFileSync(join(framesDir, `${String(i).padStart(5, "0")}.jpg`), Buffer.from(jpg, "base64"));
    if (i % 150 === 0) console.log(`  frame ${i}/${n} (${((Date.now() - started) / 1000).toFixed(0)} s)`);
  }
  const png = await tab.evaluate((t) => window.renderFrame(t, "image/png"), Math.min(THUMBNAIL_AT, total - 0.05));
  writeFileSync(join(out, "thumbnail.png"), Buffer.from(png, "base64"));
  console.log(`${framesDir}: ${n} frames; ${join(out, "thumbnail.png")}`);
} finally {
  await browser.close();
}

/** Runs in the page: defines window.renderFrame(t, type) → base64. */
function setup(R) {
  window.R = R;
  const W = 1920, H = 1080, WIN = { x: 320, y: 232, w: 1280, h: 800 };
  const main = document.getElementById("c");
  const off = [0, 1].map(() => Object.assign(document.createElement("canvas"), { width: W, height: H }));
  const cache = new Map();
  async function img(url) {
    if (cache.has(url)) return cache.get(url);
    const im = new Image();
    im.src = url;
    await im.decode();
    cache.set(url, im);
    if (cache.size > 40) cache.delete(cache.keys().next().value);
    return im;
  }
  const THEMES = {
    dark: { base: "#17121b", glow: [178, 40, 78], a: [0.42, 0.22], ink: "#f5f1f6", sub: "#cdc4d1", shadow: 0.55, edge: "rgba(255,255,255,.10)" },
    light: { base: "#f6f2f4", glow: [230, 120, 160], a: [0.30, 0.18], ink: "#1c1820", sub: "#4b4452", shadow: 0.22, edge: "rgba(0,0,0,.10)" },
  };
  function background(g, th) {
    const T = THEMES[th];
    g.fillStyle = T.base;
    g.fillRect(0, 0, W, H);
    for (const [cx, cy, r, a] of [[0.08 * W, -0.1 * H, 1000, T.a[0]], [W, 1.1 * H, 760, T.a[1]]]) {
      const grad = g.createRadialGradient(cx, cy, 0, cx, cy, r);
      grad.addColorStop(0, `rgba(${T.glow.join(",")},${a})`);
      grad.addColorStop(0.6, `rgba(${T.glow.join(",")},0)`);
      g.fillStyle = grad;
      g.fillRect(0, 0, W, H);
    }
  }
  function caption(g, key, th, alpha, rise) {
    const [head, sub] = R.captions[key];
    const T = THEMES[th];
    g.save();
    g.globalAlpha = alpha;
    g.textAlign = "center";
    g.textBaseline = "alphabetic";
    g.fillStyle = T.ink;
    g.font = '800 76px Bricolage, "Segoe UI", sans-serif';
    if ("letterSpacing" in g) g.letterSpacing = "-3px";
    g.fillText(head, W / 2, (sub ? 140 : 160) + rise);
    if (sub) {
      if ("letterSpacing" in g) g.letterSpacing = "0px";
      g.fillStyle = T.sub;
      g.font = '300 31px "Segoe UI", sans-serif';
      g.fillText(sub, W / 2, 192 + rise);
    }
    g.restore();
  }
  function cursor(g, x, y, down) {
    g.save();
    g.translate(x, y);
    const s = down ? 0.9 : 1;
    g.scale(s * 1.15, s * 1.15);
    g.beginPath();
    g.moveTo(0, 0); g.lineTo(0, 17); g.lineTo(4.2, 13); g.lineTo(7.2, 19.6); g.lineTo(9.8, 18.4); g.lineTo(6.9, 12); g.lineTo(12.4, 12); g.closePath();
    g.shadowColor = "rgba(0,0,0,.35)"; g.shadowBlur = 4; g.shadowOffsetY = 1;
    g.fillStyle = "#fff"; g.fill();
    g.shadowColor = "transparent";
    g.lineWidth = 1.2; g.strokeStyle = "#111"; g.stroke();
    g.restore();
  }
  /** Pointer state at clip time ct: position, pressed, recent clicks. */
  function pointer(events, ct) {
    let prev = null, next = null, hidden = true, down = false;
    for (const e of events) {
      if (e.t > ct) { if (e.x != null) { next = e; } break; }
      if (e.hide) { hidden = true; continue; }
      if (e.x != null) { prev = e; hidden = false; down = !!e.down && !e.up; }
    }
    if (!prev || hidden) return null;
    let { x, y } = prev;
    if (next && next.t - prev.t < 0.1) { const k = (ct - prev.t) / (next.t - prev.t); x += (next.x - x) * k; y += (next.y - y) * k; }
    const clicks = events.filter((e) => e.click && e.t <= ct && ct - e.t < 0.45).map((e) => ({ x: e.x, y: e.y, age: ct - e.t }));
    return { x, y, down, clicks };
  }
  async function scene(g, s, t) {
    const ct = s.from + Math.max(0, t - s.start) * s.speed;
    const th = s.switchAt != null && ct >= s.switchAt ? s.bgSwitch : s.bg;
    background(g, th);
    if (s.switchAt != null) {
      // the background follows the app over 0.3 s
      const k = (ct - s.switchAt) / (0.3 * s.speed);
      if (k > 0 && k < 1) { g.save(); g.globalAlpha = 1 - k; background(g, s.bg); g.restore(); }
    }
    // the caption rises in, unless the scene before had the same one
    const prevSame = R.timeline.some((x) => Math.abs(x.start + x.dur - s.start) < 0.001 && x.caption === s.caption);
    const k = prevSame ? 1 : Math.min(1, (t - s.start) / 0.45);
    const e = 1 - (1 - k) ** 3;
    caption(g, s.caption, th, e, (1 - e) * 14);
    // the app's window (a smaller frame: the window was made smaller)
    let f = s.frames[0];
    for (const x of s.frames) { if (x.t <= ct) f = x; else break; }
    const im = await img(s.base + f.file);
    // The image is the emulated window (1280 × 800 CSS pixels, smaller when the
    // window was made smaller); in a full-screen slideshow it is the whole
    // screen, with the emulated window at its top left: that part is kept
    const fw = Math.min(im.naturalWidth, WIN.w), fh = Math.min(im.naturalHeight, WIN.h);
    const x0 = WIN.x + (WIN.w - fw) / 2, y0 = WIN.y + (WIN.h - fh) / 2;
    const T = THEMES[th];
    g.save();
    g.shadowColor = `rgba(0,0,0,${T.shadow})`; g.shadowBlur = 80; g.shadowOffsetY = 30;
    g.beginPath(); g.roundRect(x0, y0, fw, fh, 12); g.fillStyle = T.base; g.fill();
    g.restore();
    g.save();
    g.beginPath(); g.roundRect(x0, y0, fw, fh, 12); g.clip();
    g.drawImage(im, 0, 0, fw, fh, x0, y0, fw, fh);
    g.restore();
    g.save(); g.beginPath(); g.roundRect(x0 + 0.5, y0 + 0.5, fw - 1, fh - 1, 12); g.strokeStyle = T.edge; g.lineWidth = 1; g.stroke(); g.restore();
    // the pointer
    const p = pointer(s.events, ct);
    if (p) {
      for (const c of p.clicks) {
        const a = c.age / 0.45;
        g.save();
        g.beginPath(); g.arc(x0 + c.x, y0 + c.y, 8 + 22 * a, 0, Math.PI * 2);
        g.fillStyle = `rgba(232, 72, 110, ${0.35 * (1 - a)})`; g.fill();
        g.restore();
      }
      cursor(g, x0 + p.x, y0 + p.y, p.down);
    }
  }
  window.renderFrame = async (t, type) => {
    let i = R.timeline.findIndex((s) => t >= s.start && t < s.start + s.dur);
    if (i < 0) i = R.timeline.length - 1;
    const s = R.timeline[i];
    const g = main.getContext("2d");
    await scene(g, s, t);
    if (i > 0 && t - s.start < R.xfade) {
      const p = R.timeline[i - 1];
      const o = off[0].getContext("2d");
      await scene(o, p, p.start + p.dur - 0.001);
      g.save(); g.globalAlpha = 1 - (t - s.start) / R.xfade; g.drawImage(off[0], 0, 0); g.restore();
    }
    // a short fade from black at the start
    if (t < 0.3) { g.save(); g.globalAlpha = 1 - t / 0.3; g.fillStyle = "#000"; g.fillRect(0, 0, W, H); g.restore(); }
    return main.toDataURL(type, 0.95).split(",")[1];
  };
}
