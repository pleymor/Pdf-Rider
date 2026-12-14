// The "Clean up the scan" side sheet: the colours (colour by default), a
// before / after preview of a scanned page, then "Clean up and save as…",
// with the progress and a Cancel button while it runs. main.ts does the work.

import { Sheet } from "./sheet";
import type { CleanMode } from "./cleanup";

export class CleanSheet {
  private readonly sheet: Sheet;
  private readonly el: HTMLElement;
  private readonly before: HTMLImageElement;
  private readonly after: HTMLImageElement;
  private readonly note: HTMLElement;
  private readonly run: HTMLButtonElement;
  private readonly cancel: HTMLButtonElement;
  private readonly progressRow: HTMLElement;
  private readonly progress: HTMLProgressElement;
  private readonly progressText: HTMLElement;
  private busy = false;
  private closeLabel = "Close";
  private cancelLabel = "Cancel";
  private urls: string[] = [];
  private modeHandlers: ((m: CleanMode) => void)[] = [];
  private cancelHandlers: (() => void)[] = [];
  private closeHandlers: (() => void)[] = [];

  constructor() {
    this.el = document.getElementById("clean-modal")!;
    // Another tool does not push it away while it cleans; closing it
    // (Esc, ×, Cancel) cancels the clean-up.
    this.sheet = new Sheet(this.el, { canClose: () => !this.busy });
    this.sheet.onClose(() => {
      if (this.busy) for (const cb of this.cancelHandlers) cb();
      this.clearPreview();
      for (const cb of this.closeHandlers) cb();
    });
    this.before = document.getElementById("clean-before-img") as HTMLImageElement;
    this.after = document.getElementById("clean-after-img") as HTMLImageElement;
    this.note = document.getElementById("clean-preview-note")!;
    this.run = document.getElementById("clean-run-btn") as HTMLButtonElement;
    this.cancel = document.getElementById("clean-cancel-btn") as HTMLButtonElement;
    this.progressRow = document.getElementById("clean-progress-row")!;
    this.progress = document.getElementById("clean-progress") as HTMLProgressElement;
    this.progressText = document.getElementById("clean-progress-text")!;
    document.getElementById("clean-close-btn")!.addEventListener("click", () => this.close());
    this.cancel.addEventListener("click", () => this.close());
    for (const input of this.modeInputs()) {
      input.addEventListener("change", () => { for (const cb of this.modeHandlers) cb(this.mode()); });
    }
  }

  open(): void { this.sheet.open(this.run); }

  close(): void { this.sheet.close(); }

  isOpen(): boolean { return this.sheet.isOpen(); }

  mode(): CleanMode {
    return (this.modeInputs().find(i => i.checked)?.value as CleanMode) ?? "color";
  }

  /** The labels of the footer button: Close, or Cancel while cleaning. */
  setLabels(close: string, cancel: string): void {
    this.closeLabel = close;
    this.cancelLabel = cancel;
    this.cancel.textContent = this.busy ? cancel : close;
  }

  setNote(text: string): void { this.note.textContent = text; }

  /** Shows `before` (a data or blob URL) and `after` (JPEG bytes, or null while it is prepared). */
  showPreview(before: string | null, after: Uint8Array | null): void {
    this.revoke();
    if (before) this.before.src = before; else this.before.removeAttribute("src");
    if (after) {
      const url = URL.createObjectURL(new Blob([after as BlobPart], { type: "image/jpeg" }));
      this.urls.push(url);
      this.after.src = url;
    } else {
      this.after.removeAttribute("src");
    }
  }

  clearPreview(): void {
    this.showPreview(null, null);
    this.setNote("");
  }

  /** Cleaning under way: the options wait, the footer button cancels. */
  setBusy(busy: boolean): void {
    this.busy = busy;
    this.run.disabled = busy;
    for (const i of this.modeInputs()) i.disabled = busy;
    this.progressRow.hidden = !busy;
    this.cancel.textContent = busy ? this.cancelLabel : this.closeLabel;
    if (!busy) this.setProgress(0, 1, "");
  }

  setProgress(done: number, total: number, text: string): void {
    this.progress.max = Math.max(total, 1);
    this.progress.value = done;
    this.progressText.textContent = text;
  }

  onModeChange(cb: (m: CleanMode) => void): void { this.modeHandlers.push(cb); }
  onRun(cb: () => void): void { this.run.addEventListener("click", cb); }
  /** The sheet closed (Cancel, ×, Esc) while cleaning. */
  onCancel(cb: () => void): void { this.cancelHandlers.push(cb); }
  onClose(cb: () => void): void { this.closeHandlers.push(cb); }

  private modeInputs(): HTMLInputElement[] {
    return [...this.el.querySelectorAll<HTMLInputElement>('input[name="clean-mode"]')];
  }

  private revoke(): void {
    for (const u of this.urls) URL.revokeObjectURL(u);
    this.urls = [];
  }
}
