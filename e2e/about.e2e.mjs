#!/usr/bin/env node
// End-to-end check of Settings › About on the app's real markup and CSS (the
// frame harness, e2e/frame-harness.ts): it shows the author, the version the
// app reports (Tauri's getVersion, answered here with tauri.conf.json's
// version, as the app does) and the release date stamped at build time,
// written in the interface language, in the light and dark themes, from the
// full window down to the minimum window size; its links open the repository
// and the licence in the browser (the open_url command).
//
// Two builds are checked: a release (PDF_RIDER_RELEASE_DATE, as the release
// workflows' PDF_RIDER_RELEASE stamps the build day) and a development build
// (dated by its last commit).
//
//   node e2e/about.e2e.mjs        (or: npm run e2e:about)
//
// Env: CHROMIUM (browser binary; default: playwright-core's), SHOTS (folder
// for screenshots of the section, light and dark). Exit code 1 when a check fails.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const conf = JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8"));
const VERSION = conf.version;
const win = conf.app.windows[0];
const SIZES = [[win.width, win.height], [win.minWidth, win.minHeight]];
const LANGS = (process.env.LANGS || "en,fr,de,ru,ja,zh,ar,hi,ta").split(",");
const REPO = "https://github.com/pleymor/Pdf-Rider";
const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

let failed = false;
const check = (ok, what) => { if (!ok) failed = true; console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };

let commitDay = null;
try { commitDay = execFileSync("git", ["log", "-1", "--format=%cs"], { cwd: root }).toString().trim(); } catch { /* no git */ }

const BUILDS = [
  { name: "release", env: { PDF_RIDER_RELEASE_DATE: "2026-12-01", PDF_RIDER_RELEASE: "" }, date: "2026-12-01",
    expect: { en: "December 1, 2026", fr: "1 décembre 2026", de: "1. Dezember 2026", ja: "2026年12月1日" } },
  { name: "dev", env: { PDF_RIDER_RELEASE_DATE: "", PDF_RIDER_RELEASE: "" }, date: commitDay,
    expect: {} },
];

