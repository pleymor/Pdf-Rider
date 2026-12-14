// The bar above a scanned document: it offers to recognize the text (nothing
// runs without a click), then shows the progress with a Cancel button. It
// follows the tab in front (main.ts computes its state from the tab).

import type { Translations } from "./i18n";
import { fill } from "./i18n";

export type OcrBarState =
  | { kind: "hidden" }
  | { kind: "offer" }
  | { kind: "preparing" }
  | { kind: "progress"; done: number; total: number };

/** What the bar shows for a tab: running, offering (a scan not dismissed), or nothing. */
export function ocrBarState(tab: {
  scanned: boolean | null;
  ocrDismissed: boolean;
  ocrProgress: { done: number; total: number } | null;
  ocrRunning: boolean;
}): OcrBarState {
  if (tab.ocrRunning) {
    return tab.ocrProgress && tab.ocrProgress.total > 0
      ? { kind: "progress", done: tab.ocrProgress.done, total: tab.ocrProgress.total }
      : { kind: "preparing" };
  }
  return tab.scanned && !tab.ocrDismissed ? { kind: "offer" } : { kind: "hidden" };
}

export class OcrBar {
  private readonly text: HTMLElement;
  private readonly progress: HTMLProgressElement;
  private readonly run: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private readonly close: HTMLButtonElement;
  private state: OcrBarState = { kind: "hidden" };
  private t: Partial<Translations> = {};

  constructor(private readonly el: HTMLElement) {
    this.text = el.querySelector(".ocrbar-text")!;
    this.progress = el.querySelector("progress")!;
    this.run = el.querySelector<HTMLButtonElement>("#ocr-bar-run")!;
    this.cancel = el.querySelector<HTMLButtonElement>("#ocr-bar-cancel")!;
    this.close = el.querySelector<HTMLButtonElement>("#ocr-bar-close")!;
  }

  onRun(cb: () => void): void { this.run.addEventListener("click", cb); }
  onCancel(cb: () => void): void { this.cancel.addEventListener("click", cb); }
  onDismiss(cb: () => void): void { this.close.addEventListener("click", cb); }

  applyTranslations(t: Partial<Translations>): void {
    this.t = t;
    this.show(this.state);
  }

  show(state: OcrBarState): void {
    this.state = state;
    const t = this.t;
    this.el.hidden = state.kind === "hidden";
    this.el.dataset.state = state.kind;
    const busy = state.kind === "progress" || state.kind === "preparing";
    this.run.hidden = busy;
    this.close.hidden = busy;
    this.cancel.hidden = !busy;
    this.progress.hidden = !busy;
    if (state.kind === "offer") {
      this.text.textContent = t.ocrBarScanned ?? "This document is scanned: its text cannot be selected.";
    } else if (state.kind === "preparing") {
      this.text.textContent = t.ocrBarPreparing ?? "Looking for pages without text…";
      this.progress.removeAttribute("value");
    } else if (state.kind === "progress") {
      this.text.textContent = fill(t.ocrBarProgress ?? "Recognizing text: page {done} of {total}…", {
        done: Math.min(state.done + 1, state.total),
        total: state.total,
      });
      this.progress.max = state.total;
      this.progress.value = state.done;
    }
  }

  get current(): OcrBarState { return this.state; }
}
