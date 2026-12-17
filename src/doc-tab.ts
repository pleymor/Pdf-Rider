// One open document (a tab): its file, unsaved annotations, undo history,
// form values, view and its own scroller and viewer. A tab moves to another
// window as a snapshot, which carries everything not saved yet.

import { PdfViewer, type ViewState } from "./pdf-viewer";
import { AnnotationStore } from "./annotation-store";
import { AnnotationHistory } from "./annotation-history";
import { CSS_UNITS, type Annotation } from "./models";
import type { Lock } from "./tauri-bridge";
import type { DocKind } from "./formats";
import type { PageText } from "./text-edit";

export type FitMode = "none" | "fit-width" | "fit-height";

/**
 * How an open document is protected: the password it was opened with ("" with
 * an owner password only), whether its permissions restrict anything, and
 * whether that password is the owner password. Kept in memory only.
 */
export interface Protection {
  password: string;
  restricted: boolean;
  owner: boolean;
}

/** Everything a tab needs to go on in another window. */
export interface TabSnapshot {
  v: 1;
  id: string;
  filePath: string;
  outputPath: string | null;
  displayFilePath: string | null;
  protection: Protection | null;
  converted?: Exclude<DocKind, "pdf"> | null;
  editedCopy?: string | null;
  textEditsUnsaved?: boolean;
  dirty: boolean;
  annotations: Annotation[];
  history: { undo: string[]; redo: string[] };
  formValues: Array<[string, string]>;
  fitMode: FitMode;
  view: ViewState;
}

let counter = 0;

/** A tab id unique across the windows of the app (they share the process). */
export function newTabId(windowLabel: string): string {
  counter++;
  return `${windowLabel}-${Date.now().toString(36)}-${counter}`;
}

export class DocTab {
  filePath: string;
  /** Where Save writes after a Save As (null: the file itself). */
  outputPath: string | null = null;
  /** The copy the viewer shows (annotation streams stripped, or pages changed); null: the file. */
  displayFilePath: string | null = null;
  /** Protected (pdf/protect.rs): the viewer shows its unlocked copy, `displayFilePath`. */
  protection: Protection | null = null;
  /**
   * Opened from an image or a comic (formats.ts): the viewer shows the PDF
   * made from it (`displayFilePath`), read-only until saved as a PDF.
   */
  converted: Exclude<DocKind, "pdf"> | null = null;
  dirty = false;
  /** A signature was placed since the last save: the next save is a signed document (Store rating, #41). */
  signedSinceSave = false;
  /** Its certificate signatures, checked when it opened (src/cert-sign.ts); null: not checked yet. */
  signatures: import("./tauri-bridge").SignatureCheck[] | null = null;
  fitMode: FitMode = "none";
  /** View to reopen the document at after it was unloaded (or adopted). */
  view: ViewState = { scale: CSS_UNITS, rotation: 0, page: 1 };
  /** Scroll offset kept while the tab is hidden. */
  scrollTop = 0;
  /** Side by side: just placed in a pane, its page still to be fitted to it (`fitToPane`). */
  fitOnSplit = false;
  /** Shown in a pane of the side-by-side view. */
  inSplitPane = false;
  /** The zoom it had before the side-by-side view fitted it to its pane. */
  splitRestore: { scale: number } | null = null;
  /** A zoom to set when the tab is shown again (set while hidden, it would draw pages for nothing). */
  pendingScale: number | null = null;
  /** Closed: a load still under way must not ask anything for it. */
  closed = false;
  /** The document is being opened. */
  loading: Promise<void> | null = null;
  /** Looks scanned (a page drawn as an image, without text); null: not checked yet. */
  scanned: boolean | null = null;
  /** The bar offering to recognize the text was closed for this document. */
  ocrDismissed = false;
  /** Text recognition under way: how to stop it, and how far it is. */
  ocr: { ctrl: AbortController; progress: { done: number; total: number } | null } | null = null;
  /** "Clean up the scan" under way on this tab (the tab stays loaded meanwhile); aborting it cancels. */
  cleaning: AbortController | null = null;
  /** Edit text (#66): the editable text of the file the viewer shows, by page. */
  pageText: { path: string; pages: Map<number, Promise<PageText>> } | null = null;
  /** The copy Save wrote edited text to: later saves may go over it (the original was kept). */
  editedCopy: string | null = null;
  /**
   * Edited text is in the working copy the tab shows (Manage pages or OCR
   * wrote the pending edits into it) and not saved yet: Save still goes to a copy.
   */
  textEditsUnsaved = false;
  /** The document is digitally signed and the user was told editing breaks it. */
  signedWarned = false;

  readonly store = new AnnotationStore();
  readonly history = new AnnotationHistory();
  readonly formValues = new Map<string, string>();
  readonly scrollEl: HTMLElement;
  readonly viewer: PdfViewer;

  constructor(readonly id: string, filePath: string) {
    this.filePath = filePath;
    this.scrollEl = document.createElement("div");
    this.scrollEl.className = "viewer-scroll";
    this.scrollEl.tabIndex = 0;
    this.scrollEl.dataset.tab = id;
    this.scrollEl.hidden = true;
    this.viewer = new PdfViewer(this.scrollEl);
  }

  /** The file the viewer opens. */
  get loadPath(): string {
    return this.displayFilePath ?? this.filePath;
  }

  /** The protection to put back on every file written from the document (null: none). */
  get lock(): Lock | null {
    return this.protection ? { source: this.filePath, password: this.protection.password } : null;
  }

  /** Zoom, rotation and page now (from the viewer when the document is open). */
  currentView(): ViewState {
    return this.viewer.isLoaded() ? this.viewer.viewState : this.view;
  }

  snapshot(): TabSnapshot {
    return {
      v: 1,
      id: this.id,
      filePath: this.filePath,
      outputPath: this.outputPath,
      displayFilePath: this.displayFilePath,
      protection: this.protection,
      converted: this.converted,
      editedCopy: this.editedCopy,
      textEditsUnsaved: this.textEditsUnsaved,
      dirty: this.dirty,
      annotations: this.store.getAll(),
      history: this.history.exportState(),
      formValues: [...this.formValues.entries()],
      fitMode: this.fitMode,
      view: this.currentView(),
    };
  }

  static fromSnapshot(s: TabSnapshot): DocTab {
    const t = new DocTab(s.id, s.filePath);
    t.outputPath = s.outputPath;
    t.displayFilePath = s.displayFilePath;
    t.protection = s.protection ?? null;
    t.converted = s.converted ?? null;
    t.editedCopy = s.editedCopy ?? null;
    t.textEditsUnsaved = s.textEditsUnsaved ?? false;
    t.dirty = s.dirty;
    t.fitMode = s.fitMode;
    t.view = { ...s.view };
    for (const a of s.annotations) t.store.add(a);
    t.history.importState(s.history);
    for (const [k, v] of s.formValues) t.formValues.set(k, v);
    return t;
  }

  /** Validates what another window sent. */
  static isSnapshot(x: unknown): x is TabSnapshot {
    const s = x as TabSnapshot;
    return !!s && s.v === 1 && typeof s.id === "string" && typeof s.filePath === "string" &&
      Array.isArray(s.annotations) && Array.isArray(s.formValues) && !!s.history && !!s.view;
  }
}
