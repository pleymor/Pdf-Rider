import type { PDFDocumentProxy } from "pdfjs-dist";
import { PdfViewer, PdfPageView } from "./pdf-viewer";
import { DocTab, newTabId, type TabSnapshot } from "./doc-tab";
import { TabModel } from "./tab-model";
import { TabStrip, type Box } from "./tab-strip";
import { Toolbar } from "./toolbar";
import { TitleBar } from "./titlebar";
import { ToolRail, type RailTool } from "./rail";
import { splitPath } from "./titlebar";
import { renderPageThumbnail } from "./thumbnails";
import { Sheet } from "./sheet";
import { Toaster, runOrReport, type ToastOptions } from "./toast";
import { RatingPrompter } from "./store-rating";
import { RatingPrompt } from "./rating-prompt";
import { shortcutFor, globalShortcutFor, isTyping, type ShortcutAction } from "./shortcuts";
import { CompressModal, compressedCopyPath } from "./compress-modal";
import { OcrBar, ocrBarState } from "./ocr-bar";
import { ScanSheet } from "./scan-sheet";
import { CleanSheet } from "./clean-sheet";
import { RedactTool } from "./redact-tool";
import {
  scannedPages, renderRgb, rgbToDataUrl, cleanDocument, cleanedCopyPath, samePath, PREVIEW_DPI,
} from "./cleanup";
import { looksScanned, recognizeDocument, documentText, OCR_NO_LANGUAGE, OCR_UNAVAILABLE } from "./ocr";
import { PrintModal } from "./print-modal";
import { SignatureModal } from "./signature-modal";
import { isPdfPrinter } from "./print-preview";
import { pdfToCopyForPrint } from "./print-to-pdf";
import { signatureStampSize, type SignatureVector } from "./signature-ink";
import { SignatureStore } from "./signature-store";
import { SettingsModal } from "./settings";
import { ThemeController, SYSTEM_DARK_QUERY } from "./theme";
import { PageManagerModal, type InsertSource } from "./page-manager";
import { openPdf, takePdfWorker } from "./pdf-worker";
import { SplitModal } from "./split-modal";
import { MergeModal } from "./merge-modal";
import { ImagesSheet } from "./images-sheet";
import { ExportImagesSheet } from "./export-images-sheet";
import { exportFileName, exportStem, exportScale, withDpi, isImagePath, defaultPdfNameForImages } from "./image-export";
import { PasswordDialog, ProtectDialog, type PasswordCheckResult } from "./password-dialog";
import { CertSignDialog, SignaturesBar, signEdits, drawAppearance, appearanceDate, appearanceSize, pdfDate, type CertChoice } from "./cert-sign";
import { SlideshowModal } from "./slideshow-modal";
import { Slideshow } from "./slideshow";
import { fileNameOf, defaultMergedName } from "./merge-list";
import { errorText, isPrintCancelled, describeLoadError } from "./print-errors";
import { runPrintSession, failureReport, fileName } from "./print-session";
import { getTranslations, applyTranslationsToDOM, plural, fill } from "./i18n";
import { isMarkupTool, markSelection } from "./text-markup";
import { isInkTool } from "./ink";
import { noteSpotInView, setNoteStrings } from "./notes";
import { kindOf, pdfNameFor, formatErrorKey, needsPdf } from "./formats";
import {
  defaultToolState,
  type Annotation,
  type CircleAnnotation,
  type InkAnnotation,
  type MarkupAnnotation,
  type FormFieldValue,
  type RectAnnotation,
  type TextAnnotation,
  type SignatureAnnotation,
  type TextEditAnnotation,
  CSS_UNITS,
} from "./models";
import { editedCopyPath, hasTextEdits, withTextEdit, type PageText } from "./text-edit";
import { buildTextEditLayer, removeTextEditLayer } from "./text-edit-layer";
import {
  openDocumentsDialog,
  openAsPdf,
  savePdfDialog,
  saveAnnotatedPdf,
  flattenPdf,
  stripAnnotationStreams,
  compressPdf,
  readAnnotations,
  bootWindow,
  takeInbox,
  claimFile,
  releaseFile,
  fileOpenElsewhere,
  moveTab,
  type InboxItem,
  printPages,
  takePrintJobs,
  finishPrintSession,
  extractPdfPages,
  modifyPages,
  assemblePages,
  checkMergeInput,
  openPdfDialog,
  splitPdf,
  mergePdfs,
  pickDirectoryDialog,
  showInFolder,
  storeRatingAvailable,
  requestStoreRating,
  ocrPage,
  addOcrText,
  cleanPreview,
  cleanPage,
  writeCleanedPdf,
  dropCleanSession,
  saveTextDialog,
  writeTextFile,
  openLanguageSettings,
  pdfLockInfo,
  unlockPdf,
  isOwnerPassword,
  protectPdf,
  discardUnlocked,
  removeUnlocked,
  openImagesDialog,
  imageInfo,
  imagesToPdf,
  writeImageFile,
  existingFiles,
  WRONG_PASSWORD,
  type LockInfo,
  type SignatureCheck,
  signingCertificates,
  openPfxDialog,
  pfxCertificate,
  signWithCertificate,
  pdfSignatures,
  listPageText,
} from "./tauri-bridge";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { convertFileSrc } from "@tauri-apps/api/core";
import { tempDir, basename } from "@tauri-apps/api/path";
import { ask, message } from "@tauri-apps/plugin-dialog";

// ── Zoom levels ───────────────────────────────────────────────────────────────

// Zoom levels in internal (pdf.js) scale.  Each entry = user-visible fraction × CSS_UNITS.
const ZOOM_LEVELS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0, 5.0]
  .map(z => Math.round(z * CSS_UNITS * 1000) / 1000);

function snapZoom(current: number, dir: 1 | -1): number {
  if (dir === 1) {
    return ZOOM_LEVELS.find(z => z > current + 0.005) ?? ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
  } else {
    return [...ZOOM_LEVELS].reverse().find(z => z < current - 0.005) ?? ZOOM_LEVELS[0];
  }
}

// ── State ─────────────────────────────────────────────────────────────────────

const appWindow = getCurrentWindow();
let unlistenClose: (() => void) | null = null;

let guardRegistering = false;

/** This window's label ("main", "w1"…), from Rust. */
let windowLabel = "main";
/** The tabs of this window: order, split view, which stay loaded. */
const model = new TabModel();
/** The open documents, by tab id. */
const docs = new Map<string, DocTab>();
/** Stands for "no document" when no tab is open. */
const noTab = new DocTab("", "");
/** The tab the toolbar, menus and shortcuts act on (the focused pane's). */
let cur: DocTab = noTab;
/** The tab being presented: kept loaded, and the one the slideshow returns to. */
let presenting: DocTab | null = null;
let pendingSignature: string | null = null;
/** Size the pending signature goes on the page at, in PDF points (keeps the image's proportions). */
let pendingSignatureSize = signatureStampSize(0, 0);
/** The pending signature's vector geometry, when it was drawn. */
let pendingSignatureVector: SignatureVector | undefined;
let editingTextAnn:  TextAnnotation | null = null;
let editingShapeAnn: RectAnnotation | CircleAnnotation | null = null;
let editingMarkupAnn: MarkupAnnotation | null = null;
let editingInkAnn: InkAnnotation | null = null;

// ── Instances ─────────────────────────────────────────────────────────────────

const toolState = defaultToolState();
const toolbar   = new Toolbar();
const compressModal      = new CompressModal();
const printModal         = new PrintModal();
const sigStore           = new SignatureStore();
const sigModal           = new SignatureModal(sigStore);
const settingsModal      = new SettingsModal();
// public/theme-boot.js already themed the first paint; this keeps it in step
// with the setting, the native title bar and live Windows theme changes.
const themeController    = new ThemeController({
  root: document.documentElement,
  system: typeof window.matchMedia === "function" ? window.matchMedia(SYSTEM_DARK_QUERY) : null,
  mode: settingsModal.getSettings().theme,
  native: (theme) => appWindow.setTheme(theme),
});
const pageManagerModal   = new PageManagerModal();
const splitModal         = new SplitModal();
const mergeModal         = new MergeModal();
const passwordDialog     = new PasswordDialog(document.getElementById("password-dialog")!);
const protectDialog      = new ProtectDialog(document.getElementById("protect-dialog")!, () => tr());
const slideshowModal     = new SlideshowModal();
const slideshow          = new Slideshow();
const titleBar           = new TitleBar(appWindow);
const rail               = new ToolRail(document.getElementById("rail")!);
const ocrBar             = new OcrBar(document.getElementById("ocr-bar")!);
const sigBar             = new SignaturesBar(document.getElementById("sig-bar")!, () => tr());
const certSignDialog     = new CertSignDialog(document.getElementById("certsign-dialog")!, () => tr(), {
  listCertificates: signingCertificates,
  pickFile: openPfxDialog,
  checkFile: pfxCertificate,
});
const scanSheet          = new ScanSheet();
const cleanSheet         = new CleanSheet();
const imagesSheet        = new ImagesSheet(document.getElementById("images-modal")!, {
  info: (path) => imageInfo(path),
  pick: () => openImagesDialog(tr().imagesFilter ?? "Images"),
});
const exportSheet        = new ExportImagesSheet(document.getElementById("export-modal")!);
const redactTool         = new RedactTool({
  tr: () => tr(),
  current: () => cur,
  pickCopyTarget: (tab, suffix) => pickCopyTarget(tab as DocTab, suffix),
  confirm: async (text, title) => {
    try { return await ask(text, { title, kind: "warning" }); } catch { return window.confirm(text); } // browser preview
  },
  toast: (text, error, lead) => showToast(text, error, lead ? { lead } : {}),
  saved: (template, out) => savedToast(template, out),
  leaveAnnotate: () => { if (toolbar.annotationMode) setAnnotationMode(false); },
});

const panesEl = document.getElementById("panes")!;
const tabStrip = new TabStrip(document.getElementById("tabstrip")!, {
  activate: (id) => void activateTab(id),
  close: (id) => void closeTab(id),
  add: () => void openFile(),
  move: (id, index) => { model.move(id, index); renderTabs(); },
  splitRight: (id) => void splitRight(id),
  detach: (id, x, y, newWindow) => void detachTab(id, x, y, newWindow),
  closeOthers: (id) => void closeOtherTabs(id),
  showInFolder: (id) => {
    const t = docs.get(id);
    if (t) void runOrReport(() => showInFolder(t.filePath), msg => showToast(msg, true));
  },
});
// A tab dropped on the right part of the document opens beside the other one.
tabStrip.splitZone = (): Box | null => {
  if (docs.size === 0) return null;
  const r = panesEl.getBoundingClientRect();
  return { left: r.left + r.width * 0.65, top: r.top, right: r.right, bottom: r.bottom };
};
tabStrip.onSplitHint = (on) => panesEl.classList.toggle("split-hint", on);

/** Shows the frame for an open document (rail, context bar, file name) or the welcome screen. */
function showDocumentChrome(loaded: boolean): void {
  document.getElementById("app")!.classList.toggle("no-rail", !loaded);
  toolbar.setLoaded(loaded);
  refreshDocName();
}

function refreshDocName(): void {
  const path = cur.viewer.isLoaded() || cur.loading ? cur.filePath : null;
  titleBar.setDocument(path || null);
  // The document region is named after the file for screen readers.
  const name = path ? splitPath(path)[0] : "";
  document.getElementById("doc-heading")!.textContent = name;
  for (const t of docs.values()) t.scrollEl.setAttribute("aria-label", splitPath(t.filePath)[0]);
}

async function applyFitMode(tab: DocTab = cur): Promise<void> {
  const v = tab.viewer;
  if (!v.isLoaded() || tab.fitMode === "none") return;
  const scroll = tab.scrollEl;
  if (scroll.clientWidth === 0) return; // hidden: done when shown again
  if (tab.fitMode === "fit-width") {
    await v.setScale((scroll.clientWidth - 40) / v.pageWidthPt);
  } else {
    await v.setScale(scroll.clientHeight / v.pageHeightPt);
  }
  if (tab === cur) toolbar.updateZoom(v.scale);
}

// ── Tabs ──────────────────────────────────────────────────────────────────────

/** Connects a new tab's viewer, overlays and scroller to the app. */
function setupTab(tab: DocTab): void {
  const v = tab.viewer;
  v.setup(toolState, tab.store, tab.formValues, (name, val) => {
    tab.formValues.set(name, val);
    setDirty(true, tab);
  });
  v.onResizeCb = async () => {
    if (tab.fitMode !== "none") await applyFitMode(tab);
    else v.reflow();
  };
  const wired = new WeakSet<object>();
  v.onLayoutChanged((pageViews) => {
    for (const pv of pageViews) {
      if (!wired.has(pv.overlay)) {
        wirePageOverlay(pv, tab);
        wired.add(pv.overlay);
      }
      pv.overlay.setTool(toolState.tool);
      pv.overlay.setStyle(toolState);
      pv.onRendered = () => void refreshTextEditLayer(tab, pv);
    }
  });
  // Focused-page tracking → toolbar page indicator
  tab.scrollEl.addEventListener("focused-page-changed", (e: Event) => {
    if (tab !== cur) return;
    const { page } = (e as CustomEvent<{ page: number }>).detail;
    toolbar.updatePageInfo(page, v.pageCount);
  });
  tab.history.onChange = () => {
    if (tab === cur) toolbar.setHistoryState(tab.history.canUndo, tab.history.canRedo);
  };
  // In split view, clicking or tabbing into a pane makes its tab the active one.
  const focusPane = () => {
    const pane = model.paneOf(tab.id);
    if (model.split && pane !== null && pane !== model.focusedPane) {
      model.focusPane(pane);
      void syncView();
    }
  };
  tab.scrollEl.addEventListener("pointerdown", focusPane, true);
  tab.scrollEl.addEventListener("focusin", focusPane);
  panesEl.appendChild(tab.scrollEl);
  docs.set(tab.id, tab);
}

function renderTabs(): void {
  tabStrip.render(model.tabs.map(id => {
    const t = docs.get(id)!;
    return { id, path: t.filePath, dirty: t.dirty, active: id === model.active, shown: model.paneOf(id) !== null };
  }));
}

/** The toolbar, title and page indicator show the active tab. */
function refreshChrome(): void {
  const v = cur.viewer;
  showDocumentChrome(v.isLoaded());
  toolbar.setDirty(cur.dirty);
  toolbar.setHistoryState(cur.history.canUndo, cur.history.canRedo);
  toolbar.setProtected(cur.protection !== null);
  toolbar.updateFitMode(cur.fitMode);
  if (v.isLoaded()) {
    toolbar.updatePageInfo(v.currentPage, v.pageCount);
    toolbar.updateZoom(v.scale);
  }
  refreshOcrBar();
  refreshSigBar();
  redactTool.follow(cur);
}

/**
 * Shows the model's tabs: the visible ones in their pane, the others hidden
 * (their pages' memory released), documents loaded or unloaded so that only
 * the visible tabs and the last used ones stay in memory.
 */
async function syncView(): Promise<void> {
  const active = model.active;
  const next = active ? docs.get(active) ?? noTab : noTab;
  if (next !== cur) {
    cur = next;
    // Tools and sheets were set up for the other document.
    editingTextAnn = null;
    editingShapeAnn = null;
    editingMarkupAnn = null;
    editingInkAnn = null;
    toolbar.hideTextStyles();
    toolbar.hideShapeStyles();
    if (!isMarkupTool(toolState.tool)) toolbar.hideMarkupStyles();
    if (isInkTool(toolState.tool)) toolbar.showInkStyles(toolState, toolState.tool);
    else toolbar.hideInkStyles();
    Sheet.closeCurrent();
    // An image or a comic is read-only: annotate mode does not follow into it.
    if (cur.converted && toolbar.annotationMode) setAnnotationMode(false);
  }
  const split = !!model.split;
  panesEl.classList.toggle("split", split);
  for (const t of docs.values()) {
    const pane = model.paneOf(t.id);
    if (pane === null) {
      if (!t.scrollEl.hidden) {
        t.scrollTop = t.scrollEl.scrollTop;
        t.scrollEl.hidden = true;
        t.viewer.releasePages();
      }
    } else {
      t.scrollEl.style.gridColumn = pane === 1 ? "3" : "1";
      if (t.scrollEl.hidden) {
        t.scrollEl.hidden = false;
        t.scrollEl.scrollTop = t.scrollTop;
      }
    }
    t.scrollEl.classList.toggle("pane-focused", split && t === cur);
    const inPane = split && pane !== null;
    if (inPane && !t.inSplitPane) t.fitOnSplit = true;
    if (!inPane && t.inSplitPane) await leaveSplitPane(t);
    t.inSplitPane = inPane;
  }
  setWelcomeVisible(docs.size === 0);
  renderTabs();
  refreshChrome();

  for (const t of docs.values()) {
    // Asked again each time: a tab may have been shown during an await.
    if (!model.loaded().has(t.id) && t !== presenting && !t.ocr && !t.cleaning && t.viewer.isLoaded() && !t.loading) {
      t.view = t.viewer.viewState;
      await t.viewer.close();
    }
  }
  for (const id of model.visible()) {
    const t = docs.get(id);
    if (t && !t.viewer.isLoaded() && !t.loading) void ensureLoaded(t);
    else if (t) {
      if (t.pendingScale !== null && t.viewer.isLoaded()) {
        const s = t.pendingScale;
        t.pendingScale = null;
        await t.viewer.setScale(s);
        if (t === cur) toolbar.updateZoom(s);
      }
      await fitToPane(t);
    }
  }
}

