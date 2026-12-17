// Certificate signatures, the frontend side:
//   - CertSignDialog, a side sheet: the certificate (from Windows' store,
//     smart cards included, or a .pfx/.p12 file and its password), the
//     signature shown on the page or invisible, with the drawn signature or
//     not. The file's password lives in its field while the sheet is open and
//     in the answer it gives; it is never stored or logged.
//   - SignaturesBar, above a signed document: who signed, and whether the
//     document changed since (checked offline by src-tauri/src/certsign_win.rs).
//   - the signature box's appearance (drawAppearance), drawn here so that any
//     name and any language show as written.

import type { Translations } from "./i18n";
import { fill } from "./i18n";
import { Sheet } from "./sheet";
import type { CertificateInfo, CertSignRequest, CertSource, SignatureCheck } from "./tauri-bridge";
import type { Annotation, FormFieldValue } from "./models";
import { splitTextEdits } from "./text-edit";

/**
 * The unsaved changes saved into the signed copy: edits of the page text
 * (#66) apart from the stored annotations, as Save sends them.
 */
export function signEdits(annotations: Annotation[], rotationDelta: number, formFields: FormFieldValue[]): NonNullable<CertSignRequest["edits"]> {
  const split = splitTextEdits(annotations);
  return { annotations: split.annotations, rotationDelta, formFields, textEdits: split.textEdits };
}

// ── Dates ─────────────────────────────────────────────────────────────────────

const pad = (n: number, w = 2) => String(Math.trunc(Math.abs(n))).padStart(w, "0");

/** `at` as a PDF date in a time zone `offsetMinutes` east of UTC (default: the PC's). */
export function pdfDate(at: Date, offsetMinutes = -at.getTimezoneOffset()): string {
  const l = new Date(at.getTime() + offsetMinutes * 60_000);
  const sign = offsetMinutes < 0 ? "-" : "+";
  return `D:${l.getUTCFullYear()}${pad(l.getUTCMonth() + 1)}${pad(l.getUTCDate())}${pad(l.getUTCHours())}${pad(l.getUTCMinutes())}${pad(l.getUTCSeconds())}`
    + `${sign}${pad(offsetMinutes / 60)}'${pad(offsetMinutes % 60)}'`;
}

/** A PDF date read back (null when it is not one). */
export function parsePdfDate(s: string | null | undefined): Date | null {
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?(?:([+\-Z])(\d{2})?'?(\d{2})?'?)?/.exec(s ?? "");
  if (!m) return null;
  const n = (v: string | undefined, d: number) => (v ? Number(v) : d);
  const utc = Date.UTC(n(m[1], 0), n(m[2], 1) - 1, n(m[3], 1), n(m[4], 0), n(m[5], 0), n(m[6], 0));
  const off = m[7] === "+" || m[7] === "-" ? (m[7] === "-" ? -1 : 1) * (n(m[8], 0) * 60 + n(m[9], 0)) : 0;
  return new Date(utc - off * 60_000);
}

/** The date in the signature box: date, time and time zone, in `lang`. */
export function appearanceDate(at: Date, lang: string, offsetMinutes = -at.getTimezoneOffset()): string {
  const l = new Date(at.getTime() + offsetMinutes * 60_000);
  let text: string;
  try {
    text = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(l);
  } catch {
    text = l.toISOString().slice(0, 16).replace("T", " ");
  }
  const sign = offsetMinutes < 0 ? "-" : "+";
  return `${text} UTC${sign}${pad(offsetMinutes / 60)}:${pad(offsetMinutes % 60)}`;
}

/** A signature's date for the details list, in `lang`. */
function displayDate(s: string | null, lang: string): string | null {
  const d = parsePdfDate(s);
  if (!d) return null;
  try {
    return new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }).format(d);
  } catch {
    return d.toISOString();
  }
}

// ── What a check says ─────────────────────────────────────────────────────────

export type SignatureStatus = "valid" | "untrusted" | "changed" | "invalid";

