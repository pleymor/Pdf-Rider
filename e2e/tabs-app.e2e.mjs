#!/usr/bin/env node
// Tabs on the real app (Windows, WebView2): one process, files opened from
// "Explorer" (a second process with the file, as a double-click starts)
// become tabs of the running window, a file is never open twice (other case,
// another path, a hard link, after a rename), a tab moves to a new window and
// back. The app is driven over WebView2's remote debugging port (CDP).
//
// Run with Windows' node, with a build that embeds the frontend:
//   npm run build && cd src-tauri && cargo build --features tauri/custom-protocol
//   node e2e/tabs-app.e2e.mjs <path\to\pdf-rider-portable.exe>
//
// A debug build is enough (and does not touch Explorer's Print verb, which a
// release build of the portable exe re-points to itself). The PDFs are
// synthetic, written to a temporary folder. Nothing is printed. Only the
// processes this script started are stopped, by their process id.
// Env: PORT (default 9334). Exit code 1 when a check fails.
import { spawn, execSync } from "node:child_process";
import { mkdtempSync, writeFileSync, linkSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const exe = process.argv[2];
if (!exe) { console.error("usage: node e2e/tabs-app.e2e.mjs <pdf-rider-portable.exe>"); process.exit(2); }
const PORT = Number(process.env.PORT || 9334);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}` };
let failed = false;
const check = (ok, what) => { if (!ok) failed = true; console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };

function buildPdf(title, pages) {
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const catalog = add(""); const pagesObj = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = [];
  for (let p = 1; p <= pages; p++) {
    const content = `BT /F1 28 Tf 60 760 Td (${title} - page ${p}) Tj ET`;
    const stream = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${stream} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n"; const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const dir = mkdtempSync(join(tmpdir(), "pdf-rider-tabs-"));
const file = (n) => join(dir, `${n}.pdf`);
for (const [i, n] of ["alpha", "beta", "gamma"].entries()) writeFileSync(file(n), buildPdf(n.toUpperCase(), 2 + i));

const pids = [];
/** Starts the exe as Explorer does for a double-click; returns its exit promise. */
function launch(...args) {
  const child = spawn(exe, args, { env, stdio: "ignore" });
  pids.push(child.pid);
  return new Promise((resolve) => child.on("exit", (code) => resolve(code)));
}

async function connect(timeout = 30000) {
  const t = Date.now();
  while (Date.now() - t < timeout) {
    try { return await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`); } catch { await sleep(200); }
  }
  throw new Error("WebView2 debugging port did not come up");
}
/** The app's windows (pages), once loaded. */
async function appPages(browser) {
  const pages = browser.contexts().flatMap((c) => c.pages()).filter((p) => /tauri\.localhost|^tauri:/.test(p.url()));
  for (const p of pages) await p.waitForLoadState("domcontentloaded");
  return pages;
}
const tabsOf = (page) => page.$$eval(".tab", (els) => els.map((e) => ({ name: e.querySelector(".tab-name").textContent, active: e.classList.contains("active"), id: e.dataset.id })));
/**
 * The process's windows as Windows sees them: an open file dialog (class
 * #32770) and whether its main window is hung. With `close`, closes its
 * dialogs as Cancel would.
 */
