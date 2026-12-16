// The password dialogs of protected PDFs, side sheets like the app's other
// tools (focus moves in and stays, Esc cancels, focus returns):
//   - PasswordDialog asks for a password and has it checked before closing:
//     a wrong one says so and asks again (to open a document, or its owner
//     password before its protection is changed);
//   - ProtectDialog asks for a new password, twice, and an optional owner
//     password.
// A password lives in the field only while the dialog is open: the field is
// emptied when it closes, and it is never logged or stored.

import type { Translations } from "./i18n";
import { Sheet } from "./sheet";

/** What checking a password found: "failed" closes the dialog (the caller reports why). */
export type PasswordCheckResult = "ok" | "wrong" | "failed";

export interface AskPassword {
  title: string;
  lede: string;
  label: string;
  submit: string;
  wrong: string;
  empty: string;
  check: (password: string) => Promise<PasswordCheckResult>;
}

const el = <T extends HTMLElement>(root: HTMLElement, sel: string) => root.querySelector<T>(sel)!;

/** Shows `message` in the dialog's alert (empty: hides it) and marks `field` invalid. */
function setError(error: HTMLElement, message: string, fields: HTMLInputElement[] = []): void {
  error.textContent = message;
  error.hidden = !message;
  for (const f of fields) f.setAttribute("aria-invalid", message ? "true" : "false");
}

export class PasswordDialog {
  private readonly sheet: Sheet;
  private readonly form: HTMLFormElement;
  private readonly input: HTMLInputElement;
  private readonly show: HTMLInputElement;
  private readonly error: HTMLElement;
  private readonly okBtn: HTMLButtonElement;
  private current: { opts: AskPassword; resolve: (pw: string | null) => void } | null = null;
  private readonly pending: { opts: AskPassword; resolve: (pw: string | null) => void }[] = [];
  /** What the dialog answers when it closes (Esc, Cancel: null). */
  private answer: string | null = null;
  private checking = false;

  constructor(private readonly root: HTMLElement) {
    this.sheet = new Sheet(root);
    this.form = el(root, "#password-form");
    this.input = el(root, "#password-input");
    this.show = el(root, "#password-show");
    this.error = el(root, "#password-error");
    this.okBtn = el(root, "#password-ok-btn");
    this.form.addEventListener("submit", (e) => { e.preventDefault(); void this.submit(); });
    this.input.addEventListener("input", () => setError(this.error, "", [this.input]));
    this.show.addEventListener("change", () => { this.input.type = this.show.checked ? "text" : "password"; });
    el<HTMLButtonElement>(root, "#password-cancel-btn").addEventListener("click", () => this.sheet.close());
    el<HTMLButtonElement>(root, "#password-close-btn").addEventListener("click", () => this.sheet.close());
    // Esc, Cancel, or another sheet opened over it: no password.
    this.sheet.onClose(() => this.finish());
  }

  /** Asks for a password `opts.check` accepts; null when cancelled. One question at a time. */
  ask(opts: AskPassword): Promise<string | null> {
    return new Promise((resolve) => {
      this.pending.push({ opts, resolve });
      if (!this.current) this.next();
    });
  }

  isOpen(): boolean { return this.sheet.isOpen(); }

  private next(): void {
    const item = this.pending.shift();
    if (!item) return;
    this.current = item;
    const { opts } = item;
    el(this.root, "#password-title").textContent = opts.title;
    el(this.root, "#password-lede").textContent = opts.lede;
    el(this.root, "#password-label").textContent = opts.label;
    el(this.root, "#password-ok-label").textContent = opts.submit;
    this.input.value = "";
    this.show.checked = false;
    this.input.type = "password";
    setError(this.error, "", [this.input]);
    this.answer = null;
    this.sheet.open(this.input);
  }

