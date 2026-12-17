#!/usr/bin/env node
// Conversions on the real app page (index.html + src/main.ts) in Chromium,
// with Tauri's IPC replaced by a small fake of the Rust side:
//   - Create PDF from images: images dropped on the start screen open the
//     sheet with them (the drop overlay says so); they are reordered from the
//     keyboard; A4 landscape is chosen; the PDF the backend is asked to write
//     has the images in the order shown, then opens in a tab, and the text is
//     recognized when asked;
//   - Export pages as images: the File menu entries (in English and French);
//     PNG at 150 dpi of pages 2-3 writes "report-2.png" and "report-3.png",
//     drawn at 150 dpi with the resolution recorded, PDF Rider's annotation
//     drawn on page 2; again without annotations, the page is drawn without it;
//     JPEG at 300 dpi of the current page, asking before replacing a file.
//
//   node e2e/convert.e2e.mjs        (or: npm run e2e:convert)
//
// Env: CHROMIUM (browser binary; default: playwright-core's), SHOTS (folder
// for screenshots of the two sheets). Exit code 1 when a check fails.
import { createServer } from "vite";
import { chromium } from "playwright-core";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** A minimal A4 PDF: `pages` pages, each with a title line (no text when `text` is false: a "scan"). */
function buildPdf(title, pages, text = true) {
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const catalog = add("");
  const pagesObj = add("");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const kids = [];
  for (let p = 1; p <= pages; p++) {
    const content = text ? `BT /F1 28 Tf 60 760 Td (${title} - page ${p}) Tj ET` : "0.2 g 60 700 300 40 re f";
    const stream = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${stream} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  let out = "%PDF-1.4\n";
  const offsets = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

const DIR = "C:\\E2E\\";
const PDFS = { "report.pdf": buildPdf("REPORT", 3), "made.pdf": buildPdf("SCAN", 1, false) };

// The fake Rust side, installed before the app's scripts run.
function fakeTauri() {
  try { if (!localStorage.getItem("pdf-rider-settings")) localStorage.setItem("pdf-rider-settings", JSON.stringify({ language: "en", theme: "light" })); } catch {}
  const cbs = new Map();
  const listeners = new Map();
  let next = 1;
  const e2e = window.__e2e = {
    inbox: [], calls: [], made: [], written: [], existing: [], asked: [], annotations: [],
    savePath: "C:\\E2E\\made.pdf", folder: "C:\\E2E\\Out",
    emit(event, payload) {
      for (const id of listeners.get(event) ?? []) cbs.get(id)?.({ event, id: 0, payload });
    },
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback(cb, once) {
      const id = next++;
      cbs.set(id, (d) => { if (once) cbs.delete(id); return cb && cb(d); });
      return id;
    },
    unregisterCallback(id) { cbs.delete(id); },
    runCallback(id, d) { cbs.get(id)?.(d); },
    callbacks: cbs,
    convertFileSrc(p) { return `${location.origin}/__pdf/${encodeURIComponent(p)}`; },
    async invoke(cmd, args, options) {
      e2e.calls.push(cmd);
      switch (cmd) {
        case "plugin:event|listen":
          if (!listeners.has(args.event)) listeners.set(args.event, []);
          listeners.get(args.event).push(args.handler);
          return args.handler;
        case "boot_window": return { label: "main", role: "viewer" };
        case "take_inbox": return e2e.inbox.splice(0);
        case "claim_file": return null;
        case "plugin:path|temp_dir": return "C:\\Temp\\";
        case "plugin:path|basename": return args.path.split("\\").pop();
        case "strip_annotation_streams": return true;
        case "open_as_pdf": return { pages: 1, skipped: 0 };
        case "read_annotations": return args.filePath.endsWith("report.pdf") ? e2e.annotations : [];
        case "image_info": return { pages: args.path.toLowerCase().endsWith(".tif") ? 3 : 1 };
        case "save_pdf_dialog": e2e.saveSuggested = args.currentPath; return e2e.savePath;
        case "images_to_pdf": e2e.made.push(args); return 5;
        case "ocr_page": throw "OCR_UNAVAILABLE";
        case "pick_directory_dialog": return e2e.folder;
        case "existing_files": return args.paths.filter((p) => e2e.existing.includes(p));
        case "write_image_file":
          e2e.written.push({ path: decodeURIComponent(options.headers["x-path"]), blob: new Blob([args]) });
          return null;
        case "plugin:dialog|message": e2e.asked.push(args.message); return "Yes";
        case "plugin:window|is_maximized": return false;
        default: return null;
      }
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

// No hot reload: a reload in the middle of a run (Vite re-optimizing its
// dependencies) would lose the state the steps build on.
const server = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { port: 5198, strictPort: false, hmr: false }, logLevel: "error" });
await server.listen();
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
let failed = false;
const check = (ok, what) => { if (!ok) failed = true; console.log(`${ok ? "PASS" : "FAIL"} ${what}`); };

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: "en-US" });
  page.on("pageerror", (e) => { console.error("page error:", e.message); failed = true; });
  await page.route("**/__pdf/**", (r) => {
    const p = decodeURIComponent(new URL(r.request().url()).pathname.slice("/__pdf/".length));
    const name = p.split("\\").pop().toLowerCase();
    // An image opened in a tab is shown from the PDF the backend writes for it.
    const body = Object.entries(PDFS).find(([k]) => name.endsWith(k))?.[1] ?? (name.includes("-converted-") ? PDFS["made.pdf"] : undefined);
    return body ? r.fulfill({ body, contentType: "application/pdf" }) : r.fulfill({ status: 404 });
  });
  await page.addInitScript(fakeTauri);
  await page.goto(`${base}index.html`);
  await page.waitForSelector("#tabstrip .tab-add");
  // Every message shown, even those a later one replaces.
  await page.evaluate(() => {
    window.__toasts = [];
    new MutationObserver(() => {
      for (const t of document.querySelectorAll(".toast")) if (!window.__toasts.includes(t.textContent.trim())) window.__toasts.push(t.textContent.trim());
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  const settle = () => page.waitForTimeout(600);
  const shot = (name) => process.env.SHOTS ? page.screenshot({ path: join(process.env.SHOTS, name) }) : null;
  const e2e = (fn, arg) => page.evaluate(fn, arg);
  const tabs = () => page.$$eval(".tab .tab-name", (els) => els.map((e) => e.textContent));
  const toasts = () => page.evaluate(() => window.__toasts);

  // 1. The start screen offers it
  await shot("convert-welcome.png");
  const welcomeBtn = page.locator("#welcome-images-btn");
  check(await welcomeBtn.isVisible() && (await welcomeBtn.textContent()).includes("Create PDF from images"), "the start screen has a Create PDF from images button");

  // 2. Images dropped on the window open in tabs, and a message offers one PDF made from them
  const images = [`${DIR}Scans\\page-b.jpg`, `${DIR}Scans\\stack.tif`, `${DIR}Scans\\page-a.png`];
  await e2e((paths) => window.__e2e.emit("tauri://drag-drop", { paths, position: { x: 600, y: 400 } }), images);
  await page.waitForFunction(() => document.querySelectorAll(".tab .tab-name").length >= 3, null, { timeout: 8000 }).catch(() => {});
  check(JSON.stringify(await tabs()) === JSON.stringify(["page-b.jpg", "stack.tif", "page-a.png"]), `dropped images open in tabs, as they are (${(await tabs()).join(", ")})`);
  const offer = page.locator(".toast", { hasText: "Make one PDF from these images?" });
  await offer.waitFor({ timeout: 5000 }).catch(() => {});
  const offerAct = offer.locator(".toast-act");
  check(await offerAct.count() === 1 && (await offerAct.textContent()).includes("Create PDF from images"), "a message offers to make one PDF from the images dropped");
  await offerAct.click().catch(() => {});
  await page.waitForFunction(() => document.querySelectorAll("#images-list .merge-meta").length === 3 && !document.querySelector("#images-list .merge-meta")?.textContent.includes("…"), null, { timeout: 8000 }).catch(() => {});
  const sheetOpen = await page.$eval("#images-modal", (e) => !e.classList.contains("hidden"));
  const rows = () => page.$$eval("#images-list .merge-name", (els) => els.map((e) => e.textContent));
  check(sheetOpen, "its button opens Create PDF from images with them");
  await e2e((paths) => window.__e2e.emit("tauri://drag-enter", { paths, position: { x: 600, y: 400 } }), [`${DIR}Scans\\more.png`]);
  await page.waitForTimeout(100);
  const overlay = await page.$eval("#drop-title", (e) => e.textContent);
  check(overlay === "Add images, or drop them here", `while it is open, the drop overlay says images are added ("${overlay}")`);
  await e2e(() => window.__e2e.emit("tauri://drag-leave", {}));
  check(JSON.stringify(await rows()) === JSON.stringify(["page-b.jpg", "stack.tif", "page-a.png"]), `the images are listed in the order dropped (${(await rows()).join(", ")})`);
  const total = await page.$eval("#images-total", (e) => e.textContent);
  check(total === "5 pages", `the TIFF counts its 3 pages (${total})`);
  check(await page.$eval("#images-list li:nth-child(2) .merge-meta", (e) => e.textContent.startsWith("3 pages")), "the TIFF row says it has 3 pages");

  // 3. Reorder from the keyboard: page-a.png to the top
  await page.focus('#images-list li:nth-child(3) button[data-role="up"]');
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  check(JSON.stringify(await rows()) === JSON.stringify(["page-a.png", "page-b.jpg", "stack.tif"]), `Move up from the keyboard reorders (${(await rows()).join(", ")})`);
  const orientDisabled = await page.$$eval('input[name="images-orient"]', (rs) => rs.every((r) => r.disabled));
  check(orientDisabled, "with Fit image, the orientation is not asked");
  await page.click('label:has(input[name="images-size"][value="a4"])');
  await page.click('label:has(input[name="images-orient"][value="landscape"])');
  if (!(await page.isVisible("#images-ocr"))) {
    // Says why when it fails: the sheet's state and where the checkbox is.
    console.log("NOTE the OCR checkbox is not visible:", await page.$eval("#images-modal", (e) => `${e.className} ${Math.round(e.getBoundingClientRect().width)}×${Math.round(e.getBoundingClientRect().height)}`), await page.$eval("#images-ocr", (e) => JSON.stringify(e.getBoundingClientRect())), await tabs());
    await shot("convert-ocr-not-visible.png");
  }
  await page.check("#images-ocr");
  await shot("convert-images-sheet.png");

  // 4. Create: the backend gets the images in order, the PDF opens in a tab, its text is recognized
  await page.click("#images-run-btn");
  await settle();
  await page.waitForTimeout(1500);
  const made = await e2e(() => window.__e2e.made);
  check(made.length === 1 && JSON.stringify(made[0]) === JSON.stringify({
    paths: [`${DIR}Scans\\page-a.png`, `${DIR}Scans\\page-b.jpg`, `${DIR}Scans\\stack.tif`],
    outputPath: "C:\\E2E\\made.pdf", pageSize: "a4", orientation: "landscape",
  }), `the PDF is written from the images as listed, A4 landscape (${JSON.stringify(made[0])})`);
  check(await e2e(() => window.__e2e.saveSuggested) === `${DIR}Scans\\page-a.pdf`, "Save As suggests the first image's name, in its folder");
  check((await tabs()).includes("made.pdf"), `the new PDF opens in a tab (${(await tabs()).join(", ")})`);
  check(!(await page.$eval("#images-modal", (e) => !e.classList.contains("hidden"))), "the sheet closes once the PDF is written");
  const created = await toasts();
  check(created.some((t) => t.includes("Created made.pdf: 5 pages.")), `a message says the PDF was created, with its pages (${created.join(" | ")})`);
  const ocrAsked = await page.waitForFunction(() => window.__e2e.calls.includes("ocr_page"), null, { timeout: 8000 }).then(() => true, () => false);
  check(ocrAsked, "with Recognize the text afterwards, the new PDF's pages go to the OCR");

  // 5. Export pages as images, from the File menu
  await e2e(() => {
    window.__e2e.annotations = [{ kind: "rect", page: 2, x: 100, y: 300, width: 300, height: 200, color: { r: 255, g: 0, b: 0 }, strokeWidth: 12 }];
    window.__e2e.inbox.push({ kind: "open", path: "C:\\E2E\\Docs\\report.pdf" });
    window.__e2e.emit("inbox");
  });
  await page.waitForFunction(() => [...document.querySelectorAll(".panes > .viewer-scroll:not([hidden]) .page-canvas")].some((c) => c.width > 0), null, { timeout: 10000 }).catch(() => {});
  await settle();
  check((await tabs()).includes("report.pdf"), `the document to export opens (${(await tabs()).join(", ")})`);
  await page.click("#menu-btn-file");
  const entries = await page.$$eval("#menu-btn-file + .menu-dropdown .menu-entry", (es) => es.map((e) => e.textContent.trim()));
  check(entries.some((e) => e.includes("Create PDF from images…")) && entries.some((e) => e.includes("Export pages as images…")), "the File menu has both conversions");
  await page.click('.menu-entry[data-event="export-images"]');
  await settle();
  check(await page.$eval("#export-modal", (e) => !e.classList.contains("hidden")), "Export pages as images opens its sheet");
  await page.click('label:has(input[name="export-range"][value="range"])');
  await page.fill("#export-range-input", "2-3");
  if (process.env.SHOTS) for (const x of await page.$$(".toast .toast-x")) await x.click();
  await shot("convert-export-sheet.png");
  await page.click("#export-run-btn");
  await page.waitForFunction(() => window.__e2e.written.length >= 2, null, { timeout: 15000 }).catch(() => {});
  await settle();

  /** What was written: names, sizes, recorded dpi, red pixels (the annotation). */
  const inspect = () => e2e(async () => {
    const out = [];
    for (const w of window.__e2e.written) {
      const bytes = new Uint8Array(await w.blob.arrayBuffer());
      const bmp = await createImageBitmap(w.blob);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext("2d");
      g.drawImage(bmp, 0, 0);
      const px = g.getImageData(0, 0, bmp.width, bmp.height).data;
      let red = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] > 200 && px[i + 1] < 80 && px[i + 2] < 80) red++;
      let dpi = null;
      if (bytes[0] === 0x89) {
        for (let i = 8; i + 12 <= bytes.length;) {
          const dv = new DataView(bytes.buffer, i);
          const len = dv.getUint32(0);
          const type = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
          if (type === "pHYs") { dpi = Math.round(dv.getUint32(8) * 0.0254); break; }
          i += 12 + len;
        }
      } else if (bytes[3] === 0xe0 && bytes[13] === 1) {
        dpi = (bytes[14] << 8) | bytes[15];
      }
      out.push({ name: w.path.split("\\").pop(), path: w.path, w: bmp.width, h: bmp.height, red, dpi, png: bytes[0] === 0x89 });
    }
    window.__e2e.written = [];
    return out;
  });
  let files = await inspect();
  check(JSON.stringify(files.map((f) => f.path)) === JSON.stringify(["C:\\E2E\\Out\\report-2.png", "C:\\E2E\\Out\\report-3.png"]), `pages 2-3 are saved as report-2.png and report-3.png in the folder chosen (${files.map((f) => f.path).join(", ")})`);
  check(files.length === 2 && files.every((f) => f.png && f.w === 1240 && f.h === 1755), `drawn at 150 dpi: 1240×1755 px for an A4 page (${files.map((f) => `${f.w}×${f.h}`).join(", ")})`);
  check(files.length === 2 && files.every((f) => f.dpi === 150), `each PNG records 150 dpi (${files.map((f) => f.dpi).join(", ")})`);
  check(files[0]?.red > 2000 && files[1]?.red === 0, `PDF Rider's annotation is drawn on page 2 only (${files.map((f) => f.red).join(", ")} red pixels)`);
  check((await toasts()).some((t) => t.includes("2 images saved in C:\\E2E\\Out.")), "a message says where the images were saved");
  check(!(await page.$eval("#export-modal", (e) => !e.classList.contains("hidden"))), "the sheet closes once the pages are saved");

  // 6. Without annotations
  await page.click("#menu-btn-file");
  await page.click('.menu-entry[data-event="export-images"]');
  await settle();
  check(await page.$eval("#export-range-input", (e) => e.value) === "2-3", "the sheet keeps the last choices");
  await page.uncheck("#export-annotations");
  await page.click("#export-run-btn");
  await page.waitForFunction(() => window.__e2e.written.length >= 2, null, { timeout: 15000 }).catch(() => {});
  files = await inspect();
  check(files.length === 2 && files[0].red === 0, `without annotations, page 2 is drawn without the annotation (${files.map((f) => f.red).join(", ")} red pixels)`);

  // 7. JPEG at 300 dpi of the current page, over a file already there
  await e2e(() => { window.__e2e.existing = ["C:\\E2E\\Out\\report-1.jpg"]; window.__e2e.asked = []; });
  await page.click("#menu-btn-file");
  await page.click('.menu-entry[data-event="export-images"]');
  await settle();
  await page.check("#export-annotations");
  await page.click('label:has(input[name="export-format"][value="jpeg"])');
  await page.click('label:has(input[name="export-dpi"][value="300"])');
  await page.click('label:has(input[name="export-range"][value="current"])');
  await page.click("#export-run-btn");
  await page.waitForFunction(() => window.__e2e.written.length >= 1, null, { timeout: 15000 }).catch(() => {});
  files = await inspect();
  const asked = await e2e(() => window.__e2e.asked);
  check(asked.some((m) => m.includes("1 file with the same name is already in C:\\E2E\\Out. Replace it?")), `it asks before replacing a file (${asked.join(" | ")})`);
  check(files.length === 1 && files[0].name === "report-1.jpg" && !files[0].png && files[0].w === 2480 && files[0].h === 3509 && files[0].dpi === 300,
    `the current page as a 300 dpi JPEG: ${JSON.stringify(files[0])}`);

  // 8. In French
  await e2e(() => {
    localStorage.setItem("pdf-rider-settings", JSON.stringify({ language: "fr", theme: "light" }));
  });
  await page.reload();
  await page.waitForSelector("#tabstrip .tab-add");
  await page.click("#menu-btn-file");
  const fr = await page.$$eval("#menu-btn-file + .menu-dropdown .menu-entry", (es) => es.map((e) => e.textContent.trim()));
  check(fr.some((e) => e.includes("Créer un PDF à partir d'images…")) && fr.some((e) => e.includes("Exporter les pages en images…")), "the entries are translated (French)");
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
