// The "Scan" side sheet: recognize the text of a scanned document, export a
// document's text, and the recognition language (chosen in Settings).

import { Sheet } from "./sheet";

export class ScanSheet {
  private readonly sheet: Sheet;
  private readonly el: HTMLElement;

  constructor() {
    this.el = document.getElementById("scan-modal")!;
    this.sheet = new Sheet(this.el);
    for (const id of ["scan-close-btn", "scan-done-btn"]) {
      document.getElementById(id)!.addEventListener("click", () => this.close());
    }
  }

  /** `language`: the recognition language's name, shown under the Recognize button. */
  open(language: string, busy: boolean): void {
    this.setLanguage(language);
    this.setBusy(busy);
    this.sheet.open(document.getElementById(busy ? "scan-export-btn" : "scan-ocr-btn"));
  }

  close(): void { this.sheet.close(); }
  isOpen(): boolean { return this.sheet.isOpen(); }

  setLanguage(text: string): void {
    document.getElementById("scan-lang-text")!.textContent = text;
  }

  /** Recognition under way in the tab in front: the button waits. */
  setBusy(busy: boolean): void {
    (document.getElementById("scan-ocr-btn") as HTMLButtonElement).disabled = busy;
  }

  onRecognize(cb: () => void): void { this.button("scan-ocr-btn", cb); }
  onClean(cb: () => void): void { this.button("scan-clean-btn", cb); }
  onExport(cb: () => void): void { this.button("scan-export-btn", cb); }
  onChangeLanguage(cb: () => void): void { this.button("scan-lang-btn", cb); }

  private button(id: string, cb: () => void): void {
    document.getElementById(id)!.addEventListener("click", () => { this.close(); cb(); });
  }
}