/**
 * Side by side, a document placed in a pane at a zoom where its page is wider
 * than the pane is fitted to the pane's width (a page cut off at 100 % in half
 * a window). Once, when it arrives: zooming in the pane afterwards is kept.
 */
async function fitToPane(tab: DocTab): Promise<void> {
  if (!tab.fitOnSplit || !tab.viewer.isLoaded() || tab.scrollEl.clientWidth === 0) return;
  tab.fitOnSplit = false;
  if (tab.fitMode !== "none") return;
  const v = tab.viewer;
  if (v.pageWidthPt * v.scale <= tab.scrollEl.clientWidth - 40) return;
  tab.splitRestore = { scale: v.scale };
  tab.fitMode = "fit-width";
  await applyFitMode(tab);
  if (tab === cur) toolbar.updateFitMode(tab.fitMode);
}

/** Out of the side-by-side view: the zoom it had before being fitted to its pane, unless changed since. */
async function leaveSplitPane(tab: DocTab): Promise<void> {
  tab.fitOnSplit = false;
  const restore = tab.splitRestore;
  tab.splitRestore = null;
  if (!restore || tab.fitMode !== "fit-width") return;
  tab.fitMode = "none";
  if (!tab.viewer.isLoaded()) tab.view = { ...tab.view, scale: restore.scale };
  else if (tab.scrollEl.hidden) tab.pendingScale = restore.scale;
  else await tab.viewer.setScale(restore.scale);
  if (tab === cur) { toolbar.updateFitMode(tab.fitMode); toolbar.updateZoom(tab.viewer.scale); }
}

/** Opens a tab's document again (it was unloaded, or the tab came from another window). */
function ensureLoaded(tab: DocTab): Promise<void> {
  if (tab.viewer.isLoaded()) return Promise.resolve();
  if (!tab.loading) {
    tab.loading = (async () => {
      try {
        // A protected document is shown from its unlocked copy: no password here.
        await tab.viewer.load(tab.loadPath, tab.view);
        if (tab.fitMode !== "none") await applyFitMode(tab);
        await fitToPane(tab);
        void detectScan(tab);
      } catch (err) {
        showToast(`Could not open file: ${errorText(err)}`, true);
      } finally {
        tab.loading = null;
      }
      if (tab === cur) refreshChrome();
    })();
  }
  return tab.loading;
}

async function activateTab(id: string): Promise<void> {
  if (!docs.has(id) || id === model.active) {
    if (docs.has(id)) docs.get(id)!.scrollEl.focus({ preventScroll: true });
    return;
  }
  if (!(await confirmDiscardPages())) return;
  pageManagerModal.close();
  model.activate(id);
  await syncView();
}

async function splitRight(id: string): Promise<void> {
  if (!(await confirmDiscardPages())) return;
  pageManagerModal.close();
  if (!model.splitRight(id)) { showToast(tr().splitNeedsTwo ?? "Open another document to show two side by side."); return; }
  await syncView();
}

async function toggleSplit(): Promise<void> {
  if (!model.split && model.count < 2) { showToast(tr().splitNeedsTwo ?? "Open another document to show two side by side."); return; }
  if (!(await confirmDiscardPages())) return;
  pageManagerModal.close();
  model.toggleSplit();
  await syncView();
}

/**
 * Opens a file in a new tab, or shows the tab (in this window or another)
 * that already holds it: a file is never open twice.
 */
async function openPath(path: string, knownPassword?: string): Promise<void> {
  const id = newTabId(windowLabel);
  let elsewhere: { window: string; tab: string } | null;
  try {
    elsewhere = await claimFile(path, id);
  } catch {
    // Browser preview: no Rust, compare paths in this window only.
    const same = [...docs.values()].find(t => t.filePath.toLowerCase() === path.toLowerCase());
    elsewhere = same ? { window: windowLabel, tab: same.id } : null;
  }
  if (elsewhere) {
    // In another window, Rust brings it to the front.
    if (elsewhere.window === windowLabel) await activateTab(elsewhere.tab);
    return;
  }
  if (!(await confirmDiscardPages())) { void releaseFile(id).catch(() => {}); return; }
  pageManagerModal.close();
  const tab = new DocTab(id, path);
  // A new tab opens at the zoom of the one in front.
  if (cur !== noTab) {
    tab.fitMode = cur.fitMode;
    tab.view = { scale: cur.currentView().scale, rotation: 0, page: 1 };
  }
  setupTab(tab);
  model.add(id);
  const opening = (async () => {
    const kind = kindOf(path);
    // A CBR goes to the backend too: it says why it cannot be opened yet.
    const source = kind === "image" || kind === "comic" || /\.cbr$/i.test(path)
      ? await convertForTab(tab, path, kind === "image" ? "image" : "comic")
      : await unlockIfProtected(tab, path, knownPassword);
    return source !== null && openDocument(tab, source, path);
  })();
  tab.loading = opening.then(() => {});
  await syncView();
  const ok = await opening;
  tab.loading = null;
  if (!ok) await discardTab(tab);
  else if (tab === cur) refreshChrome();
}

/** Asks what to do with a tab's unsaved changes before it closes. */
async function askSaveTab(tab: DocTab): Promise<"save" | "discard" | "cancel"> {
  const t = tr();
  const name = splitPath(tab.filePath)[0];
  const msg = (t.unsavedOneMessage ?? "{name} has unsaved changes. Save them before closing?").replace("{name}", name);
  const yes = t.unsavedSave ?? "Save";
  const no = t.unsavedDiscard ?? "Don't save";
  const cancel = t.unsavedCancel ?? "Cancel";
  try {
    const r = await message(msg, { title: t.unsavedTitle ?? "Unsaved changes", kind: "warning", buttons: { yes, no, cancel } });
    if (r === yes || r === "Yes") return "save";
    if (r === no || r === "No") return "discard";
    return "cancel";
  } catch {
    return window.confirm(msg) ? "save" : "discard"; // browser preview
  }
}

/** Closes a tab, asking first when it has unsaved changes. False when the user kept it. */
async function closeTab(id: string): Promise<boolean> {
  const tab = docs.get(id);
  if (!tab) return true;
  if (tab.dirty) {
    await activateTab(id);
    const choice = await askSaveTab(tab);
    if (choice === "cancel") return false;
    if (choice === "save" && !(await saveFile(false, tab))) return false;
  }
  if (tab === cur && !(await confirmDiscardPages())) return false;
  if (tab === cur) pageManagerModal.close();
  await discardTab(tab);
  return true;
}

async function closeOtherTabs(id: string): Promise<void> {
  for (const other of [...model.tabs]) {
    if (other !== id && !(await closeTab(other))) return;
  }
}

/** Removes a tab without asking (closed, or moved to another window: then its file stays claimed). */
async function discardTab(tab: DocTab, release = true): Promise<void> {
  tab.closed = true;
  tab.ocr?.ctrl.abort();
  tab.cleaning?.abort();
  redactTool.forget(tab.id);
  model.remove(tab.id);
  docs.delete(tab.id);
  if (release) void releaseFile(tab.id).catch(() => {});
  tab.scrollEl.remove();
  // Let a load under way finish first, or its document would stay open.
  if (tab.loading) await tab.loading.catch(() => {});
  await tab.viewer.close();
  if (release) void discardUnlocked(tab.id).catch(() => {});
  await syncView();
  updateCloseGuard();
}

/**
 * Moves a tab to the window under the drop point, or to a new window there
 * (`newWindow`: from the tab's menu). It takes everything with it, unsaved
 * changes and undo history included.
 */
async function detachTab(id: string, x: number, y: number, newWindow: boolean): Promise<void> {
  const tab = docs.get(id);
  if (!tab || tab.loading) return;
  const alone = docs.size === 1;
  if (newWindow && alone) return; // it already has its own window
  if (tab === cur && !(await confirmDiscardPages())) return;
  if (tab === cur) pageManagerModal.close();
  if (newWindow) {
    // Cascade from this window.
    const dpr = window.devicePixelRatio || 1;
    x = (window.screenX + 180) * dpr;
    y = (window.screenY + 50) * dpr;
  }
  try {
    await moveTab(id, tab.snapshot(), x, y, newWindow);
  } catch (err) {
    showToast(errorText(err), true);
    return;
  }
  await discardTab(tab, false);
  // Its last tab went to another window: this one is no longer needed.
  if (alone) await appWindow.destroy();
}

/** A tab moved here from another window. */
async function adoptTab(snapshot: unknown): Promise<void> {
  if (!DocTab.isSnapshot(snapshot)) return;
  const s: TabSnapshot = snapshot;
  if (docs.has(s.id)) { await activateTab(s.id); return; }
  // The other window has already let it go: never refuse it. With page
  // changes pending here, it waits behind the tab in front.
  const busy = pageManagerModal.isOpen() && pageManagerModal.hasChanges();
  if (!busy) pageManagerModal.close();
  const tab = DocTab.fromSnapshot(s);
  setupTab(tab);
  model.add(tab.id, undefined, !busy);
  await syncView();
  updateCloseGuard();
}

/** Does what Rust queued for this window: open files, adopt or show tabs. */
let inboxChain: Promise<void> = Promise.resolve();
function drainInbox(): Promise<void> {
  inboxChain = inboxChain.then(async () => {
    let items: InboxItem[];
    try { items = await takeInbox(); } catch { return; }
    for (const item of items) {
      if (item.kind === "open") await openPath(item.path);
      else if (item.kind === "adopt") await adoptTab(item.tab);
      else if (item.kind === "focus") await activateTab(item.tab);
    }
  });
  return inboxChain;
}

// ── Split view: the splitter and the close button ─────────────────────────────

{
  const splitter = document.getElementById("pane-splitter")!;
  splitter.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    splitter.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const r = panesEl.getBoundingClientRect();
      const f = Math.min(0.8, Math.max(0.2, (ev.clientX - r.left) / r.width));
      panesEl.style.setProperty("--split-left", `${f}fr`);
      panesEl.style.setProperty("--split-right", `${1 - f}fr`);
    };
    const up = () => {
      splitter.removeEventListener("pointermove", move);
      splitter.removeEventListener("pointerup", up);
    };
    splitter.addEventListener("pointermove", move);
    splitter.addEventListener("pointerup", up);
  });
  splitter.addEventListener("dblclick", () => {
    panesEl.style.removeProperty("--split-left");
    panesEl.style.removeProperty("--split-right");
  });
  document.getElementById("split-close")!.addEventListener("click", () => {
    // Closes the right pane; its tab stays open.
    if (!model.split) return;
    model.focusPane(0);
    model.unsplit();
    void syncView();
  });
}

// ── Per-page overlay event wiring ─────────────────────────────────────────────

function wirePageOverlay(pv: PdfPageView, tab: DocTab): void {
  const ov = pv.overlay;
  const { store, history } = tab;

  ov.onAnnotationCreated((ann: Annotation) => {
    // An image or a comic is read-only (a tool left on from another tab).
    if (!writable("annotate", tab)) {
      // Drop the shape just drawn: the page shows its stored annotations again (none).
      if (pv.rendered && pv.viewport) {
        ov.syncToPage(pv.pageNum, tab.viewer.scale, pv.viewport.height / tab.viewer.scale, store.getForPage(pv.pageNum), pv.viewport);
      }
      toolbar.clearActiveTool();
      return;
    }
    history.push(store.getAll());
    store.add(ann);
    setDirty(true, tab);
    // A highlighter stays in hand: mark one passage after another; a pen
    // too: draw stroke after stroke.
    if (ann.kind !== "markup" && ann.kind !== "ink") toolbar.clearActiveTool();
  });

  ov.onBeforeModify(() => history.push(store.getAll()));

  ov.onAnnotationMoved(() => setDirty(true, tab));

  ov.onAnnotationRemoved((ann: Annotation) => {
    store.removeRef(ann);
    setDirty(true, tab);
  });

  ov.onAnnotationReordered((ann: Annotation, dir) => {
    if (dir === "front") store.bringToFront(ann);
    else store.sendToBack(ann);
    setDirty(true, tab);
  });

  ov.onTextAnnotationSelected((ann: TextAnnotation | null) => {
    editingTextAnn = ann;
    if (ann) {
      editingShapeAnn = null;
      toolbar.showTextStyles(ann);
      toolbar.hideShapeStyles();
    } else if (ov.currentTool !== "text") {
      toolbar.hideTextStyles();
    }
  });

  ov.onMarkupAnnotationSelected((ann: MarkupAnnotation | null) => {
    editingMarkupAnn = ann;
    if (ann) {
      editingTextAnn = null;
      editingShapeAnn = null;
      toolbar.hideTextStyles();
      toolbar.hideShapeStyles();
      toolbar.showMarkupStyles(ann.style, ann.color, false);
    } else if (isMarkupTool(toolState.tool)) {
      toolbar.showMarkupStyles(toolState.tool, toolState.markupColors[toolState.tool]);
    } else {
      toolbar.hideMarkupStyles();
    }
  });

  ov.onInkAnnotationSelected((ann: InkAnnotation | null) => {
    editingInkAnn = ann;
    if (ann) {
      editingTextAnn = null;
      editingShapeAnn = null;
      editingMarkupAnn = null;
      toolbar.showInkStyles({ color: ann.color, inkWidth: ann.strokeWidth, inkNib: ann.nib ?? "round" }, null);
    } else if (isInkTool(toolState.tool)) {
      toolbar.showInkStyles(toolState, toolState.tool);
    } else {
      toolbar.hideInkStyles();
    }
  });

  ov.onShapeAnnotationSelected((ann: RectAnnotation | CircleAnnotation | null) => {
    editingShapeAnn = ann;
    if (ann) {
      editingTextAnn = null;
      toolbar.showShapeStyles(ann);
      toolbar.hideTextStyles();
    } else if (ov.currentTool !== "rect" && ov.currentTool !== "circle") {
      toolbar.hideShapeStyles();
    }
  });
}


// ── Translations ──────────────────────────────────────────────────────────────

{
  const t = getTranslations(settingsModal.getSettings().language);
  toolbar.applyTranslations(t);
  titleBar.applyTranslations(t);
  tabStrip.applyTranslations(t);
  rail.applyTranslations(t);
  compressModal.applyTranslations(t);
  pageManagerModal.applyTranslations(t);
  printModal.applyTranslations(t);
  splitModal.applyTranslations(t);
  mergeModal.applyTranslations(t);
  imagesSheet.applyTranslations(t);
  exportSheet.applyTranslations(t);
  slideshowModal.applyTranslations(t);
  slideshow.applyTranslations(t);
  sigModal.applyTranslations(t);
  setNoteStrings(t);
  applyTranslationsToDOM(t);
  ocrBar.applyTranslations(t);
  sigBar.applyTranslations();
  redactTool.setTranslations(t);
  fitHeadline();
}
settingsModal.onChange(s => {
  themeController.setMode(s.theme);
  const t = getTranslations(s.language);
  toolbar.applyTranslations(t);
  titleBar.applyTranslations(t);
  tabStrip.applyTranslations(t);
  rail.applyTranslations(t);
  compressModal.applyTranslations(t);
  pageManagerModal.applyTranslations(t);
  printModal.applyTranslations(t);
  splitModal.applyTranslations(t);
  mergeModal.applyTranslations(t);
  imagesSheet.applyTranslations(t);
  exportSheet.applyTranslations(t);
  slideshowModal.applyTranslations(t);
  slideshow.applyTranslations(t);
  sigModal.applyTranslations(t);
  setNoteStrings(t);
  applyTranslationsToDOM(t);
  ocrBar.applyTranslations(t);
  sigBar.applyTranslations();
  redactTool.setTranslations(t);
  fitHeadline();
});