export function signatureStatus(c: SignatureCheck): SignatureStatus {
  if (!c.intact) return "invalid";
  if (!c.coversWholeFile) return "changed";
  return c.trusted ? "valid" : "untrusted";
}

export function signatureText(c: SignatureCheck, t: Partial<Translations>): string {
  const name = c.signer || (t.sigUnknownSigner ?? "an unknown signer");
  const tmpl = {
    valid: t.sigValid ?? "Signed by {name}. The document has not changed since.",
    untrusted: t.sigUntrusted ?? "Signed by {name}. The document has not changed since, but this PC does not trust the signer's certificate.",
    changed: t.sigChanged ?? "Signed by {name}. The document was changed after this signature.",
    invalid: t.sigInvalid ?? "The signature of {name} is not valid: the document was changed or the signature is damaged.",
  }[signatureStatus(c)];
  return fill(tmpl, { name });
}

const TONE: Record<SignatureStatus, "ok" | "warn" | "bad"> = { valid: "ok", untrusted: "warn", changed: "warn", invalid: "bad" };
const RANK = { ok: 0, warn: 1, bad: 2 } as const;

// ── The signatures bar ────────────────────────────────────────────────────────

export class SignaturesBar {
  private readonly text: HTMLElement;
  private readonly details: HTMLButtonElement;
  private readonly list: HTMLUListElement;
  private checks: SignatureCheck[] = [];

  constructor(private readonly el: HTMLElement, private readonly t: () => Partial<Translations>) {
    this.text = el.querySelector("#sig-bar-text")!;
    this.details = el.querySelector<HTMLButtonElement>("#sig-bar-details")!;
    this.list = el.querySelector<HTMLUListElement>("#sig-bar-list")!;
    this.details.addEventListener("click", () => this.expand(this.list.hidden));
  }

  /** The signatures of the document in front (null or none: hidden). */
  show(checks: SignatureCheck[] | null): void {
    const same = JSON.stringify(checks ?? []) === JSON.stringify(this.checks);
    this.checks = checks ?? [];
    if (!same) this.expand(false);
    this.render();
  }

  applyTranslations(): void { this.render(); }

  private expand(open: boolean): void {
    this.list.hidden = !open;
    this.details.setAttribute("aria-expanded", String(open));
  }

  private render(): void {
    const t = this.t();
    const checks = this.checks;
    this.el.hidden = checks.length === 0;
    if (!checks.length) return;
    const tone = checks.map((c) => TONE[signatureStatus(c)]).reduce((a, b) => (RANK[b] > RANK[a] ? b : a), "ok" as "ok" | "warn" | "bad");
    this.el.dataset.tone = tone;
    this.text.textContent = checks.length === 1
      ? signatureText(checks[0], t)
      : fill(t.sigCount ?? "Signatures in this document: {count}", { count: checks.length });
    const lang = t.lang ?? "en";
    this.list.replaceChildren(...checks.map((c) => {
      const li = document.createElement("li");
      li.dataset.status = signatureStatus(c);
      const head = document.createElement("strong");
      head.textContent = signatureText(c, t);
      li.append(head);
      const date = displayDate(c.time, lang);
      if (date) li.append(line(fill(t.sigSignedOn ?? "Signed on {date} (the signer's clock)", { date })));
      if (c.issuer) li.append(line(fill(t.sigIssuer ?? "Certificate issued by {issuer}", { issuer: c.issuer })));
      return li;
    }));
  }
}

function line(text: string): HTMLElement {
  const s = document.createElement("span");
  s.className = "sigbar-line";
  s.textContent = text;
  return s;
}

// ── The sheet ─────────────────────────────────────────────────────────────────

export interface CertChoice {
  source: CertSource;
  /** The certificate's name (the signer). */
  signer: string;
  /** Shown in a box on the page (else invisible). */
  visible: boolean;
  /** The drawn signature in the box too. */
  includeDrawn: boolean;
}