function windowState(pid, close = false) {
  const script = join(dir, "window-state.ps1");
  writeFileSync(script, [
    "param([uint32]$Id, [switch]$Close)",
    "Add-Type @'",
    "using System; using System.Text; using System.Runtime.InteropServices;",
    "public class D { public delegate bool P(IntPtr h, IntPtr l);",
    "[DllImport(\"user32.dll\")] static extern bool EnumWindows(P p, IntPtr l);",
    "[DllImport(\"user32.dll\")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);",
    "[DllImport(\"user32.dll\")] static extern int GetClassName(IntPtr h, StringBuilder s, int n);",
    "[DllImport(\"user32.dll\")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);",
    "[DllImport(\"user32.dll\")] static extern bool IsHungAppWindow(IntPtr h);",
    "public static string Run(uint id, bool close) { bool dialog = false, hung = false;",
    "  EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); if (p != id) return true;",
    "    var c = new StringBuilder(64); GetClassName(h, c, 64); var k = c.ToString();",
    "    if (k == \"#32770\") { dialog = true; if (close) PostMessage(h, 0x10, IntPtr.Zero, IntPtr.Zero); }",
    "    if (k == \"Tauri Window\" && IsHungAppWindow(h)) hung = true; return true; }, IntPtr.Zero);",
    "  return \"{\\\"dialog\\\":\" + (dialog ? \"true\" : \"false\") + \",\\\"hung\\\":\" + (hung ? \"true\" : \"false\") + \"}\"; } }",
    "'@",
    "[D]::Run($Id, $Close.IsPresent)",
  ].join("\r\n"));
  try {
    const out = execSync(`powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${script}" -Id ${pid}${close ? " -Close" : ""}`, { encoding: "utf8", timeout: 20000, cwd: dir });
    return JSON.parse(out.trim().split(/\r?\n/).pop());
  } catch (err) {
    return { error: String(err.message ?? err).slice(0, 200) };
  }
}

async function waitFor(fn, ms = 8000) {
  const t = Date.now();
  let v;
  while (Date.now() - t < ms) { v = await fn(); if (v) return v; await sleep(150); }
  return v;
}