/**
 * The welcome headline is set very large; in languages with long words
 * (Tamil, German…) its longest line may not fit the panel: shrink it until
 * it does.
 */
function fitHeadline(): void {
  const h = document.querySelector<HTMLElement>(".wl-headline");
  if (!h || h.offsetParent === null) return;
  h.style.fontSize = "";
  let size = parseFloat(getComputedStyle(h).fontSize);
  while (h.scrollWidth > h.clientWidth + 1 && size > 28) {
    size -= 2;
    h.style.fontSize = `${size}px`;
  }
}
window.addEventListener("resize", fitHeadline);
document.fonts?.ready.then(fitHeadline).catch(() => {});

// ── Startup handling ──────────────────────────────────────────────────────────

(async () => {
  try {
    const boot = await bootWindow();
    windowLabel = boot.label;
    if (boot.role === "print") {
      await runPrintMode();
      return;
    }
    // Files opened from Explorer, tabs dropped here from another window…
    await appWindow.listen("inbox", () => void drainInbox());
    await drainInbox();
  } catch {
    // Not running in Tauri (browser preview) — skip
  }
})();

/**
 * `--print` mode (Explorer's Print verb, one or several files): print every
 * queued file to the default printer, report failures in one dialog, close.
 */
async function runPrintMode(): Promise<void> {
  document.body.classList.add("print-mode");
  setWelcomeVisible(false);
  const status = document.createElement("div");
  status.className = "print-mode-status";
  document.body.appendChild(status);

  let printed = 0;
  // A viewer of its own, off screen: this window shows only the status line.
  const holder = document.createElement("div");
  holder.className = "viewer-scroll";
  holder.style.cssText = "position:fixed;left:-10000px;top:0;width:800px;height:600px;";
  document.body.appendChild(holder);
  const viewer = new PdfViewer(holder);
  try {
    await runPrintSession({
      takeJobs: takePrintJobs,
      finish: finishPrintSession,
      onProgress: (done, total, path) => {
        status.textContent = `Printing ${done + 1} of ${total}: ${fileName(path)}`;
      },
      printFile: async (path) => {
        // Load the file itself (not the annotation-stripped display copy used
        // for editing) so annotations are printed, and let errors propagate
        // instead of ending up in a toast nobody sees.
        try {
          await viewer.load(path);
        } catch (err) {
          throw new Error(describeLoadError(err));
        }
        const pages = await viewer.renderAllPagesForPrint(200);
        if (pages.length === 0) throw new Error("The PDF has no pages to print.");
        await printPages(pages);
        printed++;
      },
      // Shown while the queue is still open: files handed over meanwhile are
      // printed by this session once the dialog is dismissed.
      report: async (failures) => {
        const text = failureReport(failures, printed);
        status.textContent = "";
        try {
          await message(text, { title: "PDF Rider — printing failed", kind: "error" });
        } catch {
          status.textContent = text; // the dialog could not open: keep the report visible
          await new Promise(r => setTimeout(r, 15000));
        }
      },
    });
  } finally {
    await appWindow.close();
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const toaster = new Toaster(document.getElementById("toast")!);

/** The translations of the language chosen in Settings. */
function tr() {
  return getTranslations(settingsModal.getSettings().language);
}

// The Microsoft Store rating prompt (#41): Store build only, after a task
// that worked, rarely (rules in store-rating.ts).
const ratingPrompt = new RatingPrompt(document.getElementById("rating-prompt")!, (answer) => {
  ratingPrompter.answer(answer);
  if (answer === "rated") void requestStoreRating().catch(() => { /* the dialog is the Store's: nothing to report */ });
});
const ratingPrompter = new RatingPrompter(localStorage, storeRatingAvailable, () => {
  const t = tr();
  ratingPrompt.show({
    prompt: t.ratingPrompt ?? "",
    rate: t.ratingRate ?? "",
    never: t.ratingNever ?? "",
    dismiss: t.toastDismiss ?? "Dismiss",
  });
});
/** A task worked (signed document saved, merge, text recognition): may lead to the rating prompt. */
function taskSucceeded(): void {
  void ratingPrompter.taskSucceeded();
}

function showToast(msg: string, isError = false, extra: Omit<ToastOptions, "message" | "error"> = {}): void {
  toaster.setLabels({ dismiss: tr().toastDismiss });
  toaster.show({ message: msg, error: isError, ...extra });
}

function setDirty(val: boolean, tab: DocTab = cur): void {
  if (tab === noTab) return;
  const changed = tab.dirty !== val;
  tab.dirty = val;
  if (tab === cur) toolbar.setDirty(val);
  if (changed) renderTabs();
  updateCloseGuard();
}

/** Tabs of this window with unsaved changes. */
function dirtyTabs(): DocTab[] {
  return model.tabs.map(id => docs.get(id)!).filter(t => t.dirty);
}

function updateCloseGuard(): void {
  if (dirtyTabs().length > 0) void registerCloseGuard();
  else unregisterCloseGuard();
}

let closeGuardBusy = false;

async function registerCloseGuard(): Promise<void> {
  // guardRegistering is a synchronous flag that prevents a second async call
  // from registering a second listener before the first await resolves.
  if (unlistenClose || guardRegistering) return;
  guardRegistering = true;
  try {
    unlistenClose = await appWindow.onCloseRequested(async (event) => {
      const dirty = dirtyTabs();
      if (dirty.length === 0) { return; }
      event.preventDefault();
      // The dialog is already open (e.g. close clicked twice): keep it.
      if (closeGuardBusy) return;
      closeGuardBusy = true;
      try {
        if (await confirmCloseWindow(dirty)) await appWindow.destroy();
      } finally {
        closeGuardBusy = false;
      }
    });
  } finally {
    guardRegistering = false;
  }
}

function unregisterCloseGuard(): void {
  unlistenClose?.();
  unlistenClose = null;
}

// ── Edit text (#66) ───────────────────────────────────────────────────────────

/** The editable text of a page of the file the tab shows (asked once per page and file). */
function pageTextOf(tab: DocTab, page: number): Promise<PageText> {
  const path = tab.loadPath;
  if (!tab.pageText || tab.pageText.path !== path) tab.pageText = { path, pages: new Map() };
  const pages = tab.pageText.pages;
  let text = pages.get(page);
  if (!text) {
    text = listPageText(path, page);
    text.catch(() => pages.delete(page));
    pages.set(page, text);
  }
  return text;
}

/** Builds the Edit text layer of a drawn page, or removes it outside the mode. */
async function refreshTextEditLayer(tab: DocTab, pv: PdfPageView, focusRun?: number): Promise<void> {
  if (toolState.tool !== "editText" || !pv.rendered || !pv.viewport || tab.closed) {
    removeTextEditLayer(pv.wrapper);
    return;
  }
  let text: PageText;
  try {
    text = await pageTextOf(tab, pv.pageNum);
  } catch {
    removeTextEditLayer(pv.wrapper);
    return;
  }
  if (toolState.tool !== "editText" || !pv.rendered || tab.closed) return;
  const t = tr();
  if (text.signed && !tab.signedWarned) {
    tab.signedWarned = true;
    showToast(t.editTextSigned ?? "This PDF is digitally signed: editing its text invalidates the signature.", true);
  }
  buildTextEditLayer(pv, text, {
    t,
    focusRun,
    edits: tab.store.getForPage(pv.pageNum).filter((a): a is TextEditAnnotation => a.kind === "textEdit"),
    onCommit: (edit) => {
      tab.history.push(tab.store.getAll());
      tab.store.replaceAll(withTextEdit(tab.store.getAll(), edit));
      setDirty(true, tab);
      if (tab === cur) syncAllPageOverlays();
      void refreshTextEditLayer(tab, pv, edit.run);
    },
    onRefused: (chars) => showToast((t.editTextRefused ?? "These characters cannot be written in this document's font: {chars}").replace("{chars}", chars), true),
    onNotice: (kind) => showToast(kind === "fallback"
      ? t.editTextFallback ?? "Some characters are not in this document's font: this line uses a similar font."
      : t.editTextInvisible ?? "This text was recognised from a scan and is invisible: only the searchable text changes."),
  });
}

function refreshTextEditLayers(tab: DocTab = cur): void {
  for (const pv of tab.viewer.pageViews) void refreshTextEditLayer(tab, pv);
}

/** Edit text was picked: how it works, and a word when the page in view has nothing to edit. */
function enterEditText(): void {
  const t = tr();
  showToast(t.editTextHint ?? "Click a line, or move to it with Tab and press Enter, to change its text.");
  const tab = cur;
  if (!tab.viewer.isLoaded()) return;
  pageTextOf(tab, tab.viewer.currentPage).then((text) => {
    if (text.runs.length === 0 && toolState.tool === "editText") {
      showToast(t.editTextNone ?? "No text on this page can be edited.");
    }
  }, () => {});
}

/** After a save that changed the page text: the tab shows the saved file (protected: unlocked again). */
async function reopenSaved(tab: DocTab, saved: string): Promise<void> {
  tab.view = tab.currentView();
  const scroll = tab.scrollEl.scrollTop;
  const source = await unlockIfProtected(tab, saved, tab.protection?.password);
  if (source === null || !(await openDocument(tab, source, saved))) return;
  tab.scrollEl.scrollTop = scroll;
  if (tab === cur) refreshChrome();
}

/** A save error, in the user's words when it comes from a text edit. */
function textEditError(msg: string): string {
  const t = tr();
  if (msg.includes("TEXT_EDIT_STALE")) return t.editTextStale ?? msg;
  if (msg.includes("TEXT_EDIT_UNSAFE")) return t.editTextUnsafe ?? msg;
  const refused = /TEXT_EDIT_UNSUPPORTED_CHARS: (.*)$/.exec(msg);
  if (refused) return (t.editTextRefused ?? msg).replace("{chars}", refused[1]);
  return msg;
}

/** Re-sync annotation overlays for all currently-rendered pages. */
function syncAllPageOverlays(): void {
  for (const pv of cur.viewer.pageViews) {
    if (!pv.rendered || !pv.viewport) continue;
    pv.overlay.syncToPage(
      pv.pageNum,
      cur.viewer.scale,
      pv.viewport.height / cur.viewer.scale,
      cur.store.getForPage(pv.pageNum),
      pv.viewport
    );
  }
}

/**
 * One dialog for every modified document of the window: save them all,
 * discard them all, or keep the window open. True when it may close.
 */
async function confirmCloseWindow(dirty: DocTab[]): Promise<boolean> {
  const t = tr();
  let choice: "save" | "discard" | "cancel";
  if (dirty.length === 1) {
    await activateTab(dirty[0].id);
    choice = await askSaveTab(dirty[0]);
  } else {
    const list = dirty.map(d => `• ${splitPath(d.filePath)[0]}`).join("\n");
    const msg = (t.unsavedManyMessage ?? "These documents have unsaved changes:\n{list}\n\nSave them before closing?").replace("{list}", list);
    const yes = t.unsavedSaveAll ?? "Save all";
    const no = t.unsavedDiscardAll ?? "Discard all";
    const cancel = t.unsavedCancel ?? "Cancel";
    const r = await message(msg, { title: t.unsavedTitle ?? "Unsaved changes", kind: "warning", buttons: { yes, no, cancel } });
    choice = r === yes || r === "Yes" ? "save" : r === no || r === "No" ? "discard" : "cancel";
  }
  if (choice === "cancel") return false;
  if (choice === "save") {
    for (const d of dirty) {
      await activateTab(d.id);
      if (!(await saveFile(false, d))) return false; // the failure is shown; the window stays
    }
  }
  return true;
}

// ── Load / Save ───────────────────────────────────────────────────────────────

function setWelcomeVisible(visible: boolean): void {
  const el = document.getElementById("welcome-screen");
  if (el) el.classList.toggle("hidden", !visible);
}

/**
 * Opens `path` in `tab`: its editable annotations, a display copy without
 * their appearance streams, then the pages. `asPath`: the file the tab stands
 * for when `path` is a working copy (Manage pages). False when it could not
 * be opened (reported).
 */
async function openDocument(tab: DocTab, path: string, asPath: string = path): Promise<boolean> {
  try {
    tab.store.clear();
    tab.formValues.clear();
    // Pages may have moved (Manage pages writes the same working file): ask again.
    tab.pageText = null;

    // Read annotations BEFORE viewer.load() so IntersectionObserver finds them populated
    const saved = await readAnnotations(path);
    for (const ann of saved) tab.store.add(ann);

    if (saved.length > 0) {
      const tmp  = await tempDir();
      const base = await basename(path);
      // One copy per tab: two tabs may hold files of the same name.
      const dp   = `${tmp}${tempPrefix(tab)}display-${tab.id}-${base}`;
      await stripAnnotationStreams(path, dp);
      tab.displayFilePath = dp;
    } else {
      tab.displayFilePath = path === asPath ? null : path;
    }
    tab.filePath = asPath;
    if (path === asPath) tab.outputPath = null;

    try {
      await tab.viewer.load(tab.loadPath, tab.view);
    } catch (err: unknown) {
      // Protected in a way the backend could not tell (it unlocks what it can read)
      if (!String(err).includes("PasswordException")) throw err;
      showToast((tr().passwordOpenFailed ?? "Could not open {name}.").replace("{name}", fileNameOf(asPath)), true);
      return false;
    }
    // The unlocked copies this one replaces
    if (tab.protection) void discardUnlocked(tab.id, [tab.loadPath]).catch(() => {});

    tab.history.clear();
    setDirty(false, tab);
    if (tab.fitMode !== "none") await applyFitMode(tab);
    tab.scanned = null;
    void detectScan(tab);
    void detectSignatures(tab);
    return true;
  } catch (err: unknown) {
    showToast(`Could not open file: ${String(err)}`, true);
    return false;
  }
}

/** File › Open, the "+" of the tab bar, Ctrl+O: each chosen file in its own tab. */
async function openFile(): Promise<void> {
  let paths: string[];
  const t = tr();
  try {
    paths = await openDocumentsDialog({ all: t.openFilterAll, pdf: t.openFilterPdf, images: t.openFilterImages, comics: t.openFilterComics });
  } catch { return; }
  for (const p of paths) await openPath(p);
}

/** Saves a tab's document (to its file, or where Save As pointed it). True when saved. */
async function saveFile(forceDialog: boolean, tab: DocTab = cur): Promise<boolean> {
  if (!tab.filePath) return false;
  // Saving rewrites the file: its certificate signatures would no longer be valid.
  if (!(await confirmBreakSignatures(tab))) return false;
  let target: string;
  // An image or a comic is saved as a PDF beside it, never over it.
  // Edited text (#66) goes to a copy first: the original is kept unless chosen.
  const textEdited = hasTextEdits(tab.store.getAll()) || tab.textEditsUnsaved;
  const keepOriginal = !forceDialog && !tab.converted && textEdited
    && !(tab.editedCopy && samePath(tab.editedCopy, tab.outputPath ?? tab.filePath));
  if (forceDialog || tab.converted || keepOriginal) {
    const picked = tab.converted
      ? await savePdfDialog(pdfNameFor(tab.filePath), { inOriginalFolder: true })
      : await savePdfDialog(keepOriginal ? editedCopyPath(tab.filePath, tr().editTextSuffix ?? "edited") : tab.filePath);
    if (!picked) return false;
    // Never write over a file open in another tab (of any window).
    let other: { window: string; tab: string } | null = null;
    try { other = await fileOpenElsewhere(picked, tab.id); } catch { /* browser preview */ }
    if (other) {
      showToast((tr().saveAsOpenElsewhere ?? "{name} is open in another tab. Close it first, or save under another name.")
        .replace("{name}", splitPath(picked)[0]), true);
      return false;
    }
    tab.outputPath = picked;
    target = picked;
  } else {
    target = tab.outputPath ?? tab.filePath;
  }
  try {
    const fv: FormFieldValue[] = [...tab.formValues.entries()].map(([name, value]) => ({ name, value }));
    const view = tab.currentView();
    await saveAnnotatedPdf(tab.loadPath, target, tab.store.getAll(), view.rotation, fv, tab.lock);
    tab.filePath = target;
    // Now a PDF: every tool works on it.
    tab.converted = null;
    // The tab now holds the file it saved to (its identity may change when it is rewritten).
    void claimFile(target, tab.id).catch(() => {});
    if (tab === cur) refreshDocName();
    setDirty(false, tab);
    void detectSignatures(tab);
    // Each signing counts once, however many times the document is saved after.
    if (tab.signedSinceSave) { tab.signedSinceSave = false; taskSucceeded(); }
    // The page content changed: show the saved file itself (its edits are in it now).
    if (textEdited) {
      tab.editedCopy = target;
      tab.textEditsUnsaved = false;
      await reopenSaved(tab, target);
    }
    const t = tr();
    showToast(splitPath(target)[0], false, {
      lead: t.toastSaved ?? "Saved.",
      action: { label: t.toastShowInFolder ?? "Show in folder", run: () => void runOrReport(() => showInFolder(target), msg => showToast(msg, true)) },
    });
    return true;
  } catch (err: unknown) {
    const t = tr();
    showToast(textEditError(errorText(err)), true, {
      lead: t.toastSaveFailed ?? "Could not save.",
      action: { label: t.btnSaveAs, run: () => void saveFile(true, tab) },
    });
    return false;
  }
}

/**
 * Save a flattened copy: annotations and filled form fields burned into the
 * pages, no longer editable. Always a new file ("name - flattened.pdf" by
 * default); the open document keeps its editable annotations.
 */
async function flattenFile(): Promise<void> {
  const tab = cur;
  if (!tab.filePath) return;
  const t = tr();
  const suffix = t.flattenSuffix ?? "flattened";
  const suggested = tab.filePath.replace(/\.pdf$/i, "") + ` - ${suffix}.pdf`;
  const target = await savePdfDialog(suggested);
  if (!target) return;
  try {
    const fv: FormFieldValue[] = [...tab.formValues.entries()].map(([name, value]) => ({ name, value }));
    await flattenPdf(tab.loadPath, target, tab.store.getAll(), tab.currentView().rotation, fv, tab.lock);
    showToast(splitPath(target)[0], false, {
      lead: t.flattenDone ?? "Flattened copy saved.",
      action: { label: t.toastShowInFolder ?? "Show in folder", run: () => void runOrReport(() => showInFolder(target), msg => showToast(msg, true)) },
    });
  } catch (err: unknown) {
    const msg = errorText(err);
    showToast(msg.includes("FLATTEN_UNSAFE") ? (t.flattenUnsafe ?? msg) : msg, true, {
      lead: t.flattenFailed ?? "Could not flatten the PDF.",
    });
  }
}

// ── Password-protected documents ──────────────────────────────────────────────
// A protected document is shown and edited from an unlocked (decrypted) copy
// in the temp folder; every file written from it gets its protection back
// (`tab.lock`, pdf/protect.rs). The copies are deleted with the tab. The
// password stays in memory (the tab's `protection`): it is never logged,
// stored or sent anywhere.

/** Names of a tab's working copies in the temp folder: decrypted ones are marked to be deleted. */
function tempPrefix(tab: DocTab): string {
  return tab.protection ? "pdf-rider-unlocked-" : "pdf-rider-";
}

async function unlockedPath(tab: DocTab, kind: string, of: string): Promise<string> {
  return `${await tempDir()}pdf-rider-unlocked-${kind}-${tab.id}-${Date.now()}-${await basename(of)}`;
}

/**
 * For a protected file: asks its password (unless it opens without one or
 * `knownPassword` opens it), writes its unlocked copy and returns it; the
 * file itself when it is not protected; null when cancelled or failed
 * (reported).
 */
async function unlockIfProtected(tab: DocTab, path: string, knownPassword?: string): Promise<string | null> {
  let info: LockInfo | null;
  try {
    info = await pdfLockInfo(path);
  } catch {
    return path; // not readable here: the viewer tells
  }
  if (!info?.encrypted) return path; // (no answer: the browser preview)
  const t = tr();
  const name = fileNameOf(path);
  const out = await unlockedPath(tab, "open", path);
  const state = { owner: false, failure: null as string | null };
  const attempt = async (pw: string): Promise<PasswordCheckResult> => {
    try {
      state.owner = (await unlockPdf(path, pw, out)).owner;
      return "ok";
    } catch (err) {
      const msg = errorText(err);
      if (msg.includes(WRONG_PASSWORD)) return "wrong";
      state.failure = msg;
      return "failed";
    }
  };
  const failed = (): null => {
    showToast(state.failure ?? "", true, { lead: (t.passwordOpenFailed ?? "Could not open {name}.").replace("{name}", name) });
    return null;
  };
  let password = info.needsPassword ? null : "";
  if (password === "" && (await attempt("")) !== "ok") return failed();
  if (password === null && knownPassword !== undefined && (await attempt(knownPassword)) === "ok") password = knownPassword;
  if (password === null) {
    if (tab.closed) return null;
    password = await passwordDialog.ask({
      title: t.passwordTitle ?? "Password required",
      lede: (t.passwordLede ?? "{name} is protected by a password. Enter it to open the document.").replace("{name}", name),
      label: t.passwordLabel ?? "Password",
      submit: t.passwordOpen ?? "Open",
      wrong: t.passwordWrong ?? "Wrong password.",
      empty: t.passwordEmpty ?? "Enter the password.",
      check: attempt,
    });
    if (password === null) return state.failure ? failed() : null;
  }
  if (tab.closed) { void removeUnlocked(out).catch(() => {}); return null; }
  tab.protection = { password, restricted: info.restricted, owner: state.owner };
  showToast(t.protectedNote ?? "Password-protected: the files you save from it keep the password.");
  return out;
}

// ── Images and comics (#69) ───────────────────────────────────────────────────
// An image or a comic archive is converted into a PDF in the temp folder (a
// working copy deleted with the tab, like the unlocked ones), which the tab
// shows read-only. Save writes that PDF beside the original (Save as PDF),
// after which the tab is a PDF like any other.

/** Converts `path` for `tab`; the PDF to show, or null when it failed (said why) or the tab closed. */
async function convertForTab(tab: DocTab, path: string, kind: "image" | "comic"): Promise<string | null> {
  const out = `${await tempDir()}pdf-rider-unlocked-converted-${tab.id}-${Date.now()}-${await basename(path)}.pdf`;
  try {
    const result = await openAsPdf(path, out);
    if (tab.closed) { void removeUnlocked(out).catch(() => {}); return null; }
    tab.converted = kind;
    if (result.skipped > 0) {
      showToast(plural(tr(), "formatSkippedOne", "formatSkippedOther", result.skipped, { name: fileNameOf(path) }), true);
    }
    return out;
  } catch (err) {
    reportOpenFailure(path, err);
    return null;
  }
}

/** Says why `path` could not be opened, in the interface language when the reason is known. */
function reportOpenFailure(path: string, err: unknown): void {
  const t = tr();
  const key = formatErrorKey(errorText(err));
  showToast(key ? t[key] ?? "" : errorText(err), true, {
    lead: (t.formatOpenFailed ?? "Could not open {name}.").replace("{name}", fileNameOf(path)),
  });
}

/**
 * Whether `action` may run on the tab: on an image or a comic, a tool that
 * writes the document says to save it as a PDF first, with a button to.
 */
function writable(action: string, tab: DocTab = cur): boolean {
  if (!tab.converted || !needsPdf(action)) return true;
  const t = tr();
  showToast((t.formatReadOnly ?? "{name} is open for reading only. Save it as a PDF to use this tool.").replace("{name}", fileNameOf(tab.filePath)), false, {
    action: { label: t.formatSaveAsPdf ?? "Save as PDF…", run: () => void saveFile(true, tab) },
  });
  return false;
}

/** Runs `use` on the tab's file as saved: the file itself, or a fresh unlocked copy (deleted after). */
async function withSavedSource<T>(tab: DocTab, use: (source: string) => Promise<T>): Promise<T> {
  if (!tab.protection) return use(tab.filePath);
  const copy = await unlockedCopyOfFile(tab);
  try {
    return await use(copy);
  } finally {
    void removeUnlocked(copy).catch(() => {});
  }
}

async function unlockedCopyOfFile(tab: DocTab): Promise<string> {
  const copy = await unlockedPath(tab, "source", tab.filePath);
  await unlockPdf(tab.filePath, tab.protection!.password, copy);
  return copy;
}

/**
 * Changing or removing the protection of a document whose permissions
 * restrict it needs its owner password (unless it was opened with it).
 * False when not given.
 */
async function ownerAllowed(tab: DocTab): Promise<boolean> {
  const p = tab.protection;
  if (!p || !p.restricted || p.owner) return true;
  const t = tr();
  const pw = await passwordDialog.ask({
    title: t.ownerTitle ?? "Owner password required",
    lede: (t.ownerLede ?? "{name} limits what can be done with it. Enter its owner password to change or remove its protection.").replace("{name}", fileNameOf(tab.filePath)),
    label: t.ownerLabel ?? "Owner password",
    submit: t.ownerContinue ?? "Continue",
    wrong: t.ownerWrong ?? "This is not the owner password. Try again.",
    empty: t.passwordEmpty ?? "Enter the password.",
    check: async (candidate) => ((await isOwnerPassword(tab.filePath, candidate)) ? "ok" : "wrong"),
  });
  if (pw === null) return false;
  if (tab.protection === p) p.owner = true;
  return true;
}

/** Where to write a copy: the Save As dialog on "name - <suffix>.pdf"; never a file open in another tab. */
async function pickCopyTarget(tab: DocTab, suffix: string): Promise<string | null> {
  const out = await savePdfDialog(compressedCopyPath(tab.filePath, suffix), { inOriginalFolder: true });
  if (!out) return null;
  let other: { window: string; tab: string } | null = null;
  try { other = await fileOpenElsewhere(out, tab.id); } catch { /* browser preview */ }
  if (other) {
    showToast((tr().saveAsOpenElsewhere ?? "{name} is open in another tab. Close it first, or save under another name.")
      .replace("{name}", splitPath(out)[0]), true);
    return null;
  }
  return out;
}

/** A copy was written over the tab's own file: the tab now holds it as saved. */
function heldAsSaved(tab: DocTab, out: string): boolean {
  if (!samePath(out, tab.filePath)) return false;
  setDirty(false, tab);
  return true;
}

/** `template` with the saved file's name for {name}, and a way to show it in its folder. */
function savedToast(template: string, out: string): void {
  showToast(template.replace("{name}", splitPath(out)[0]), false, {
    action: { label: tr().toastShowInFolder ?? "Show in folder", run: () => void runOrReport(() => showInFolder(out), msg => showToast(msg, true)) },
  });
}

/** File › Remove password: a copy as shown (unsaved annotations included), without protection. */
async function removePassword(tab: DocTab): Promise<void> {
  if (!tab.protection || !tab.viewer.isLoaded()) return;
  if (!(await ownerAllowed(tab))) return;
  const t = tr();
  const out = await pickCopyTarget(tab, t.unprotectSuffix ?? "unprotected");
  if (!out) return;
  try {
    const fv: FormFieldValue[] = [...tab.formValues.entries()].map(([name, value]) => ({ name, value }));
    await saveAnnotatedPdf(tab.loadPath, out, tab.store.getAll(), tab.currentView().rotation, fv);
    // Written over its own file: the document is no longer protected.
    if (heldAsSaved(tab, out)) { tab.protection = null; if (tab === cur) refreshChrome(); }
    savedToast(t.unprotectDone ?? "Saved without a password: {name}", out);
  } catch (err) {
    showToast(errorText(err), true, { lead: t.unprotectFailed ?? "Could not remove the password." });
  }
}

/** File › Protect with password: a copy as shown, encrypted with AES-256. */
async function addPassword(tab: DocTab): Promise<void> {
  if (!tab.viewer.isLoaded()) return;
  if (!(await ownerAllowed(tab))) return;
  const pw = await protectDialog.ask();
  if (!pw) return;
  const t = tr();
  const out = await pickCopyTarget(tab, t.protectSuffix ?? "protected");
  if (!out) return;
  const stage = await unlockedPath(tab, "protect", tab.filePath);
  // Written over its own file, which the tab reads from when it has no
  // working copy: the tab then needs one, unencrypted (before the file is).
  let working: string | null = null;
  try {
    const fv: FormFieldValue[] = [...tab.formValues.entries()].map(([name, value]) => ({ name, value }));
    await saveAnnotatedPdf(tab.loadPath, stage, tab.store.getAll(), tab.currentView().rotation, fv);
    if (samePath(out, tab.filePath) && tab.displayFilePath === null) {
      working = await unlockedPath(tab, "open", tab.filePath);
      await stripAnnotationStreams(tab.filePath, working);
    }
    await protectPdf(stage, out, pw.user, pw.owner);
    // Written over its own file: the document now has this password.
    if (heldAsSaved(tab, out)) {
      if (working) { tab.displayFilePath = working; working = null; }
      tab.protection = { password: pw.user, restricted: false, owner: !pw.owner || pw.owner === pw.user };
      if (tab === cur) refreshChrome();
    }
    savedToast(t.protectDone ?? "Saved with a password: {name}", out);
  } catch (err) {
    showToast(errorText(err), true, { lead: t.protectFailed ?? "Could not protect the PDF." });
  } finally {
    void removeUnlocked(stage).catch(() => {});
    if (working) void removeUnlocked(working).catch(() => {});
  }
}

// ── Certificate signatures ────────────────────────────────────────────────────
// File › Sign with a certificate: the certificate (Windows' store, smart cards
// included, or a .pfx file), the box placed on a page or none, then a signed
// copy written as an incremental update (src-tauri/src/pdf/certsign.rs) and
// opened, its signatures bar telling it is signed. The .pfx password is wiped
// from the choice once used.

/** A certificate signature waiting for its box to be placed. */
let pendingCert: { tab: DocTab; choice: CertChoice; at: Date } | null = null;

function forgetCert(choice: CertChoice): void {
  if (choice.source.kind === "pfx") choice.source.password = "";
}

/** Checks a tab's certificate signatures (offline), for the signatures bar. */
async function detectSignatures(tab: DocTab): Promise<void> {
  const path = tab.filePath;
  let checks: SignatureCheck[] = [];
  try {
    checks = await pdfSignatures(path, tab.protection?.password ?? null);
  } catch {
    checks = []; // unreadable here, or the browser preview
  }
  if (tab.closed || tab.filePath !== path) return;
  tab.signatures = checks;
  if (tab === cur) refreshSigBar();
}

function refreshSigBar(): void {
  sigBar.show(cur === noTab || !cur.viewer.isLoaded() ? null : cur.signatures);
}

/** A signed document is about to be rewritten: asks first (false: keep it as it is). */
async function confirmBreakSignatures(tab: DocTab): Promise<boolean> {
  if (!tab.signatures?.some((c) => c.intact)) return true;
  const t = tr();
  const msg = fill(t.sigSaveWarning ?? "{name} is signed. Saving changes into it makes its signatures no longer valid. Save anyway?", { name: fileNameOf(tab.filePath) });
  try {
    return await ask(msg, { title: t.sigSaveTitle ?? "Signed document", kind: "warning", okLabel: t.sigSaveAnyway ?? "Save anyway", cancelLabel: t.certCancel ?? "Cancel" });
  } catch {
    return window.confirm(msg); // browser preview
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image"));
    img.src = src;
  });
}

async function certSign(tab: DocTab): Promise<void> {
  if (!tab.viewer.isLoaded() || !tab.filePath) return;
  const drawnSaved = sigStore.getAll()[0] ?? null;
  const choice = await certSignDialog.ask({ hasDrawn: !!drawnSaved });
  if (!choice) return;
  // Unsaved changes are saved into the signed copy: earlier signatures break.
  if ((tab.dirty || tab.textEditsUnsaved) && !(await confirmBreakSignatures(tab))) { forgetCert(choice); return; }
  const at = new Date();
  if (!choice.visible) { await finishCertSign(tab, choice, null, at); return; }
  const t = tr();
  const lang = t.lang ?? "en";
  const drawn = choice.includeDrawn && drawnSaved ? await loadImage(drawnSaved.imageDataUrl).catch(() => null) : null;
  const png = drawAppearance({
    label: t.certAppearanceBy ?? "Digitally signed by",
    name: choice.signer,
    date: fill(t.certAppearanceDate ?? "Date: {date}", { date: appearanceDate(at, lang) }),
    drawn,
    rtl: lang === "ar" || lang === "ur",
  });
  pendingCert = { tab, choice, at };
  pendingSignature = png;
  pendingSignatureVector = undefined;
  pendingSignatureSize = appearanceSize(!!drawn);
  showSigPreview(png);
  panesEl.style.cursor = "none";
  showToast(t.certPlace ?? "Click where the signature goes, or press Enter to put it at the bottom of the current page. Esc cancels.");
}

async function finishCertSign(tab: DocTab, choice: CertChoice, box: SignatureAnnotation | null, at: Date): Promise<void> {
  const t = tr();
  try {
    const out = await pickCopyTarget(tab, t.certSuffix ?? "signed");
    if (!out) return;
    const fv: FormFieldValue[] = [...tab.formValues.entries()].map(([name, value]) => ({ name, value }));
    // Unsaved changes, text edits already in the working copy included, go into the signed copy
    const edits = tab.dirty || tab.textEditsUnsaved ? signEdits(tab.store.getAll(), tab.currentView().rotation, fv) : null;
    const password = tab.protection?.password;
    await signWithCertificate({
      sourcePath: tab.filePath,
      displayPath: tab.loadPath,
      outputPath: out,
      edits,
      lock: tab.lock,
      visible: box,
      signingTime: pdfDate(at),
    }, choice.source);
    savedToast(t.certDone ?? "Signed and saved: {name}", out);
    taskSucceeded();
    // Show the signed copy: its signatures bar tells it is signed. Written
    // over the document's own file, the tab is opened again from it.
    if (samePath(out, tab.filePath)) {
      setDirty(false, tab);
      await discardTab(tab);
    }
    await openPath(out, password);
  } catch (err) {
    const msg = errorText(err);
    const keyFailed = msg.includes("NO_PRIVATE_KEY") || msg.includes("SIGN_FAILED");
    showToast(keyFailed ? (t.certNoKey ?? msg) : msg, true, { lead: t.certFailed ?? "Could not sign the PDF." });
  } finally {
    forgetCert(choice);
  }
}

// ── Compress handler ──────────────────────────────────────────────────────────

compressModal.onConfirm(async (level) => {
  // The tab in front may change while the dialog is open (a file from Explorer).
  const tab = cur;
  const path = tab.filePath;
  if (!path) return;
  // A copy next to the original, "name - compressed.pdf", so the default
  // never replaces the original.
  const suggested = compressedCopyPath(path, tr().compressSuffix ?? "compressed");
  const out = await savePdfDialog(suggested, { inOriginalFolder: true });
  if (!out) return;
  try {
    const result = await withSavedSource(tab, (source) => compressPdf(source, out, level, tab.lock));
    const fromMB = (result.originalBytes   / 1_048_576).toFixed(1);
    const toMB   = (result.compressedBytes / 1_048_576).toFixed(1);
    const pct    = result.originalBytes > 0
      ? Math.round((1 - result.compressedBytes / result.originalBytes) * 100)
      : 0;
    showToast(`Compressed: ${fromMB} MB \u2192 ${toMB} MB (${pct}% smaller)`);
  } catch (err) {
    showToast(`Compression failed: ${err}`, true);
  }
});

// ── Text recognition (OCR) ────────────────────────────────────────────────────

/**
 * Checks, once the first page is shown, whether the tab's document looks
 * scanned (its first pages are images without text): the OCR bar offers to
 * recognize the text. Nothing runs without a click.
 */
async function detectScan(tab: DocTab): Promise<void> {
  const doc = tab.viewer.document;
  if (!doc || tab.scanned !== null) return;
  // An image or a comic has no text, and recognizing it writes a PDF: no offer.
  if (tab.converted) { tab.scanned = false; return; }
  // After the first pages are drawn: their operator lists are cached then.
  await new Promise<void>(r => (window.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 200)))(() => r(), { timeout: 1500 }));
  if (tab.closed || tab.viewer.document !== doc) return;
  try {
    tab.scanned = await looksScanned(doc);
  } catch {
    // Unloaded meanwhile: checked again when it is shown. Otherwise unreadable: no offer.
    if (tab.viewer.document === doc) tab.scanned = false;
  }
  if (tab === cur) refreshOcrBar();
}