  private async submit(): Promise<void> {
    const cur = this.current;
    if (!cur || this.checking) return;
    const pw = this.input.value;
    if (!pw) {
      setError(this.error, cur.opts.empty, [this.input]);
      this.input.focus();
      return;
    }
    this.checking = true;
    this.okBtn.disabled = true;
    this.root.setAttribute("aria-busy", "true");
    let result: PasswordCheckResult;
    try {
      result = await cur.opts.check(pw);
    } catch {
      result = "failed";
    } finally {
      this.checking = false;
      this.okBtn.disabled = false;
      this.root.removeAttribute("aria-busy");
    }
    if (this.current !== cur) return; // cancelled meanwhile
    if (result === "wrong") {
      setError(this.error, cur.opts.wrong, [this.input]);
      this.input.focus();
      this.input.select();
      return;
    }
    this.answer = result === "ok" ? pw : null;
    this.sheet.close();
  }

  /** The dialog closed: answers the question, then asks the next one (once the close is done). */
  private finish(): void {
    const cur = this.current;
    const answer = this.answer;
    this.current = null;
    this.answer = null;
    this.input.value = "";
    this.input.type = "password";
    this.show.checked = false;
    cur?.resolve(answer);
    if (this.pending.length) setTimeout(() => { if (!this.current) this.next(); }, 0);
  }
}

export interface NewPasswords { user: string; owner: string }

export class ProtectDialog {
  private readonly sheet: Sheet;
  private readonly form: HTMLFormElement;
  private readonly pw: HTMLInputElement;
  private readonly confirm: HTMLInputElement;
  private readonly owner: HTMLInputElement;
  private readonly show: HTMLInputElement;
  private readonly error: HTMLElement;
  private resolve: ((v: NewPasswords | null) => void) | null = null;

  constructor(root: HTMLElement, private readonly t: () => Translations) {
    this.sheet = new Sheet(root);
    this.form = el(root, "#protect-form");
    this.pw = el(root, "#protect-password");
    this.confirm = el(root, "#protect-confirm");
    this.owner = el(root, "#protect-owner");
    this.show = el(root, "#protect-show");
    this.error = el(root, "#protect-error");
    this.form.addEventListener("submit", (e) => { e.preventDefault(); this.submit(); });
    for (const f of [this.pw, this.confirm]) f.addEventListener("input", () => setError(this.error, "", [this.pw, this.confirm]));
    this.show.addEventListener("change", () => {
      for (const f of this.fields()) f.type = this.show.checked ? "text" : "password";
    });
    el<HTMLButtonElement>(root, "#protect-cancel-btn").addEventListener("click", () => this.sheet.close());
    el<HTMLButtonElement>(root, "#protect-close-btn").addEventListener("click", () => this.sheet.close());
    this.sheet.onClose(() => this.finish(null));
  }

  /** The new passwords; null when cancelled. */
  ask(): Promise<NewPasswords | null> {
    this.finish(null);
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.clear();
      this.sheet.open(this.pw);
    });
  }

  private fields(): HTMLInputElement[] { return [this.pw, this.confirm, this.owner]; }

  private submit(): void {
    const t = this.t();
    if (!this.pw.value) {
      setError(this.error, t.protectEmpty ?? "Enter a password.", [this.pw]);
      this.pw.focus();
      return;
    }
    if (this.pw.value !== this.confirm.value) {
      setError(this.error, t.protectMismatch ?? "The two passwords are not the same.", [this.confirm]);
      this.confirm.focus();
      this.confirm.select();
      return;
    }
    const v = { user: this.pw.value, owner: this.owner.value };
    this.finish(v);
    this.sheet.close();
  }

  private finish(v: NewPasswords | null): void {
    const r = this.resolve;
    this.resolve = null;
    this.clear();
    r?.(v);
  }

  private clear(): void {
    for (const f of this.fields()) { f.value = ""; f.type = "password"; f.setAttribute("aria-invalid", "false"); }
    this.owner.removeAttribute("aria-invalid");
    this.show.checked = false;
    setError(this.error, "");
  }
}