let browser;
try {
  // 1. First launch with a file: one window, one tab
  void launch(file("alpha"));
  browser = await connect();
  let pages = await waitFor(async () => { const p = await appPages(browser); return p.length ? p : null; });
  const main = pages[0];
  let t = await waitFor(async () => { const x = await tabsOf(main); return x.length === 1 ? x : null; });
  check(t?.length === 1 && t[0].name === "alpha.pdf", `first launch opens the file in a tab (${t?.map((x) => x.name)})`);

  // 2. Second process with another file (double-click in Explorer): a tab in the same window, the process exits
  const exit2 = launch(file("beta"));
  t = await waitFor(async () => { const x = await tabsOf(main); return x.length === 2 ? x : null; });
  const code2 = await Promise.race([exit2, sleep(8000).then(() => "running")]);
  check(t?.length === 2 && t[1].active, `a second launch opens its file as a tab of the running window (${t?.map((x) => x.name + (x.active ? "*" : ""))})`);
  check(code2 !== "running", `the second process hands over and exits (${code2})`);
  check((await appPages(browser)).length === 1, "still one window");

  // 3. Never twice: same file, other letter case and a non-normalized path
  await launch(file("alpha").toUpperCase());
  await launch(join(dir, "..", dir.split(/[\\/]/).pop(), ".", "alpha.pdf"));
  await sleep(1500);
  t = await tabsOf(main);
  check(t.length === 2 && t.find((x) => x.active)?.name === "alpha.pdf", `the same file through another spelling only shows its tab (${t.length} tabs, active ${t.find((x) => x.active)?.name})`);

  // 4. Never twice: a hard link to an open file is the same file
  linkSync(file("beta"), join(dir, "beta-link.pdf"));
  await launch(join(dir, "beta-link.pdf"));
  await sleep(1500);
  t = await tabsOf(main);
  check(t.length === 2 && t.find((x) => x.active)?.name === "beta.pdf", `a hard link to an open file shows its tab (${t.length} tabs, active ${t.find((x) => x.active)?.name})`);

  // 5. Never twice: renamed while open, the file is still recognized
  renameSync(file("alpha"), join(dir, "alpha-renamed.pdf"));
  await launch(join(dir, "alpha-renamed.pdf"));
  await sleep(1500);
  t = await tabsOf(main);
  check(t.length === 2 && t.find((x) => x.active)?.name === "alpha.pdf", `a file renamed while open is recognized (${t.length} tabs, active ${t.find((x) => x.active)?.name})`);

  // 6. Split view with Ctrl+\ (WebView2 keyboard path)
  await launch(file("gamma"));
  await waitFor(async () => (await tabsOf(main)).length === 3);
  await main.locator(".panes > .viewer-scroll:not([hidden])").first().click({ position: { x: 30, y: 30 } });
  await main.keyboard.press("Control+\\");
  await sleep(800);
  const split = await main.$$eval(".panes > .viewer-scroll", (els) => els.filter((e) => !e.hidden).map((e) => [...e.querySelectorAll(".page-canvas")].filter((c) => c.width > 0).length));
  check(split.length === 2 && split.every((n) => n > 0), `Ctrl+\\ shows two documents side by side (${split.join("/")} pages drawn)`);
  await main.keyboard.press("Control+\\");
  await sleep(300);

  // 7. Move a tab to a new window (tab menu), then it is open there only
  const before = await tabsOf(main);
  const moving = before.find((x) => x.name === "gamma.pdf");
  await main.click(`.tab[data-id="${moving.id}"]`, { button: "right" });
  await main.click(".tab-menu .menu-item >> nth=3");
  pages = await waitFor(async () => { const p = await appPages(browser); return p.length === 2 ? p : null; }, 10000);
  check(pages?.length === 2, "\"Move to a new window\" opens a second window");
  const other = pages.find((p) => p !== main);
  const t2 = await waitFor(async () => { const x = await tabsOf(other); return x.length === 1 ? x : null; });
  check(t2?.[0]?.name === "gamma.pdf" && !(await tabsOf(main)).some((x) => x.name === "gamma.pdf"), "the tab moved: in the new window, gone from the first");
  const drawn = await waitFor(() => other.$$eval(".page-canvas", (cs) => cs.filter((c) => c.width > 0).length));
  check(drawn > 0, "the new window draws the moved document");

  // 8. Opening the moved file again from Explorer: no new tab anywhere
  await launch(file("gamma"));
  await sleep(1500);
  const counts = [(await tabsOf(main)).length, (await tabsOf(other)).length];
  check(counts[0] === 2 && counts[1] === 1, `a file open in another window is not opened again (${counts.join(" + ")} tabs)`);

  // 9. Re-attach: dropped on the first window (Rust finds the window under the point)
  const target = await main.evaluate(() => ({ x: (window.screenX + 300) * devicePixelRatio, y: (window.screenY + 20) * devicePixelRatio }));
  await other.evaluate(async ({ x, y }) => {
    const id = document.querySelector(".tab").dataset.id;
    // What the tab bar does on a drop outside the window
    const snap = { v: 1, id, filePath: document.querySelector(".tab").title.split("\n")[0], outputPath: null, displayFilePath: null, protection: null, dirty: false, annotations: [], history: { undo: [], redo: [] }, formValues: [], fitMode: "none", view: { scale: 96 / 72, rotation: 0, page: 1 } };
    await window.__TAURI_INTERNALS__.invoke("move_tab", { tab: id, snapshot: snap, point: { x, y }, newWindow: false });
  }, target);
  t = await waitFor(async () => { const x = await tabsOf(main); return x.length === 3 ? x : null; });
  check(t?.some((x) => x.name === "gamma.pdf"), "a tab dropped on another window's bar joins that window");

  // 8. The Open dialog leaves the window responsive (a dialog owned by its
  //    window, asked from a command on the main thread, hung the app)
  //    The page's script runs in WebView2's own process and answers anyway:
  //    ask Windows whether the app's window still handles its messages.
  void main.evaluate(() => window.__TAURI_INTERNALS__.invoke("open_pdfs_dialog").catch(() => null)).catch(() => { /* app closed meanwhile */ });
  await sleep(7000);
  const state = windowState(pids[0]);
  check(state.dialog && !state.hung, `the Open dialog shows and the window still responds (${JSON.stringify(state)})`);
  windowState(pids[0], true);
} catch (err) {
  failed = true;
  console.error(err);
} finally {
  await browser?.close().catch(() => {});
  for (const pid of pids) { try { execSync(`taskkill /F /T /PID ${pid}`, { stdio: "ignore" }); } catch { /* gone */ } }
  await sleep(500);
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