function refreshOcrBar(): void {
  const tab = cur;
  ocrBar.show(tab === noTab || !tab.viewer.isLoaded() ? { kind: "hidden" } : ocrBarState({
    scanned: tab.scanned,
    ocrDismissed: tab.ocrDismissed,
    ocrRunning: !!tab.ocr,
    ocrProgress: tab.ocr?.progress ?? null,
  }));
  scanSheet.setBusy(!!tab.ocr);
}

ocrBar.onRun(() => { if (writable("ocr")) void recognizeText(cur); });
ocrBar.onCancel(() => cur.ocr?.ctrl.abort());
ocrBar.onDismiss(() => { cur.ocrDismissed = true; refreshOcrBar(); });

/** Explains an OCR failure, with the way out when there is one. */
function reportOcrError(err: unknown): void {
  const t = tr();
  const msg = errorText(err);
  if (msg.includes(OCR_NO_LANGUAGE)) {
    showToast(t.ocrNoLanguage ?? msg, true, {
      action: { label: t.ocrOpenLanguageSettings ?? "Open language settings", run: () => void openLanguageSettings().catch(() => {}) },
    });
  } else if (msg.includes(OCR_UNAVAILABLE)) {
    showToast(t.ocrUnavailable ?? msg, true);
  } else {
    showToast(msg, true, { lead: t.ocrFailed ?? "Text recognition failed." });
  }
}