export interface CertSignDeps {
  listCertificates(): Promise<CertificateInfo[]>;
  /** The .pfx/.p12 file chosen (null: cancelled). */
  pickFile(): Promise<string | null>;
  /** The certificate of a file opened with `password`; rejects with WRONG_PASSWORD, NOT_A_PFX, NO_SIGNING_CERTIFICATE. */
  checkFile(path: string, password: string): Promise<CertificateInfo>;
}

const q = <T extends HTMLElement>(root: HTMLElement, sel: string) => root.querySelector<T>(sel)!;

export class CertSignDialog {
  private readonly sheet: Sheet;
  private readonly form: HTMLFormElement;
  private readonly storePane: HTMLElement;
  private readonly filePane: HTMLElement;
  private readonly status: HTMLElement;
  private readonly list: HTMLElement;
  private readonly fileName: HTMLElement;
  private readonly password: HTMLInputElement;
  private readonly show: HTMLInputElement;
  private readonly visible: HTMLInputElement;
  private readonly drawn: HTMLInputElement;
  private readonly drawnRow: HTMLElement;
  private readonly error: HTMLElement;
  private readonly ok: HTMLButtonElement;
  private certs: CertificateInfo[] = [];
  private file: string | null = null;
  private resolve: ((v: CertChoice | null) => void) | null = null;
  private busy = false;
  /** The sheet just opened on the store: the list takes the focus once loaded. */
  private focusList = false;

  constructor(private readonly root: HTMLElement, private readonly t: () => Partial<Translations>, private readonly deps: CertSignDeps) {
    this.sheet = new Sheet(root, { canClose: () => !this.busy });
    this.form = q(root, "#certsign-form");
    this.storePane = q(root, "#certsign-store");
    this.filePane = q(root, "#certsign-file");
    this.status = q(root, "#certsign-store-status");
    this.list = q(root, "#certsign-list");
    this.fileName = q(root, "#certsign-file-name");
    this.password = q(root, "#certsign-password");
    this.show = q(root, "#certsign-show");
    this.visible = q(root, "#certsign-visible");
    this.drawn = q(root, "#certsign-drawn");
    this.drawnRow = q(root, "#certsign-drawn-row");
    this.error = q(root, "#certsign-error");
    this.ok = q(root, "#certsign-ok");
    this.form.addEventListener("submit", (e) => { e.preventDefault(); void this.submit(); });
    for (const r of root.querySelectorAll<HTMLInputElement>("input[name=certsign-source]")) {
      r.addEventListener("change", () => this.setSource(r.value === "file" ? "file" : "store"));
    }
    this.list.addEventListener("change", () => this.setError(""));
    q<HTMLButtonElement>(root, "#certsign-refresh").addEventListener("click", () => void this.load());
    q<HTMLButtonElement>(root, "#certsign-file-btn").addEventListener("click", () => void this.pick());
    this.password.addEventListener("input", () => this.setError(""));
    this.show.addEventListener("change", () => { this.password.type = this.show.checked ? "text" : "password"; });
    this.visible.addEventListener("change", () => this.syncDrawn());
    q<HTMLButtonElement>(root, "#certsign-cancel-btn").addEventListener("click", () => this.sheet.close());
    q<HTMLButtonElement>(root, "#certsign-close-btn").addEventListener("click", () => this.sheet.close());
    this.sheet.onClose(() => this.finish(null));
  }

  isOpen(): boolean { return this.sheet.isOpen(); }

  /** The certificate and how to sign; null when cancelled. */
  ask(opts: { hasDrawn: boolean }): Promise<CertChoice | null> {
    this.finish(null);
    return new Promise((resolve) => {
      this.resolve = resolve;
      this.clearSecret();
      this.setError("");
      this.visible.checked = true;
      this.drawnRow.hidden = !opts.hasDrawn;
      this.drawn.checked = false;
      this.syncDrawn();
      this.setSource(this.source());
      this.sheet.open(this.firstFocus());
      if (this.source() === "store") { this.focusList = true; void this.load(); }
    });
  }