// Runs in the page: what the About section shows, and whether it fits.
function readAbout() {
  const $ = (id) => document.getElementById(id);
  const row = $("settings-about");
  const scroller = document.getElementById("settings-modal");
  row.scrollIntoView({ block: "end" });
  const vw = document.documentElement.clientWidth;
  const boxes = [...row.querySelectorAll("dt, dd, .about-link, .about-logo")].map((el) => {
    const r = el.getBoundingClientRect();
    return { what: el.id || el.className || el.tagName, left: r.left, right: r.right, w: r.width, h: r.height };
  });
  const rgb = (c) => c.match(/[\d.]+/g).slice(0, 3).map(Number);
  const lum = (c) => {
    const [r, g, b] = rgb(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const bg = getComputedStyle(row).backgroundColor;
  const date = $("settings-release-date");
  return {
    author: $("settings-author").textContent,
    version: $("settings-version").textContent,
    date: date.textContent,
    datetime: date.getAttribute("datetime"),
    labels: [...row.querySelectorAll("dt")].map((d) => d.textContent),
    links: [...row.querySelectorAll(".about-link")].map((a) => ({ text: a.textContent, href: a.href })),
    overflow: row.scrollWidth - row.clientWidth,
    pageOverflow: scroller.scrollWidth - scroller.clientWidth,
    outside: boxes.filter((b) => b.w === 0 || b.h === 0 || b.left < -1 || b.right > vw + 1).map((b) => b.what),
    contrast: {
      text: contrast(getComputedStyle($("settings-version")).color, bg),
      label: contrast(getComputedStyle(row.querySelector("dt")).color, bg),
      link: contrast(getComputedStyle($("settings-about-source")).color, bg),
    },
  };
}

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
try {
  for (const build of BUILDS) {
    Object.assign(process.env, build.env);
    const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5203, strictPort: false }, logLevel: "error" });
    await server.listen();
    const base = server.resolvedUrls.local[0];
    try {
      const page = await browser.newPage({ viewport: { width: win.width, height: win.height } });
      // The app's Tauri bridge: the version the app reports, and the commands it sends.
      await page.addInitScript((version) => {
        window.__invoked = [];
        window.__TAURI_INTERNALS__ = {
          invoke: async (cmd, args) => {
            window.__invoked.push({ cmd, args });
            if (cmd === "plugin:app|version") return version;
            if (cmd === "open_url") return null;
            throw new Error(`${cmd}: not in this check`);
          },
          transformCallback: () => 0,
        };
      }, VERSION);
      // Twice: the first visit can make Vite optimize dependencies and reload the page.
      for (let i = 0; i < 2; i++) {
        await page.goto(`${base}e2e/frame-harness.html`, { waitUntil: "networkidle" });
        await page.waitForFunction(() => window.harness?.ready === true, null, { timeout: 30000 });
      }
      await page.evaluate(() => window.harness.showView("settings"));
      await page.waitForFunction(() => document.getElementById("settings-version")?.textContent !== "", null, { timeout: 10000 });

      for (const theme of ["light", "dark"]) {
        await page.evaluate((t) => window.harness.setTheme(t), theme);
        for (const lang of LANGS) {
          await page.evaluate((l) => window.harness.setAppLang(l), lang);
          const expectedDay = build.date
            ? await page.evaluate(([d, l]) => new Intl.DateTimeFormat(l, { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`)), [build.date, lang])
            : null;
          for (const [w, h] of SIZES) {
            await page.setViewportSize({ width: w, height: h });
            const a = await page.evaluate(readAbout);
            const where = `${build.name} ${theme} ${lang} ${w}×${h}`;
            const problems = [];
            if (a.author !== "Pleymor") problems.push(`author "${a.author}"`);
            if (a.version !== VERSION) problems.push(`version "${a.version}", app reports "${VERSION}"`);
            if (build.date) {
              if (a.datetime !== build.date) problems.push(`datetime "${a.datetime}"`);
              if (!a.date.includes(expectedDay)) problems.push(`date "${a.date}" without "${expectedDay}"`);
              if (build.name === "release" && a.date !== expectedDay) problems.push(`release date "${a.date}"`);
              if (build.expect[lang] && a.date !== build.expect[lang]) problems.push(`date "${a.date}", expected "${build.expect[lang]}"`);
            } else if (!a.date) problems.push("no date and no build label");
            if (a.labels.length !== 3 || a.labels.some((l) => !l.trim())) problems.push(`labels ${JSON.stringify(a.labels)}`);
            if (lang !== "en" && a.labels.includes("Release date")) problems.push("labels not translated");
            if (a.links.map((l) => l.href).join(" ") !== `${REPO} ${REPO}/blob/main/LICENSE`) problems.push(`links ${JSON.stringify(a.links)}`);
            if (a.overflow > 1 || a.pageOverflow > 1) problems.push(`overflows by ${Math.max(a.overflow, a.pageOverflow)} px`);
            if (a.outside.length) problems.push(`outside the window: ${a.outside.join(", ")}`);
            for (const [k, c] of Object.entries(a.contrast)) if (c < 4.5) problems.push(`${k} contrast ${c.toFixed(2)}:1`);
            check(problems.length === 0, `${where}: ${a.version} · ${a.date}${problems.length ? " — " + problems.join("; ") : ""}`);
            if (shots && build.name === "release" && (lang === "en" || lang === "fr")) {
              await page.locator("#settings-about").screenshot({ path: join(shots, `about-${theme}-${lang}-${w}x${h}.png`) });
              await page.screenshot({ path: join(shots, `settings-${theme}-${lang}-${w}x${h}.png`) });
            }
          }
        }
      }

      // The links open the browser through the app (open_url), not the WebView.
      await page.setViewportSize({ width: win.width, height: win.height });
      await page.evaluate(() => { window.__invoked = []; });
      await page.click("#settings-about-source");
      await page.click("#settings-about-license");
      const opened = await page.evaluate(() => window.__invoked.filter((c) => c.cmd === "open_url").map((c) => c.args.url));
      check(JSON.stringify(opened) === JSON.stringify([REPO, `${REPO}/blob/main/LICENSE`]), `${build.name}: links open ${JSON.stringify(opened)}`);
      check(page.url().includes("frame-harness"), `${build.name}: the page stays on the app`);
      await page.close();
    } finally {
      await server.close();
    }
  }
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