/**
 * Recognizes the text of the tab's pages that have none, then shows the
 * document with the words under its pages: a working copy (as Manage pages
 * makes), reopened in the tab and marked modified. The file itself changes
 * only when the user saves. Cancel drops what was read.
 */
async function recognizeText(tab: DocTab): Promise<void> {
  const doc = tab.viewer.document;
  if (!doc || !tab.filePath || tab.ocr) return;
  const t = tr();
  const run = { ctrl: new AbortController(), progress: null as { done: number; total: number } | null };
  tab.ocr = run;
  if (tab === cur) refreshOcrBar();
  try {
    const outcome = await recognizeDocument(doc, {
      engine: ocrPage,
      language: settingsModal.getSettings().ocrLanguage,
      signal: run.ctrl.signal,
      onProgress: ({ done, total }) => {
        run.progress = { done, total };
        if (tab === cur) refreshOcrBar();
      },
    });
    if (outcome.cancelled || tab.closed) {
      if (!tab.closed) showToast(t.ocrCancelled ?? "Text recognition cancelled.");
      return;
    }
    if (outcome.scanned === 0) { showToast(t.ocrNothingToDo ?? "Every page already has text."); return; }
    if (outcome.pages.length === 0) { showToast(t.ocrNoText ?? "No text was found on the scanned pages."); return; }
    if (tab.viewer.document !== doc) return; // reopened meanwhile (pages changed): what was read no longer fits

    // The words go into a working copy of what the tab shows, with its
    // unsaved annotations and form values (as Manage pages does).
    const originalPath = tab.filePath;
    const tmp = await tempDir();
    const base = await basename(originalPath);
    const workPath = `${tmp}${tempPrefix(tab)}ocr-${tab.id}-${Date.now()}-${base}`;
    const fv: FormFieldValue[] = [...tab.formValues.entries()].map(([name, value]) => ({ name, value }));
    const rotation = tab.viewer.rotation;
    let source = tab.loadPath;
    if (tab.store.getAll().length > 0 || rotation !== 0 || fv.length > 0) {
      if (hasTextEdits(tab.store.getAll())) tab.textEditsUnsaved = true;
      await saveAnnotatedPdf(tab.loadPath, workPath, tab.store.getAll(), rotation, fv);
      source = workPath;
    }
    await addOcrText(source, workPath, outcome.pages);
    tab.view = { ...tab.currentView(), rotation: 0 };
    const outputPath = tab.outputPath;
    tab.ocr = null; // reopening checks the pages again
    if (!(await openDocument(tab, workPath, originalPath))) return;
    tab.outputPath = outputPath;
    if (tab === cur) refreshChrome();
    setDirty(true, tab);
    showToast(plural(t, "ocrDoneOne", "ocrDoneOther", outcome.pages.length));
    taskSucceeded();
  } catch (err) {
    if (!tab.closed) reportOcrError(err);
  } finally {
    if (tab.ocr === run) tab.ocr = null;
    if (tab === cur) refreshOcrBar();
  }
}

/** Saves the document's text (as pdf.js reads it, recognized text included) in a .txt file. */
async function exportText(tab: DocTab): Promise<void> {
  const doc = tab.viewer.document;
  if (!doc || !tab.filePath) return;
  const t = tr();
  try {
    const text = await documentText(doc);
    if (!text) {
      showToast(t.exportTextEmpty ?? "This document has no text to export. Recognize its text first.", false, {
        action: { label: t.ocrBarRecognize ?? "Recognize text", run: () => void recognizeText(tab) },
      });
      return;
    }
    const target = await saveTextDialog(tab.filePath);
    if (!target) return;
    await writeTextFile(target, text);
    showToast(splitPath(target)[0], false, {
      lead: t.exportTextDone ?? "Text exported.",
      action: { label: t.toastShowInFolder ?? "Show in folder", run: () => void runOrReport(() => showInFolder(target), msg => showToast(msg, true)) },
    });
  } catch (err) {
    showToast(errorText(err), true, { lead: t.exportTextFailed ?? "Could not export the text." });
  }
}

async function openScanSheet(): Promise<void> {
  if (!cur.viewer.isLoaded()) { restoreRail(); return; }
  const label = await settingsModal.ocrLanguageLabel();
  scanSheet.open(fill(tr().ocrSheetLanguage ?? "Language: {name}", { name: label }), !!cur.ocr);
}

scanSheet.onRecognize(() => { if (writable("ocr")) void recognizeText(cur); });
scanSheet.onExport(() => void exportText(cur));
scanSheet.onClean(() => { if (writable("clean-scan")) void openCleanSheet(cur); });

// ── Clean up the scan ─────────────────────────────────────────────────────────

/** What the clean sheet works on: the tab's document and its scanned pages. */
let cleanTarget: { tab: DocTab; doc: PDFDocumentProxy; pages: number[]; previewPage: number } | null = null;
let cleanRun: { ctrl: AbortController; session: string } | null = null;
let cleanPreviewSeq = 0;

/** Opens the clean sheet on the tab's scanned pages, with a preview of the page in view (or the first scan). */
async function openCleanSheet(tab: DocTab): Promise<void> {
  const doc = tab.viewer.document;
  if (!doc || !tab.viewer.isLoaded()) { restoreRail(); return; }
  if (cleanRun) return; // a clean-up is still stopping (cancelled): the sheet comes back after
  const t = tr();
  cleanTarget = null;
  cleanSheet.setLabels(t.settingsClose ?? "Close", t.printCancel ?? "Cancel");
  cleanSheet.open();
  cleanSheet.setNote(t.cleanPreviewLoading ?? "Preparing the preview…");
  let pages: number[];
  try {
    pages = await scannedPages(doc);
  } catch (err) {
    cleanSheet.close();
    showToast(errorText(err), true, { lead: t.cleanFailed ?? "Could not clean up the scan." });
    return;
  }
  if (!cleanSheet.isOpen() || tab.viewer.document !== doc) return;
  if (pages.length === 0) {
    cleanSheet.close();
    showToast(t.cleanNoScan ?? "This document has no scanned page to clean up.");
    return;
  }
  const current = tab.viewer.currentPage;
  cleanTarget = { tab, doc, pages, previewPage: pages.includes(current) ? current : pages[0] };
  void refreshCleanPreview();
}

/** Cleans the preview page in the chosen colours (the last request wins). */
async function refreshCleanPreview(): Promise<void> {
  const target = cleanTarget;
  if (!target) return;
  const seq = ++cleanPreviewSeq;
  const t = tr();
  const label = fill(t.cleanPreviewPage ?? "Page {n}", { n: String(target.previewPage) });
  cleanSheet.setNote(`${label} · ${t.cleanPreviewLoading ?? "Preparing the preview…"}`);
  try {
    const img = await renderRgb(await target.doc.getPage(target.previewPage), PREVIEW_DPI);
    if (seq !== cleanPreviewSeq) return;
    const before = rgbToDataUrl(img.rgb, img.width, img.height);
    cleanSheet.showPreview(before, null);
    const after = await cleanPreview(img.rgb, img.width, img.height, img.dpi, cleanSheet.mode());
    if (seq !== cleanPreviewSeq) return;
    cleanSheet.showPreview(before, after);
    cleanSheet.setNote(label);
  } catch (err) {
    if (seq === cleanPreviewSeq) cleanSheet.setNote(`${t.cleanFailed ?? "Could not clean up the scan."} ${errorText(err)}`);
  }
}

/**
 * Cleans the scanned pages into a new file the user names ("… (cleaned).pdf"
 * by default, never the original), then opens it in a new tab.
 */
async function runCleanup(): Promise<void> {
  const target = cleanTarget;
  if (!target || cleanRun || !target.tab.filePath) return;
  const { tab, doc, pages } = target;
  const t = tr();
  if (tab.viewer.document !== doc) { cleanSheet.close(); return; } // reopened since (pages may have changed)
  const original = tab.filePath!;
  const out = await savePdfDialog(cleanedCopyPath(original, t.cleanSuffix ?? "cleaned"), { inOriginalFolder: true });
  if (!out || cleanTarget !== target) return;
  if (samePath(out, original) || samePath(out, tab.loadPath)) {
    showToast(t.cleanSameFile ?? "Choose another name: the original stays as it is.", true);
    return;
  }
  // Written over a file open in a tab, the tab would keep showing the old pages.
  if ([...docs.values()].some(d => samePath(d.filePath, out) || samePath(d.loadPath, out))) {
    showToast(t.cleanFileOpen ?? "This file is open in a tab: choose another name, or close it first.", true);
    return;
  }
  const run = { ctrl: new AbortController(), session: `${tab.id}-${Date.now()}` };
  cleanRun = run;
  tab.cleaning = run.ctrl;
  cleanPreviewSeq++;
  cleanSheet.setBusy(true);
  const progress = (done: number, total: number) =>
    cleanSheet.setProgress(done, total, fill(t.cleanProgress ?? "Cleaning up: page {done} of {total}…",
      { done: String(Math.min(done + 1, total)), total: String(total) }));
  progress(0, pages.length);
  try {
    const outcome = await cleanDocument(doc, {
      engine: cleanPage,
      mode: cleanSheet.mode(),
      language: settingsModal.getSettings().ocrLanguage,
      session: run.session,
      pages,
      signal: run.ctrl.signal,
      onProgress: ({ done, total }) => progress(done, total),
    });
    if (outcome.cancelled || tab.closed) {
      await dropCleanSession(run.session).catch(() => {});
      if (!tab.closed) showToast(t.cleanCancelled ?? "Clean-up cancelled. No file was written.");
      return;
    }
    // The copy is made from what the tab shows, its unsaved annotations, form
    // values and rotation included (as Recognize text does). The rotation
    // only changes /Rotate: the cleaned images are placed in page space.
    let source = tab.loadPath;
    const fv: FormFieldValue[] = [...tab.formValues.entries()].map(([name, value]) => ({ name, value }));
    const rotation = tab.viewer.rotation;
    if (tab.store.getAll().length > 0 || rotation !== 0 || fv.length > 0) {
      const tmp = await tempDir();
      source = `${tmp}${tempPrefix(tab)}clean-${tab.id}-${Date.now()}-${await basename(original)}`;
      await saveAnnotatedPdf(tab.loadPath, source, tab.store.getAll(), rotation, fv);
    }
    let n: number;
    try {
      n = await writeCleanedPdf(run.session, source, out, outcome.placements, tab.lock);
    } finally {
      if (tab.protection && source !== tab.loadPath) void removeUnlocked(source).catch(() => {});
    }
    cleanSheet.close();
    showToast(plural(t, "cleanDoneOne", "cleanDoneOther", n, { name: fileNameOf(out) }));
    if (outcome.ocrError) {
      if (outcome.ocrError.includes(OCR_NO_LANGUAGE)) {
        showToast(t.cleanNoText ?? outcome.ocrError, true, {
          action: { label: t.ocrOpenLanguageSettings ?? "Open language settings", run: () => void openLanguageSettings().catch(() => {}) },
        });
      } else {
        reportOcrError(outcome.ocrError);
      }
    }
    void openPath(out, tab.protection?.password);
  } catch (err) {
    await dropCleanSession(run.session).catch(() => {});
    if (!tab.closed) showToast(errorText(err), true, { lead: t.cleanFailed ?? "Could not clean up the scan." });
  } finally {
    if (cleanRun === run) cleanRun = null;
    if (tab.cleaning === run.ctrl) tab.cleaning = null;
    cleanSheet.setBusy(false);
  }
}