  private source(): "store" | "file" {
    return this.root.querySelector<HTMLInputElement>("input[name=certsign-source]:checked")?.value === "file" ? "file" : "store";
  }

  private setSource(s: "store" | "file"): void {
    this.storePane.hidden = s !== "store";
    this.filePane.hidden = s !== "file";
    this.setError("");
    if (s === "store" && this.isOpen() && !this.certs.length) void this.load();
  }

  private firstFocus(): HTMLElement | null {
    return this.list.querySelector<HTMLInputElement>("input:checked") ?? this.list.querySelector<HTMLInputElement>("input");
  }

  private syncDrawn(): void {
    this.drawn.disabled = !this.visible.checked;
    if (!this.visible.checked) this.drawn.checked = false;
  }

  /** Lists the certificates Windows has that can sign. */
  private async load(): Promise<void> {
    const t = this.t();
    const before = this.list.querySelector<HTMLInputElement>("input:checked")?.value;
    this.status.textContent = t.certStoreLoading ?? "Looking for certificates…";
    let certs: CertificateInfo[] = [];
    try {
      certs = await this.deps.listCertificates();
    } catch {
      certs = [];
    }
    this.certs = certs;
    for (const old of this.list.querySelectorAll("label")) old.remove();
    for (const c of certs) {
      const label = document.createElement("label");
      label.className = "certsign-cert";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "certsign-cert";
      input.value = c.id;
      input.checked = c.id === before || certs.length === 1;
      const name = document.createElement("span");
      name.className = "certsign-cert-name";
      name.textContent = c.name;
      const meta = document.createElement("span");
      meta.className = "certsign-cert-meta";
      meta.textContent = fill(t.certIssuedBy ?? "Issued by {issuer}, valid until {date}", { issuer: c.issuer, date: c.notAfter });
      label.append(input, name, meta);
      this.list.append(label);
    }
    this.status.textContent = certs.length ? "" : (t.certStoreEmpty ?? "No certificate that can sign was found.");
    // Just opened, or the focused entry was replaced: focus the list (Refresh when empty).
    const lost = this.isOpen() && !this.root.contains(document.activeElement);
    if ((this.focusList || lost) && this.isOpen()) (this.firstFocus() ?? q<HTMLButtonElement>(this.root, "#certsign-refresh")).focus();
    this.focusList = false;
  }

  private async pick(): Promise<void> {
    const path = await this.deps.pickFile().catch(() => null);
    if (!path) return;
    this.file = path;
    this.fileName.textContent = path.split(/[\\/]/).pop() ?? path;
    this.setError("");
    this.password.focus();
  }

  private async submit(): Promise<void> {
    if (this.busy || !this.resolve) return;
    const t = this.t();
    const base = { visible: this.visible.checked, includeDrawn: this.visible.checked && this.drawn.checked };
    if (this.source() === "store") {
      const id = this.list.querySelector<HTMLInputElement>("input:checked")?.value;
      const cert = this.certs.find((c) => c.id === id);
      if (!cert) {
        this.setError(t.certPickOne ?? "Choose a certificate.");
        this.firstFocus()?.focus();
        return;
      }
      this.finish({ source: { kind: "store", id: cert.id }, signer: cert.name, ...base });
      this.sheet.close();
      return;
    }
    if (!this.file) {
      this.setError(t.certPickFile ?? "Choose a certificate file.");
      q<HTMLButtonElement>(this.root, "#certsign-file-btn").focus();
      return;
    }
    const path = this.file;
    const password = this.password.value;
    this.busy = true;
    this.ok.disabled = true;
    this.root.setAttribute("aria-busy", "true");
    let cert: CertificateInfo | null = null;
    let failure = "";
    try {
      cert = await this.deps.checkFile(path, password);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      failure = msg.includes("WRONG_PASSWORD") ? (t.certFileWrong ?? msg)
        : msg.includes("NO_SIGNING_CERTIFICATE") ? (t.certFileNoKey ?? msg)
        : msg.includes("NOT_A_PFX") ? (t.certFileInvalid ?? msg)
        : msg;
    } finally {
      this.busy = false;
      this.ok.disabled = false;
      this.root.removeAttribute("aria-busy");
    }
    if (!this.resolve) return; // closed meanwhile
    if (!cert) {
      this.setError(failure, true);
      this.password.focus();
      this.password.select();
      return;
    }
    this.finish({ source: { kind: "pfx", path, password }, signer: cert.name, ...base });
    this.sheet.close();
  }

