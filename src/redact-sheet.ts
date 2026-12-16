// The Redact side sheet: how to mark (areas or text), finding text to mark,
// marking a whole page, the list of marks (each can be removed), then
// "Apply redactions…". It only shows and asks; main.ts keeps the marks
// (redact.ts), draws them on the pages (redact-layer.ts) and applies them.
// Everything here works from the keyboard: Find and "Mark the whole page"
// mark without a pointer, and results are announced in a polite live region.

import { Sheet } from "./sheet";
import { fill, plural, type Translations } from "./i18n";
import type { RedactMark } from "./redact";

export type RedactMode = "area" | "text";

export class RedactSheet {
  private readonly sheet: Sheet;
  private readonly el: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly find: HTMLInputElement;
  private readonly findBtn: HTMLButtonElement;
  private readonly pageBtn: HTMLButtonElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly applyBtn: HTMLButtonElement;
  private readonly list: HTMLUListElement;
  private readonly count: HTMLElement;
  private readonly status: HTMLElement;
  private t: Partial<Translations> = {};
  private marks: RedactMark[] = [];
  private busy = false;
  private modeHandlers: ((m: RedactMode) => void)[] = [];
  private findHandlers: ((q: string) => void)[] = [];
  private removeHandlers: ((id: number) => void)[] = [];

  constructor() {
    this.el = document.getElementById("redact-modal")!;
    this.sheet = new Sheet(this.el, { canClose: () => !this.busy });
    this.hint = document.getElementById("redact-hint")!;
    this.find = document.getElementById("redact-find") as HTMLInputElement;
    this.findBtn = document.getElementById("redact-find-btn") as HTMLButtonElement;
    this.pageBtn = document.getElementById("redact-page-btn") as HTMLButtonElement;
    this.clearBtn = document.getElementById("redact-clear-btn") as HTMLButtonElement;
    this.applyBtn = document.getElementById("redact-apply-btn") as HTMLButtonElement;
    this.list = document.getElementById("redact-list") as HTMLUListElement;
    this.count = document.getElementById("redact-count")!;
    this.status = document.getElementById("redact-status")!;
    document.getElementById("redact-close-btn")!.addEventListener("click", () => this.close());
    document.getElementById("redact-cancel-btn")!.addEventListener("click", () => this.close());
    for (const input of this.modeInputs()) {
      input.addEventListener("change", () => {
        this.showHint();
        for (const cb of this.modeHandlers) cb(this.mode());
      });
    }
    const runFind = () => {
      const q = this.find.value.trim();
      if (q) for (const cb of this.findHandlers) cb(q);
    };
    this.findBtn.addEventListener("click", runFind);
    this.find.addEventListener("keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); runFind(); }
    });
    this.list.addEventListener("click", e => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-mark]");
      if (btn) for (const cb of this.removeHandlers) cb(Number(btn.dataset["mark"]));
    });
    this.render();
  }

  open(): void { this.sheet.open(this.find); }
  close(): void { this.sheet.close(); }
  isOpen(): boolean { return this.sheet.isOpen(); }

  mode(): RedactMode {
    return (this.modeInputs().find(i => i.checked)?.value as RedactMode) ?? "area";
  }

  setTranslations(t: Partial<Translations>): void {
    this.t = t;
    this.showHint();
    this.render();
  }

  setMarks(marks: RedactMark[]): void {
    this.marks = marks;
    this.render();
  }

  /** Says `text` to screen readers (and shows it under the list). */
  announce(text: string): void { this.status.textContent = text; }

  /** Applying: the controls wait. */
  setBusy(busy: boolean): void {
    this.busy = busy;
    for (const el of [this.find, this.findBtn, this.pageBtn, ...this.modeInputs()]) el.disabled = busy;
    this.render();
  }

  /** "Page 3 · Jean Dupont" or "Page 1 · Area". */
  label(m: RedactMark): string {
    const page = fill(this.t.redactMarkPageN ?? "Page {n}", { n: m.page });
    const what = m.text?.replace(/\s+/g, " ").trim() || (this.t.redactMarkArea ?? "Area");
    return `${page} · ${what}`;
  }

  onModeChange(cb: (m: RedactMode) => void): void { this.modeHandlers.push(cb); }
  onFind(cb: (query: string) => void): void { this.findHandlers.push(cb); }
  onRemove(cb: (id: number) => void): void { this.removeHandlers.push(cb); }
  onMarkPage(cb: () => void): void { this.pageBtn.addEventListener("click", cb); }
  onClear(cb: () => void): void { this.clearBtn.addEventListener("click", cb); }
  onApply(cb: () => void): void { this.applyBtn.addEventListener("click", cb); }
  onClose(cb: () => void): void { this.sheet.onClose(cb); }

  private showHint(): void {
    this.hint.textContent = this.mode() === "text"
      ? (this.t.redactTextHint ?? "Select text on the page: it is marked when you let go.")
      : (this.t.redactAreaHint ?? "Drag a box over the page.");
  }

  private render(): void {
    const n = this.marks.length;
    this.count.textContent = n ? plural(this.t, "redactCountOne", "redactCountOther", n) : "";
    this.applyBtn.disabled = this.busy || n === 0;
    this.clearBtn.disabled = this.busy || n === 0;
    this.list.replaceChildren();
    if (!n) {
      const li = document.createElement("li");
      li.className = "redact-empty";
      li.textContent = this.t.redactNoMarks ?? "No marks yet.";
      this.list.append(li);
      return;
    }
    for (const m of this.marks) {
      const li = document.createElement("li");
      const label = document.createElement("span");
      label.className = "redact-mark-label";
      label.textContent = this.label(m);
      label.title = label.textContent;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ib";
      btn.dataset["mark"] = String(m.id);
      btn.disabled = this.busy;
      const name = fill(this.t.redactRemoveMark ?? "Remove {mark}", { mark: label.textContent });
      btn.setAttribute("aria-label", name);
      btn.title = name;
      btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 3.5l9 9m0-9-9 9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>`;
      li.append(label, btn);
      this.list.append(li);
    }
  }

  private modeInputs(): HTMLInputElement[] {
    return [...this.el.querySelectorAll<HTMLInputElement>('input[name="redact-mode"]')];
  }
}