cleanSheet.onRun(() => void runCleanup());
cleanSheet.onModeChange(() => void refreshCleanPreview());
cleanSheet.onCancel(() => cleanRun?.ctrl.abort());
cleanSheet.onClose(() => { cleanTarget = null; cleanPreviewSeq++; });
scanSheet.onChangeLanguage(() => void openSettings());

// ── Page manager handler ─────────────────────────────────────────────────────

pageManagerModal.onConfirm(async (operations, placement) => {
  const tab = cur;
  if (!tab.filePath) return;
  // The operations come in the pages' new order; `placement`, when pages were inserted.
  const hasChanges = placement !== undefined || operations.some((op, i) => op.delete || op.rotation !== 0 || op.page !== i + 1);
  if (!hasChanges) return;
  try {
    const { store, formValues, viewer } = tab;
    const originalPath = tab.filePath;
    const displayFilePath = tab.displayFilePath;
    const tmp  = await tempDir();
    const base = await basename(originalPath);
    // One working copy per tab (and a new name each time: the viewer may still read the last one).
    const tmpPath = `${tmp}${tempPrefix(tab)}pages-${tab.id}-${Date.now()}-${base}`;

    const fv: FormFieldValue[] = [...formValues.entries()].map(([name, value]) => ({ name, value }));
    // Skip the annotation-burn pass when there's nothing to burn. lopdf 0.39's
    // full-rewrite save mangles content streams of PDFs that use object streams
    // (iLovePDF / Acrobat output), so we feed modifyPages straight from the
    // source file in that case. modifyPages uses incremental updates and is safe.
    const hasMutations = store.getAll().length > 0 || viewer.rotation !== 0 || fv.length > 0;
    // Inserted pages come in through the merge engine (src-tauri/src/pdf/insert.rs).
    const write = (input: string): Promise<unknown> => placement
      ? assemblePages(input, tmpPath, placement.pages, placement.sources)
      : modifyPages(input, tmpPath, operations);
    if (hasMutations) {
      if (hasTextEdits(store.getAll())) tab.textEditsUnsaved = true;
      await saveAnnotatedPdf(displayFilePath ?? originalPath, tmpPath, store.getAll(), viewer.rotation, fv);
      await write(tmpPath);
    } else {
      await write(displayFilePath ?? originalPath);
    }
    // The rotation is in the copy now; keep the zoom and the page.
    tab.view = { ...tab.currentView(), rotation: 0 };
    const outputPath = tab.outputPath;
    if (!(await openDocument(tab, tmpPath, originalPath))) return;
    tab.outputPath = outputPath;
    if (tab === cur) refreshChrome();
    refreshDocName();
    setDirty(true, tab);
    showToast("Pages updated.");
  } catch (err) {
    showToast(`Page modification failed: ${err}`, true);
  }
});

// ── Manage pages › Insert pages ──────────────────────────────────────────────
// The file is read where it is: nothing is uploaded. A protected file asks
// for its password and is read from its unlocked copy (deleted with the tab);
// a file whose permissions restrict it asks for its owner password, as
// changing such a file's protection does. What is saved keeps the protection
// of the document the pages go into.

pageManagerModal.onInsertRequest(() => void (async () => {
  const path = await openPdfDialog().catch(() => null);
  if (path) await insertFiles([path]);
})());

/** Inserts the pages of `paths`, one file after the other, asking which pages and where (`slot`: a drop). */
async function insertFiles(paths: string[], slot: number | null = null): Promise<void> {
  const tab = cur;
  for (const [i, path] of paths.entries()) {
    if (!pageManagerModal.isOpen() || tab !== cur) return;
    const source = await insertSource(tab, path);
    if (!source) continue;
    if (!pageManagerModal.isOpen() || tab !== cur) { source.close?.(); return; }
    // The next file goes after the pages just inserted (they are selected).
    await pageManagerModal.chooseInsertion(source, i === 0 ? slot : null);
  }
}

/** `path`, read to insert its pages: null when cancelled or refused (and said why). */
async function insertSource(tab: DocTab, path: string): Promise<InsertSource | null> {
  const t = tr();
  const name = fileNameOf(path);
  const refuse = (reason: string): null => {
    showToast(reason, true, { lead: fill(t.pmInsertFailed ?? "Could not insert pages from {name}.", { name }) });
    return null;
  };
  let file = path;
  let info: LockInfo | null = null;
  try { info = await pdfLockInfo(path); } catch { /* unreadable or damaged: checkMergeInput says why */ }
  if (info?.encrypted) {
    const unlocked = await unlockToInsert(tab, path, info, refuse);
    if (!unlocked) return null;
    file = unlocked;
  }
  let pageCount: number;
  try {
    pageCount = await checkMergeInput(file); // a damaged file is refused here, with the reason
  } catch (err) {
    return refuse(errorText(err));
  }
  const worker = takePdfWorker();
  try {
    const doc = await openPdf({ url: `${convertFileSrc(file)}?t=${Date.now()}` }, worker).promise;
    return { path: file, name, pageCount, doc, close: () => { void doc.destroy(); worker?.destroy(); } };
  } catch (err) {
    worker?.destroy();
    return refuse(errorText(err));
  }
}

/** The unlocked copy of protected `path`, once its password (and owner password when it restricts) is given. */
async function unlockToInsert(tab: DocTab, path: string, info: LockInfo, refuse: (reason: string) => null): Promise<string | null> {
  const t = tr();
  const name = fileNameOf(path);
  const out = await unlockedPath(tab, "insert", path);
  const state = { owner: false, failure: null as string | null };
  const attempt = async (pw: string): Promise<PasswordCheckResult> => {
    try {
      state.owner = (await unlockPdf(path, pw, out)).owner;
      return "ok";
    } catch (err) {
      const msg = errorText(err);
      if (msg.includes(WRONG_PASSWORD)) return "wrong";
      state.failure = msg;
      return "failed";
    }
  };
  if (!info.needsPassword) {
    if ((await attempt("")) !== "ok") return refuse(state.failure ?? "");
  } else {
    const pw = await passwordDialog.ask({
      title: t.passwordTitle ?? "Password required",
      lede: fill(t.pmInsertPasswordLede ?? "{name} is protected by a password. Enter it to insert its pages.", { name }),
      label: t.passwordLabel ?? "Password",
      submit: t.ownerContinue ?? "Continue",
      wrong: t.passwordWrong ?? "Wrong password.",
      empty: t.passwordEmpty ?? "Enter the password.",
      check: attempt,
    });
    if (pw === null) return state.failure ? refuse(state.failure) : null;
  }
  // Its pages in another document would no longer be restricted: only with the owner password.
  if (info.restricted && !state.owner) {
    const pw = await passwordDialog.ask({
      title: t.ownerTitle ?? "Owner password required",
      lede: fill(t.pmInsertOwnerLede ?? "{name} limits what can be done with it. Enter its owner password to insert its pages into another document.", { name }),
      label: t.ownerLabel ?? "Owner password",
      submit: t.ownerContinue ?? "Continue",
      wrong: t.ownerWrong ?? "This is not the owner password. Try again.",
      empty: t.passwordEmpty ?? "Enter the password.",
      check: async (candidate) => ((await isOwnerPassword(path, candidate)) ? "ok" : "wrong"),
    });
    if (pw === null) {
      void removeUnlocked(out).catch(() => {});
      return null;
    }
  }
  return out;
}

splitModal.onConfirm(async (req) => {
  const tab = cur;
  const path = tab.filePath;
  if (!path) return;
  const t = getTranslations(settingsModal.getSettings().language);
  try {
    const dir = await pickDirectoryDialog();
    if (!dir) return;
    const fullName = await basename(path);
    const stem = fullName.replace(/\.pdf$/i, "");
    const created = await withSavedSource(tab, (source) => splitPdf(source, dir, stem, req.ranges, tab.lock));
    const tmpl = t.splitDoneToast ?? "Split into {n} file(s) in {dir}";
    showToast(tmpl.replace("{n}", String(created.length)).replace("{dir}", dir));
  } catch (err) {
    const tmpl = t.splitFailedToast ?? "Split failed: {err}";
    showToast(tmpl.replace("{err}", String(err)), true);
  }
});

// ── Merge ─────────────────────────────────────────────────────────────────────

/** Opens the merge dialog, starting with the open document (as saved on disk). */
function openMergeModal(): void {
  const t = getTranslations(settingsModal.getSettings().language);
  const note = cur.filePath && cur.dirty
    ? (t.mergeUnsavedNote ?? "Unsaved changes to {name} are not included. Save them first to merge them.")
        .replace("{name}", fileNameOf(cur.filePath))
    : null;
  const seed = cur.filePath && !cur.converted ? cur.filePath : "";
  mergeModal.open(seed ? [seed] : [], note, seed);
}

/** The open tab holding `path` with a password, if any. */
function protectedTabOf(path: string): DocTab | null {
  return [...docs.values()].find(d => d.protection && samePath(d.filePath, path)) ?? null;
}

// A protected document open in a tab is read from its unlocked copy.
mergeModal.setReadablePath(path => protectedTabOf(path)?.loadPath ?? path);

mergeModal.setConfirmHandler(async (paths) => {
  const t = getTranslations(settingsModal.getSettings().language);
  const out = await savePdfDialog(defaultMergedName(paths));
  if (!out) return false;
  let pages: number;
  // A protected document open in a tab is merged from a fresh unlocked copy
  // of its file; the merged file gets the protection of the first one.
  const locked = paths.map(protectedTabOf).filter((d): d is DocTab => d !== null);
  const copies: string[] = [];
  try {
    const inputs: string[] = [];
    for (const p of paths) {
      const tab = protectedTabOf(p);
      if (!tab) { inputs.push(p); continue; }
      const copy = await unlockedCopyOfFile(tab);
      copies.push(copy);
      inputs.push(copy);
    }
    pages = await mergePdfs(inputs, out, locked[0]?.lock ?? null);
  } catch (err) {
    const tmpl = t.mergeFailedToast ?? "Merge failed: {err}";
    showToast(tmpl.replace("{err}", errorText(err)), true);
    return false;
  } finally {
    for (const c of copies) void removeUnlocked(c).catch(() => {});
  }
  const tmpl = t.mergeDoneToast ?? "Merged {files} files ({pages} pages) into {name}";
  showToast(tmpl
    .replace("{files}", String(paths.length))
    .replace("{pages}", String(pages))
    .replace("{name}", fileNameOf(out)));
  if (locked[0]) showToast((t.mergeKeepsPassword ?? "The merged file keeps the password of {name}.").replace("{name}", fileNameOf(locked[0].filePath)));
  taskSucceeded();
  // Show the result in a new tab.
  void openPath(out, locked[0]?.protection?.password);
  return true;
});

document.getElementById("welcome-merge-btn")?.addEventListener("click", () => openMergeModal());

printModal.setPageSource({
  size: (n) => cur.viewer.pageSizeForPrint(n),
  render: (n, widthPx) => cur.viewer.renderPageForPreview(n, widthPx),
});

printModal.onConfirm(async (settings) => {
  const tab = cur;
  if (!tab.viewer.isLoaded() || !tab.filePath) return;
  try {
    if (isPdfPrinter(settings.printerName)) {
      const path = tab.filePath;
      // Never suggest the image or comic itself as the PDF to write.
      const out = await savePdfDialog(tab.converted ? pdfNameFor(path) : path);
      if (!out) return;
      try {
        // The pages as shown: with the annotations and form values of the app.
        const fv: FormFieldValue[] = [...tab.formValues.entries()].map(([name, value]) => ({ name, value }));
        const source = await pdfToCopyForPrint(
          { filePath: path, displayFilePath: tab.displayFilePath, annotations: tab.store.getAll(), rotation: tab.viewer.rotation, formFields: fv },
          {
            tempPath: async () => `${await tempDir()}${tempPrefix(tab)}print-${tab.id}-${await basename(path)}`,
            saveAnnotated: (input, output) => saveAnnotatedPdf(input, output, tab.store.getAll(), tab.viewer.rotation, fv),
          },
        );
        try {
          await extractPdfPages(source, out, settings.pageRange, tab.lock);
        } finally {
          if (tab.protection && source !== tab.loadPath) void removeUnlocked(source).catch(() => {});
        }
      } catch (err) {
        showToast(`Could not save the PDF to ${out}: ${errorText(err)}. Check that the folder exists and is writable, and that the file is not open in another program.`, true);
        return;
      }
      showToast("PDF saved.");
    } else {
      // Rasterise and print in-process: handing the file to the shell's
      // "printto" verb fails when the default PDF app (e.g. Edge, the
      // Windows 10 default) registers no print verbs.
      let pages: string[];
      try {
        pages = await cur.viewer.renderPagesForPrint(settings.pageRange, 200);
      } catch (err) {
        showToast(`Print failed: the pages could not be rendered (${errorText(err)}). Try printing fewer pages at a time.`, true);
        return;
      }
      await printPages(pages, settings.printerName, settings.copies, settings.fitMode);
      showToast("Sent to printer.");
    }
  } catch (err) {
    if (isPrintCancelled(err)) showToast("Printing cancelled.");
    else showToast(`Print failed: ${errorText(err)}`, true);
  }
});

// ── Slideshow ─────────────────────────────────────────────────────────────────

function openSlideshowModal(from: "first" | "current"): void {
  if (!cur.viewer.isLoaded() || slideshow.isActive()) return;
  slideshowModal.open(cur.viewer.currentPage, from);
}

slideshowModal.onConfirm(req => {
  const tab = cur;
  const doc = tab.viewer.document;
  if (!doc) return;
  presenting = tab;
  void slideshow.start({
    doc,
    rotation: tab.viewer.rotation,
    annotationsFor: page => tab.store.getForPage(page),
    formValues: tab.formValues,
  }, req);
});

// Back in the presented tab's viewer on the page the slideshow ended on.
slideshow.onExit(page => {
  const tab = presenting;
  presenting = null;
  if (tab && docs.has(tab.id) && tab.viewer.isLoaded()) tab.viewer.goToPage(page, "instant");
});

// ── Conversions ───────────────────────────────────────────────────────────────

/** A conversion error in words: the file an image could not be read from, by name. */
function convertErrorText(err: unknown): string {
  const msg = errorText(err);
  const m = /IMAGE_UNREADABLE:(.*?): /.exec(msg);
  return m ? fill(tr().imagesUnreadableName ?? "{name} cannot be read as an image.", { name: m[1] }) : msg;
}

/** File › Create PDF from images…: a new PDF, saved where the user says, then opened in a tab. */
imagesSheet.setConfirmHandler(async (req) => {
  const t = tr();
  const out = await savePdfDialog(defaultPdfNameForImages(req.paths), { inOriginalFolder: true });
  if (!out) return false;
  // Written over a file open in a tab, the tab would keep showing the old pages.
  if ([...docs.values()].some(d => samePath(d.filePath, out) || samePath(d.loadPath, out))) {
    showToast(t.cleanFileOpen ?? "This file is open in a tab: choose another name, or close it first.", true);
    return false;
  }
  let pages: number;
  try {
    pages = await imagesToPdf(req.paths, out, req.pageSize, req.orientation);
  } catch (err) {
    showToast(convertErrorText(err), true, { lead: t.imagesFailed ?? "Could not create the PDF." });
    return false;
  }
  showToast(plural(t, "imagesDoneOne", "imagesDoneOther", pages, { name: fileNameOf(out) }));
  taskSucceeded();
  void (async () => {
    await openPath(out);
    if (!req.ocr) return;
    const tab = [...docs.values()].find(d => samePath(d.filePath, out));
    if (tab) { await tab.loading; void recognizeText(tab); }
  })();
  return true;
});