  private setError(message: string, password = false): void {
    this.error.textContent = message;
    this.error.hidden = !message;
    this.password.setAttribute("aria-invalid", message && password ? "true" : "false");
  }

  private clearSecret(): void {
    this.password.value = "";
    this.password.type = "password";
    this.show.checked = false;
  }

  private finish(v: CertChoice | null): void {
    const r = this.resolve;
    this.resolve = null;
    this.clearSecret();
    r?.(v);
  }
}

// ── The signature box ─────────────────────────────────────────────────────────

/** Size of the signature box on the page, in points (with a drawn signature, it is wider). */
export function appearanceSize(withDrawn: boolean): { width: number; height: number } {
  return withDrawn ? { width: 240, height: 64 } : { width: 180, height: 56 };
}

/**
 * Draws the signature box (base64 PNG, no data: prefix): "Digitally signed
 * by", the name, the date; with `drawn`, the drawn signature on its left.
 * Drawn at 4 px per point, so that it prints sharp.
 */
export function drawAppearance(opts: { label: string; name: string; date: string; drawn?: HTMLImageElement | null; rtl?: boolean }): string {
  const size = appearanceSize(!!opts.drawn);
  const k = 4;
  const canvas = document.createElement("canvas");
  canvas.width = size.width * k;
  canvas.height = size.height * k;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.scale(k, k);
  ctx.fillStyle = "rgba(255,255,255,0.0)";
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.strokeStyle = "#1f4e8c";
  ctx.lineWidth = 0.8;
  ctx.strokeRect(0.4, 0.4, size.width - 0.8, size.height - 0.8);
  let textX = 8;
  if (opts.drawn) {
    const box = { x: 6, y: 6, w: 84, h: size.height - 12 };
    const r = Math.min(box.w / opts.drawn.naturalWidth, box.h / opts.drawn.naturalHeight);
    const w = opts.drawn.naturalWidth * r;
    const h = opts.drawn.naturalHeight * r;
    ctx.drawImage(opts.drawn, box.x + (box.w - w) / 2, box.y + (box.h - h) / 2, w, h);
    textX = 98;
  }
  const maxW = size.width - textX - 6;
  const font = '"Segoe UI", "Segoe UI Historic", "Nirmala UI", "Microsoft YaHei UI", "Yu Gothic UI", "Malgun Gothic", system-ui, sans-serif';
  ctx.fillStyle = "#1f2937";
  ctx.textBaseline = "alphabetic";
  ctx.direction = opts.rtl ? "rtl" : "ltr";
  ctx.textAlign = opts.rtl ? "right" : "left";
  const x = opts.rtl ? size.width - 8 : textX;
  const fit = (text: string, px: number, weight: string) => {
    let s = px;
    ctx.font = `${weight} ${s}px ${font}`;
    while (s > 5 && ctx.measureText(text).width > maxW) {
      s -= 0.5;
      ctx.font = `${weight} ${s}px ${font}`;
    }
  };
  fit(opts.label, 8, "400");
  ctx.fillText(opts.label, x, 17);
  fit(opts.name, 12, "600");
  ctx.fillText(opts.name, x, 33);
  fit(opts.date, 7.5, "400");
  ctx.fillText(opts.date, x, 47);
  return canvas.toDataURL("image/png").replace(/^data:image\/png;base64,/, "");
}
