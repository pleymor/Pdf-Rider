// File › Export pages as images…: the format, the resolution, the pages, and
// whether the annotations and form values are drawn. The export itself runs
// in main.ts; the sheet shows its progress, and Cancel stops it.

import { fill, type Translations } from "./i18n";
import { Sheet } from "./sheet";
import { exportPages, type ExportChoice, type ExportFormat } from "./image-export";

export interface ExportRequest {
  format: ExportFormat;
  dpi: number;
  pages: number[];
  annotations: boolean;
}

export class ExportImagesSheet {
  private readonly sheet: Sheet;
  private readonly rangeInput: HTMLInputElement;
  private readonly rangeError: HTMLElement;
  private readonly annotations: HTMLInputElement;
  private readonly progressRow: HTMLElement;
  private readonly progressText: HTMLElement;
  private readonly progress: HTMLProgressElement;
  private readonly runBtn: HTMLButtonElement;
  private readonly currentLabel: HTMLElement;
  private t: Partial<Translations> = {};
  private pageCount = 1;
  private currentPage = 1;
  private busy = false;
  private confirm: ((req: ExportRequest) => Promise<boolean>) | null = null;
  private cancel: (() => void) | null = null;

  constructor(private readonly root: HTMLElement) {
    this.sheet = new Sheet(root, { canClose: () => !this.busy });
    const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
    this.rangeInput = q("#export-range-input");
    this.rangeError = q("#export-range-error");
    this.annotations = q("#export-annotations");
    this.progressRow = q("#export-progress-row");
    this.progressText = q("#export-progress-text");
    this.progress = q("#export-progress");
    this.runBtn = q("#export-run-btn");
    this.currentLabel = q("#export-current-label");
    q<HTMLButtonElement>("#export-close-btn").addEventListener("click", () => this.cancelOrClose());
    q<HTMLButtonElement>("#export-cancel-btn").addEventListener("click", () => this.cancelOrClose());
    // While exporting, Esc stops the export rather than closing the sheet.
    root.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.busy) { e.stopImmediatePropagation(); this.cancel?.(); }
    }, { capture: true });
    root.querySelectorAll<HTMLInputElement>('input[name="export-range"]').forEach(r => r.addEventListener("change", () => {
      const custom = this.choice("export-range") === "range";
      this.rangeInput.disabled = !custom;
      this.showError("");
      if (custom) this.rangeInput.focus();
    }));
    this.rangeInput.addEventListener("input", () => this.showError(""));
    this.rangeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); void this.run(); } });
    this.runBtn.addEventListener("click", () => void this.run());
  }

  applyTranslations(t: Translations): void {
    this.t = t;
    this.root.querySelectorAll<HTMLElement>(".export-dpi-text").forEach(el => {
      el.textContent = fill(t.exportDpi ?? "{n} dpi", { n: el.dataset["dpi"] ?? "" });
    });
    this.renderCurrent();
  }

  onConfirm(cb: (req: ExportRequest) => Promise<boolean>): void { this.confirm = cb; }
  onCancel(cb: () => void): void { this.cancel = cb; }
  isOpen(): boolean { return this.sheet.isOpen(); }

  /** Opens the sheet for a document of `pageCount` pages shown at `currentPage`. */
  open(pageCount: number, currentPage: number): void {
    if (this.busy) { this.sheet.open(); return; }
    this.pageCount = pageCount;
    this.currentPage = currentPage;
    this.renderCurrent();
    this.showError("");
    this.sheet.open(this.root.querySelector<HTMLInputElement>('input[name="export-format"]:checked'));
  }

  close(): void { if (!this.busy) this.sheet.close(); }

  setProgress(done: number, total: number, text: string): void {
    this.progressRow.hidden = false;
    this.progress.max = Math.max(1, total);
    this.progress.value = done;
    this.progressText.textContent = text;
  }

  private cancelOrClose(): void {
    if (this.busy) this.cancel?.();
    else this.sheet.close();
  }

  private renderCurrent(): void {
    this.currentLabel.textContent = `${this.t.exportCurrent ?? "Current page"} (${this.currentPage})`;
  }

  private choice(name: string): string {
    return this.root.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)!.value;
  }

  private showError(message: string): void {
    this.rangeError.textContent = message;
    this.rangeError.hidden = !message;
    this.rangeInput.setAttribute("aria-invalid", message ? "true" : "false");
  }

  private async run(): Promise<void> {
    if (this.busy || !this.confirm) return;
    const pages = exportPages(this.choice("export-range") as ExportChoice, this.currentPage, this.rangeInput.value, this.pageCount);
    if (!pages) {
      this.showError(this.t.exportRangeInvalid ?? "");
      this.rangeInput.focus();
      return;
    }
    const req: ExportRequest = {
      format: this.choice("export-format") as ExportFormat,
      dpi: Number(this.choice("export-dpi")),
      pages,
      annotations: this.annotations.checked,
    };
    this.setBusy(true);
    let done = false;
    try {
      done = await this.confirm(req);
    } finally {
      this.setBusy(false);
      if (done) this.sheet.close();
    }
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.runBtn.disabled = busy;
    this.root.querySelectorAll<HTMLInputElement>(".sheet-body input").forEach(el => {
      el.disabled = busy || (el === this.rangeInput && this.choice("export-range") !== "range");
    });
    if (!busy) {
      this.progressRow.hidden = true;
      this.progress.value = 0;
      this.progressText.textContent = "";
    }
  }
}