function openImagesSheet(paths: string[] = []): void {
  if (slideshow.isActive()) return;
  imagesSheet.open(paths);
}

document.getElementById("welcome-images-btn")?.addEventListener("click", () => openImagesSheet());

/** The export running, stopped by the sheet's Cancel. */
let exportRun: AbortController | null = null;
/** The document the sheet was opened for: its pages are the ones offered, whatever tab is shown later. */
let exportTab: DocTab | null = null;

function openExportSheet(): void {
  if (!cur.viewer.isLoaded()) return;
  if (exportRun && exportTab) { exportSheet.open(exportTab.viewer.pageCount, exportTab.viewer.currentPage); return; }
  exportTab = cur;
  exportSheet.open(cur.viewer.pageCount, cur.viewer.currentPage);
}

exportSheet.onCancel(() => exportRun?.abort());

/**
 * File › Export pages as images…: each page drawn as the viewer shows it (or
 * without annotations) at the resolution chosen, in a folder the user picks,
 * "<document>-<page>.png" (asking before replacing files already there).
 */
exportSheet.onConfirm(async (req) => {
  const tab = exportTab;
  if (!tab || tab.closed || !tab.viewer.isLoaded() || !tab.filePath) return false;
  const t = tr();
  let dir: string | null;
  try { dir = await pickDirectoryDialog(); } catch { return false; }
  if (!dir) return false;
  const sep = dir.includes("\\") ? "\\" : "/";
  const base = dir.endsWith(sep) ? dir : dir + sep;
  const stem = exportStem(fileNameOf(tab.filePath));
  const count = tab.viewer.pageCount;
  const targets = req.pages.map(page => ({ page, path: base + exportFileName(stem, page, count, req.format) }));
  let existing: string[] = [];
  try { existing = await existingFiles(targets.map(x => x.path)); } catch { /* browser preview */ }
  if (existing.length > 0) {
    const replace = await ask(plural(t, "exportReplaceOne", "exportReplaceOther", existing.length, { dir }), {
      title: t.exportTitle ?? "Export pages as images", kind: "warning",
    }).catch(() => false);
    if (!replace) return false;
  }
  const run = new AbortController();
  exportRun = run;
  let written = 0;
  try {
    for (const [i, x] of targets.entries()) {
      if (run.signal.aborted || tab.closed) break;
      exportSheet.setProgress(i, targets.length, fill(t.exportProgress ?? "Exporting page {done} of {total}…", { done: i + 1, total: targets.length }));
      const size = await tab.viewer.pageSizeForPrint(x.page);
      const scale = exportScale(size.w, size.h, req.dpi);
      const canvas = await tab.viewer.renderPageImage(x.page, scale, req.annotations);
      if (!canvas) continue;
      const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, req.format === "png" ? "image/png" : "image/jpeg", 0.92));
      canvas.width = canvas.height = 0; // gives the memory back before the next page
      if (!blob) throw new Error("The page could not be encoded.");
      await writeImageFile(x.path, withDpi(new Uint8Array(await blob.arrayBuffer()), req.format, scale * 72));
      written++;
    }
  } catch (err) {
    if (!tab.closed) showToast(errorText(err), true, { lead: t.exportFailed ?? "Could not export the pages." });
    return false;
  } finally {
    if (exportRun === run) exportRun = null;
  }
  const first = targets[0]?.path;
  const showFolder = first && written > 0
    ? { action: { label: t.toastShowInFolder ?? "Show in folder", run: () => void runOrReport(() => showInFolder(first), msg => showToast(msg, true)) } }
    : {};
  if (run.signal.aborted || tab.closed) {
    if (!tab.closed) showToast(`${t.exportCancelled ?? "Export stopped."} ${plural(t, "exportDoneOne", "exportDoneOther", written, { dir })}`, false, showFolder);
    return false;
  }
  showToast(plural(t, "exportDoneOne", "exportDoneOther", written, { dir }), false, showFolder);
  taskSucceeded();
  return true;
});

// ── Welcome screen ────────────────────────────────────────────────────────────

document.getElementById("welcome-open-btn")?.addEventListener("click", async () => {
  await openFile();
});

// ── Toolbar events ────────────────────────────────────────────────────────────

toolbar.on(async (e) => {
  if (!writable(e.type)) {
    if (e.type === "tool-change") toolbar.setAnnotationMode(false);
    return;
  }
  switch (e.type) {
    case "open":
      await openFile();
      break;

    case "close-tab":
      if (cur !== noTab) await closeTab(cur.id);
      break;

    case "toggle-split":
      await toggleSplit();
      break;

    case "save":
      await saveFile(false);
      break;

    case "save-as":
      await saveFile(true);
      break;

    case "flatten":
      await flattenFile();
      break;

    case "redact":
      redactTool.open();
      break;

    case "add-password":
      await addPassword(cur);
      break;

    case "remove-password":
      await removePassword(cur);
      break;

    case "cert-sign":
      await certSign(cur);
      break;

    case "compress":
      if (cur.filePath) compressModal.open();
      break;

    case "ocr":
      void recognizeText(cur);
      break;

    case "clean-scan":
      void openCleanSheet(cur);
      break;

    case "export-images":
      openExportSheet();
      break;

    case "images-to-pdf":
      openImagesSheet();
      break;

    case "export-text":
      void exportText(cur);
      break;

    case "rotate":
      if (cur.viewer.isLoaded()) {
        await cur.viewer.rotate();
        if (!cur.converted) setDirty(true);
      }
      break;

    case "pages":
      openPages();
      break;

    case "split":
      openSplit();
      break;

    case "merge":
      openMergeModal();
      break;

    case "zoom-in":
    case "zoom-out":
      if (cur.viewer.isLoaded()) {
        cur.fitMode = "none"; toolbar.updateFitMode(cur.fitMode);
        await cur.viewer.setScale(snapZoom(cur.viewer.scale, e.type === "zoom-in" ? 1 : -1));
        toolbar.updateZoom(cur.viewer.scale);
      }
      break;

    case "zoom-set":
      if (cur.viewer.isLoaded()) {
        cur.fitMode = "none"; toolbar.updateFitMode(cur.fitMode);
        await cur.viewer.setScale(e.scale);
        toolbar.updateZoom(cur.viewer.scale);
      }
      break;

    case "fit-width":
      if (cur.viewer.isLoaded()) {
        cur.fitMode = cur.fitMode === "fit-width" ? "none" : "fit-width";
        toolbar.updateFitMode(cur.fitMode);
        if (cur.fitMode === "fit-width") await applyFitMode();
      }
      break;

    case "fit-height":
      if (cur.viewer.isLoaded()) {
        cur.fitMode = cur.fitMode === "fit-height" ? "none" : "fit-height";
        toolbar.updateFitMode(cur.fitMode);
        if (cur.fitMode === "fit-height") await applyFitMode();
      }
      break;

    case "page-prev":
      if (cur.viewer.isLoaded()) cur.viewer.goToPage(cur.viewer.currentPage - cur.viewer.columnCount);
      break;

    case "page-next":
      if (cur.viewer.isLoaded()) cur.viewer.goToPage(cur.viewer.currentPage + cur.viewer.columnCount);
      break;

    case "page-goto":
      if (cur.viewer.isLoaded()) cur.viewer.goToPage(e.page);
      break;

    case "note-place": {
      // The Note tool from the keyboard: a note in view on the current page,
      // its text box focused (then Shift+Tab to its icon, to move it).
      if (!writable("annotate")) break;
      const pv = cur.viewer.pageViews.find(p => p.pageNum === cur.viewer.currentPage);
      const view = pv?.wrapper.closest(".viewer-scroll");
      const spot = pv?.rendered && view ? noteSpotInView(pv.wrapper.getBoundingClientRect(), view.getBoundingClientRect()) : null;
      if (pv && spot) pv.overlay.placeNote(...spot);
      break;
    }

    case "tool-change":
      toolState.tool = e.tool;
      // The tool applies in every tab (and both panes).
      for (const t of docs.values()) for (const pv of t.viewer.pageViews) pv.overlay.setTool(e.tool);
      for (const t of docs.values()) refreshTextEditLayers(t);
      if (e.tool === "editText") enterEditText();
      editingTextAnn  = null;
      editingShapeAnn = null;
      editingMarkupAnn = null;
      editingInkAnn = null;
      if (!isInkTool(e.tool)) toolbar.hideInkStyles();
      if (e.tool === "text") {
        toolbar.showTextStyles(toolState);
        toolbar.hideShapeStyles();
        toolbar.hideMarkupStyles();
      } else if (e.tool === "rect" || e.tool === "circle") {
        toolbar.showShapeStyles(toolState);
        toolbar.hideTextStyles();
        toolbar.hideMarkupStyles();
      } else if (isMarkupTool(e.tool)) {
        toolbar.hideTextStyles();
        toolbar.hideShapeStyles();
        toolbar.showMarkupStyles(e.tool, toolState.markupColors[e.tool]);
        // Text selected before picking the tool is marked right away.
        markCurrentSelection();
      } else if (isInkTool(e.tool)) {
        toolbar.hideTextStyles();
        toolbar.hideShapeStyles();
        toolbar.hideMarkupStyles();
        toolbar.showInkStyles(toolState, e.tool);
      } else {
        toolbar.hideTextStyles();
        toolbar.hideShapeStyles();
        toolbar.hideMarkupStyles();
      }
      break;

    case "style-change":
      Object.assign(toolState, e.style);
      for (const t of docs.values()) for (const pv of t.viewer.pageViews) pv.overlay.setStyle(toolState);
      if (editingTextAnn) {
        const pv = cur.viewer.pageViews.find(p => p.pageNum === editingTextAnn!.page);
        pv?.overlay.applyTextAnnotationStyle(editingTextAnn, e.style);
        setDirty(true);
      } else if (editingShapeAnn) {
        const pv = cur.viewer.pageViews.find(p => p.pageNum === editingShapeAnn!.page);
        pv?.overlay.applyShapeAnnotationStyle(editingShapeAnn, e.style.color, e.style.strokeWidth);
        setDirty(true);
      } else if (editingMarkupAnn) {
        const pv = cur.viewer.pageViews.find(p => p.pageNum === editingMarkupAnn!.page);
        pv?.overlay.applyMarkupAnnotationColor(editingMarkupAnn, toolState.markupColors[editingMarkupAnn.style]);
        setDirty(true);
      } else if (editingInkAnn) {
        const pv = cur.viewer.pageViews.find(p => p.pageNum === editingInkAnn!.page);
        pv?.overlay.applyInkAnnotationStyle(editingInkAnn, toolState.color, toolState.inkWidth, toolState.inkNib);
        setDirty(true);
      }
      break;

    case "layer-change": {
      const ann = editingTextAnn ?? editingShapeAnn;
      if (ann) {
        if (e.dir === "front") cur.store.bringToFront(ann);
        else cur.store.sendToBack(ann);
        const pv = cur.viewer.pageViews.find(p => p.pageNum === ann.page);
        pv?.overlay.reorderTextAnnotation(ann, e.dir);
        setDirty(true);
      }
      break;
    }

    case "signature":
      sigModal.open();
      break;

    case "print":
      openPrint();
      break;

    case "settings":
      void openSettings();
      break;

    case "annotate-done":
      setAnnotationMode(false);
      break;

    case "slideshow":
      openSlideshowModal(e.from);
      break;

    case "undo":
      undo();
      break;

    case "redo":
      redo();
      break;
  }
});

// ── Keyboard shortcuts ────────────────────────────────────────────────────────

async function zoomBy(dir: 1 | -1 | 0): Promise<void> {
  if (!cur.viewer.isLoaded()) return;
  cur.fitMode = "none"; toolbar.updateFitMode(cur.fitMode);
  await cur.viewer.setScale(dir === 0 ? CSS_UNITS : snapZoom(cur.viewer.scale, dir));
  toolbar.updateZoom(cur.viewer.scale);
}

function undo(): void {
  const prev = cur.history.undo(cur.store.getAll());
  if (prev) { cur.store.replaceAll(prev); syncAllPageOverlays(); refreshTextEditLayers(); setDirty(true); }
}

function redo(): void {
  const next = cur.history.redo(cur.store.getAll());
  if (next) { cur.store.replaceAll(next); syncAllPageOverlays(); refreshTextEditLayers(); setDirty(true); }
}

async function runShortcut(action: ShortcutAction): Promise<void> {
  if (!writable(action)) return;
  switch (action) {
    case "slideshow-first":
    case "slideshow-current":
      if (!slideshowModal.isOpen()) openSlideshowModal(action === "slideshow-current" ? "current" : "first");
      break;
    case "undo": undo(); break;
    case "redo": redo(); break;
    case "open": await openFile(); break;
    case "close-tab": if (cur !== noTab) await closeTab(cur.id); break;
    case "next-tab": case "prev-tab": {
      const id = model.neighbor(action === "next-tab" ? 1 : -1);
      if (id) await activateTab(id);
      break;
    }
    case "toggle-split": await toggleSplit(); break;
    case "save-as": await saveFile(true); break;
    case "save": await saveFile(false); break;
    case "print": openPrint(); break;
    case "compress": if (cur.filePath) compressModal.open(); break;
    case "zoom-in": await zoomBy(1); break;
    case "zoom-out": await zoomBy(-1); break;
    case "zoom-reset": await zoomBy(0); break;
    case "page-next": cur.viewer.goToPage(cur.viewer.currentPage + cur.viewer.columnCount); break;
    case "page-prev": cur.viewer.goToPage(cur.viewer.currentPage - cur.viewer.columnCount); break;
    default:
      if (action.startsWith("tab-")) {
        const id = model.byNumber(Number(action.slice(4)));
        if (id) await activateTab(id);
      }
  }
}

document.addEventListener("keydown", async (e) => {
  // F5 / Shift+F5 work even in a text field (F5 would reload WebView2).
  const typing = isTyping(document.activeElement);
  const action = typing ? globalShortcutFor(e) : shortcutFor(e);
  if (!action) return;
  // In Manage pages, Ctrl+Z and Ctrl+Y undo and redo its pending changes, not the annotations.
  if ((action === "undo" || action === "redo") && pageManagerModal.isOpen()) return;
  // Page keys only act (and only swallow the key) with a document open.
  if ((action === "page-next" || action === "page-prev") && !cur.viewer.isLoaded()) return;
  // Tab keys only act with a document open (Ctrl+Tab moves the focus otherwise).
  if ((action === "next-tab" || action === "prev-tab" || action.startsWith("tab-")) && docs.size === 0) return;
  if (tabStrip.isMenuOpen()) return;
  e.preventDefault();
  await runShortcut(action);
});

// ── Tool rail ─────────────────────────────────────────────────────────────────

/** Back to the document: closes any sheet, Settings and Manage pages (asking before dropping page changes). */
async function leavePages(): Promise<boolean> {
  if (!(await confirmDiscardPages())) return false;
  Sheet.closeCurrent();
  settingsModal.close(false);
  pageManagerModal.close();
  return true;
}

/** Read, Annotate, or with `edit` the Edit section (annotate mode, Edit text as its only tool). */
function setAnnotationMode(on: boolean, edit = false): void {
  toolbar.setAnnotationMode(on, edit);
  rail.setActive(!on ? "read" : edit ? "edit" : "annotate");
}

function openPrint(): void {
  if (cur.viewer.isLoaded()) printModal.open(cur.viewer.pageCount, cur.viewer.currentPage);
}

function openSplit(): void {
  const doc = cur.viewer.document;
  if (!cur.viewer.isLoaded() || !cur.filePath || !doc) return;
  const stem = splitPath(cur.filePath)[0].replace(/\.pdf$/i, "");
  splitModal.open(cur.viewer.pageCount, stem, page => renderPageThumbnail(doc, page, 30));
}

// The rail shows which tool's sheet is open, then goes back to Read or Annotate.
const SHEET_TOOLS: Record<string, RailTool> = {
  "signature-modal": "sign",
  "merge-modal": "merge",
  "split-modal": "split",
  "compress-modal": "compress",
  "scan-modal": "scan",
  "redact-modal": "redact",
  "print-modal": "print",
  "slideshow-modal": "present",
};
function restoreRail(): void {
  rail.setActive(pageManagerModal.isOpen() ? "pages" : toolbar.editMode ? "edit" : toolbar.annotationMode ? "annotate" : "read");
}

/** Manage pages has rotations or deletions not applied yet: ask before dropping them. */
async function confirmDiscardPages(): Promise<boolean> {
  if (!pageManagerModal.isOpen() || !pageManagerModal.hasChanges()) return true;
  try {
    return await ask("Discard the changes to the pages?", { title: "Manage pages", kind: "warning" });
  } catch {
    return window.confirm("Discard the changes to the pages?"); // browser preview
  }
}

document.addEventListener("sheet-change", (e: Event) => {
  const { id, open } = (e as CustomEvent<{ id: string; open: boolean }>).detail;
  const tool = SHEET_TOOLS[id];
  if (!tool) return;
  if (open) {
    // A sheet sits beside the document, or beside Manage pages (whose pending
    // changes stay); Settings gives way. Focus is already in the sheet.
    settingsModal.close(false);
    rail.setActive(tool);
  } else if (rail.current === tool) {
    restoreRail();
  }
});

// Manage pages and Settings take over the work area; the rail stays.
function openPages(): void {
  if (!cur.viewer.isLoaded() || !cur.viewer.document) return;
  if (pageManagerModal.isOpen()) { rail.setActive("pages"); return; } // keep its pending changes
  Sheet.closeCurrent();
  settingsModal.close(false);
  void pageManagerModal.open(cur.viewer.document, cur.viewer.pageCount);
  rail.setActive("pages");
}

async function openSettings(): Promise<void> {
  if (!(await confirmDiscardPages())) return;
  Sheet.closeCurrent();
  pageManagerModal.close();
  settingsModal.open();
  rail.setActive("settings");
}

pageManagerModal.onClose(() => { if (rail.current === "pages") restoreRail(); });
settingsModal.onClose(() => { if (rail.current === "settings") restoreRail(); });

rail.onSelect((tool: RailTool) => {
  if (!writable(tool)) { restoreRail(); return; }
  switch (tool) {
    case "read":
      void leavePages().then(ok => { if (ok) setAnnotationMode(false); else rail.setActive("pages"); });
      break;
    case "annotate":
      // A second click leaves; from Edit, it switches to the annotation tools.
      void leavePages().then(ok => { if (ok) setAnnotationMode(!toolbar.annotationMode || toolbar.editMode); else rail.setActive("pages"); });
      break;
    case "edit":
      void leavePages().then(ok => { if (ok) setAnnotationMode(!toolbar.editMode, true); else rail.setActive("pages"); });
      break;
    case "sign": sigModal.open(); break;
    case "pages": openPages(); break;
    case "split": openSplit(); break;
    case "merge": openMergeModal(); break;
    case "compress": if (cur.filePath) compressModal.open(); break;
    case "scan": void openScanSheet(); break;
    case "redact": redactTool.open(); break;
    case "print": openPrint(); break;
    case "present": openSlideshowModal("first"); break;
    case "settings": void openSettings(); break;
  }
});

// ── Signature events ──────────────────────────────────────────────────────────

// Floating signature preview that follows the cursor during placement
const sigPreview = document.createElement("img");
sigPreview.className = "sig-preview";
document.body.appendChild(sigPreview);

function showSigPreview(b64: string): void {
  sigPreview.src = `data:image/png;base64,${b64}`;
  sigPreview.style.display = "block";
}

function hideSigPreview(): void {
  sigPreview.style.display = "none";
  sigPreview.src = "";
}

document.addEventListener("mousemove", (e: MouseEvent) => {
  if (!pendingSignature) return;
  sigPreview.style.left = `${e.clientX}px`;
  sigPreview.style.top  = `${e.clientY}px`;
});

sigModal.onSignatureReady((imageData: string, width: number, height: number, vector?: SignatureVector) => {
  if (pendingCert) { forgetCert(pendingCert.choice); pendingCert = null; }
  pendingSignature = imageData;
  pendingSignatureVector = vector;
  pendingSignatureSize = signatureStampSize(width, height);
  showSigPreview(imageData);
  panesEl.style.cursor = "none";
  showToast("Click on the page to place your signature. Press Esc to cancel.");
});

// Click on a page wrapper to place signature (in either pane)
panesEl.addEventListener("click", (e: MouseEvent) => {
  if (!pendingSignature) return;
  const wrapper = (e.target as HTMLElement).closest(".page-wrapper") as HTMLElement | null;
  if (!wrapper) return;
  const rect = wrapper.getBoundingClientRect();
  placePendingSignature(wrapper, e.clientX - rect.left, e.clientY - rect.top);
});

/** Places the pending signature at (x, y) of a page wrapper. */
function placePendingSignature(wrapper: HTMLElement, x: number, y: number): void {
  if (!pendingSignature) return;
  if (pendingCert?.tab.closed) {
    // The document being signed was closed meanwhile: nothing to sign.
    forgetCert(pendingCert.choice);
    pendingCert = null;
    pendingSignature = null;
    hideSigPreview();
    panesEl.style.cursor = "";
    return;
  }
  const tab = docs.get((wrapper.closest(".viewer-scroll") as HTMLElement | null)?.dataset.tab ?? "");
  if (!tab) return;
  const { store, history } = tab;

  const pageNum = parseInt(wrapper.dataset.page ?? "0");
  const pv = tab.viewer.pageViews.find(p => p.pageNum === pageNum);
  if (!pv) return;
  if (!writable("sign", tab)) return;

  if (pendingCert) {
    // A certificate signature goes on the document being signed only.
    if (tab !== pendingCert.tab) return;
    const { choice, at } = pendingCert;
    const box = pv.overlay.signatureBoxAt(x, y, pendingSignature, pendingSignatureSize.width, pendingSignatureSize.height);
    pendingCert = null;
    pendingSignature = null;
    hideSigPreview();
    panesEl.style.cursor = "";
    void finishCertSign(tab, choice, box, at);
    return;
  }

  history.push(store.getAll());
  const ann = pv.overlay.placeSignature(x, y, pendingSignature, pendingSignatureSize.width, pendingSignatureSize.height, pendingSignatureVector);
  store.add(ann);
  setDirty(true, tab);
  tab.signedSinceSave = true;

  pendingSignature = null;
  hideSigPreview();
  panesEl.style.cursor = "";
  toolbar.clearActiveTool();
}

// ── Context menu ──────────────────────────────────────────────────────────────

const ctxMenu    = document.getElementById("ctx-menu")!;
const ctxCopyBtn = document.getElementById("ctx-copy") as HTMLButtonElement;

document.addEventListener("contextmenu", (e: MouseEvent) => {
  e.preventDefault();
  const sel = window.getSelection()?.toString() ?? "";
  ctxCopyBtn.disabled = sel.length === 0;
  ctxMenu.style.left = `${e.clientX}px`;
  ctxMenu.style.top  = `${e.clientY}px`;
  ctxMenu.classList.remove("hidden");
});

ctxCopyBtn.addEventListener("click", async () => {
  const text = window.getSelection()?.toString() ?? "";
  if (text) await navigator.clipboard.writeText(text);
  ctxMenu.classList.add("hidden");
});

document.addEventListener("mousedown", (e: MouseEvent) => {
  if (!ctxMenu.contains(e.target as Node)) ctxMenu.classList.add("hidden");
});

// ── Text markup: a selection made with a markup tool is marked ────────────────

/** Marks the text selected in the current document with the markup tool in hand. */
function markCurrentSelection(): void {
  const tool = toolState.tool;
  if (!isMarkupTool(tool) || !cur.viewer.isLoaded()) return;
  markSelection(getSelection(), cur.scrollEl, cur.viewer.pageViews, tool, toolState.markupColors[tool]);
}
// Once the mouse (or Shift with the arrows, in caret browsing) ends the selection.
document.addEventListener("mouseup", () => { if (isMarkupTool(toolState.tool)) setTimeout(markCurrentSelection, 0); });
document.addEventListener("keyup", (e) => { if (e.key === "Shift" && isMarkupTool(toolState.tool)) markCurrentSelection(); });

// ── Escape / zoom keyboard shortcuts (window-level) ──────────────────────────

window.addEventListener("keydown", async (e: KeyboardEvent) => {
  if (e.ctrlKey && (e.key === "+" || e.key === "=" || e.key === "-")) {
    // Already zoomed by the shortcut handler (it runs first, on document):
    // only zoom here when a text field had focus. Zooming twice skipped a step.
    if (e.defaultPrevented || !cur.viewer.isLoaded()) return;
    e.preventDefault();
    cur.fitMode = "none"; toolbar.updateFitMode(cur.fitMode);
    await cur.viewer.setScale(snapZoom(cur.viewer.scale, e.key === "-" ? -1 : 1));
    toolbar.updateZoom(cur.viewer.scale);
    return;
  }
  // Enter places a pending signature from the keyboard: at the bottom of the current page.
  if (e.key === "Enter" && pendingSignature && !e.defaultPrevented && !isTyping(document.activeElement)) {
    const tab = pendingCert?.tab ?? cur;
    const wrapper = tab.scrollEl.querySelector<HTMLElement>(`.page-wrapper[data-page="${tab.viewer.currentPage}"]`);
    if (wrapper) {
      e.preventDefault();
      placePendingSignature(wrapper, wrapper.clientWidth * 0.68, wrapper.clientHeight * 0.88);
    }
    return;
  }
  if (e.key !== "Escape") return;
  const handled = e.defaultPrevented; // a menu, Manage pages or Settings took it
  if (pendingSignature) {
    if (pendingCert) { forgetCert(pendingCert.choice); pendingCert = null; }
    pendingSignature = null;
    hideSigPreview();
    panesEl.style.cursor = "";
    showToast("Signature placement cancelled.");
  } else if (toolState.tool !== "select") {
    toolState.tool = "select";
    for (const t of docs.values()) for (const pv of t.viewer.pageViews) pv.overlay.setTool("select");
    toolbar.clearActiveTool();
    editingTextAnn  = null;
    editingShapeAnn = null;
    editingMarkupAnn = null;
    editingInkAnn = null;
    toolbar.hideTextStyles();
    toolbar.hideShapeStyles();
    toolbar.hideMarkupStyles();
    toolbar.hideInkStyles();
  } else if (!handled && Sheet.isAnyOpen()) {
    // Esc closes the open sheet even when focus is outside it (e.g. on the document).
    Sheet.closeCurrent(true);
  }
});

// ── Ctrl+wheel zoom ───────────────────────────────────────────────────────────

panesEl.addEventListener("wheel", async (e: WheelEvent) => {
  if (!e.ctrlKey || !cur.viewer.isLoaded()) return;
  e.preventDefault();
  // Zooms the pane under the pointer (focused by the capture listener of its scroller on click only).
  const tab = docs.get((e.target as HTMLElement).closest<HTMLElement>(".viewer-scroll")?.dataset.tab ?? "");
  if (tab && tab !== cur && model.paneOf(tab.id) !== null) {
    model.focusPane(model.paneOf(tab.id)!);
    await syncView();
  }
  cur.fitMode = "none"; toolbar.updateFitMode(cur.fitMode);
  await cur.viewer.setScale(snapZoom(cur.viewer.scale, e.deltaY < 0 ? 1 : -1));
  toolbar.updateZoom(cur.viewer.scale);
}, { passive: false });

// ── Drag-drop ─────────────────────────────────────────────────────────────────

/** Shows what dropping will do: open the file, or merge several. */
function showDropOverlay(paths: string[]): void {
  const t = tr();
  if (imagesSheet.isOpen()) {
    // Images dropped while making a PDF are added to its list.
    const images = paths.filter(isImagePath);
    document.getElementById("drop-file")!.textContent = images.length >= 2
      ? plural(t, "mergeFilesOne", "mergeFilesOther", images.length)
      : splitPath(images[0] ?? paths[0] ?? "")[0];
    document.getElementById("drop-title")!.textContent = t.imagesAddOrDrop ?? "";
    document.getElementById("drop-sub")!.textContent = "";
    document.getElementById("drop-overlay")!.classList.remove("hidden");
    return;
  }
  const pdfs = paths.filter(p => kindOf(p) !== null);
  const merging = mergeModal.isOpen();
  if (pageManagerModal.isOpen()) {
    // Dropped on Manage pages: the pages of the PDFs go into the document.
    const inserted = paths.filter(p => p.toLowerCase().endsWith(".pdf"));
    document.getElementById("drop-file")!.textContent = inserted.length >= 2
      ? plural(t, "mergeFilesOne", "mergeFilesOther", inserted.length)
      : splitPath(paths[0] ?? "")[0];
    document.getElementById("drop-title")!.textContent = t.pmDropInsert ?? "Drop to insert the pages into this document";
    document.getElementById("drop-sub")!.textContent = "";
    document.getElementById("drop-overlay")!.classList.remove("hidden");
    return;
  }
  document.getElementById("drop-file")!.textContent = pdfs.length >= 2
    ? plural(t, "mergeFilesOne", "mergeFilesOther", pdfs.length)
    : splitPath(paths[0] ?? "")[0];
  document.getElementById("drop-title")!.textContent = merging
    ? t.dropAddTitle ?? ""
    : pdfs.length >= 2 ? t.dropOpenTabs ?? "Open in tabs" : t.dropTitle ?? "";
  document.getElementById("drop-sub")!.textContent = merging || pdfs.length >= 2 ? "" : t.dropSub ?? "";
  document.getElementById("drop-overlay")!.classList.remove("hidden");
}

function hideDropOverlay(): void {
  document.getElementById("drop-overlay")!.classList.add("hidden");
}

(async () => {
  try {
    await appWindow.onDragDropEvent(async (event) => {
      if (event.payload.type === "enter") {
        if (!slideshow.isActive()) showDropOverlay(event.payload.paths);
      } else if (event.payload.type === "leave") {
        hideDropOverlay();
      } else if (event.payload.type === "drop") {
        hideDropOverlay();
        if (slideshow.isActive()) return; // the slideshow keeps showing its document
        const images = event.payload.paths.filter((p: string) => isImagePath(p));
        if (imagesSheet.isOpen()) {
          // Images dropped while making a PDF are added to its list.
          if (images.length > 0) imagesSheet.addFiles(images);
          if (images.length < event.payload.paths.length) showToast(tr().imagesOnlyImages ?? "Only images can be added.", true);
          return;
        }
        if (pageManagerModal.isOpen()) {
          // Dropped on Manage pages: insert the pages where they were dropped.
          const pdfs = event.payload.paths.filter((p: string) => p.toLowerCase().endsWith(".pdf"));
          if (pdfs.length < event.payload.paths.length) showToast(tr().pmInsertOnlyPdf ?? "Only PDF files can be inserted.", true);
          const dpr = window.devicePixelRatio || 1;
          const at = event.payload.position;
          void insertFiles(pdfs, at ? pageManagerModal.slotAtPoint(at.x / dpr, at.y / dpr) : null);
          return;
        }
        if (mergeModal.isOpen()) {
          // Files dropped while merging are added to the list.
          const pdfs = event.payload.paths.filter((p: string) => p.toLowerCase().endsWith(".pdf"));
          if (pdfs.length > 0) mergeModal.addFiles(pdfs);
          if (pdfs.length < event.payload.paths.length) showToast("Only PDF files can be merged.", true);
          return;
        }
        const docsDropped = event.payload.paths.filter((p: string) => kindOf(p) !== null);
        // Each PDF, image or comic in its own tab (merging stays in its menu).
        for (const p of docsDropped) await openPath(p);
        for (const p of event.payload.paths) {
          if (kindOf(p) === null) reportOpenFailure(p, /\.cbr$/i.test(p) ? "FORMAT_RAR" : "FORMAT_UNSUPPORTED");
        }
        // Images open as they are; one PDF made from them is a click away
        // (not over a message saying some files could not be opened).
        if (images.length > 0 && docsDropped.length === event.payload.paths.length) {
          const t = tr();
          showToast(t.imagesDroppedOffer ?? "Make one PDF from these images?", false, {
            action: { label: t.menuImagesToPdf ?? "Create PDF from images…", run: () => openImagesSheet(images) },
          });
        }
      }
    });
  } catch {
    // Fallback for dev server / browser preview
  }
})();
