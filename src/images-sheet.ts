// File › Create PDF from images…: the images to put in a new PDF, in order
// (the Merge list's look and keyboard controls), the page size and orientation,
// and whether to recognize the text afterwards.

import { convertFileSrc } from "@tauri-apps/api/core";
import { plural, type Translations } from "./i18n";
import { Sheet } from "./sheet";
import { splitPath } from "./titlebar";
import { ICON_C_GRIP, ICON_C_ARROW_UP, ICON_C_ARROW_DOWN, ICON_C_CLOSE } from "./icons";
import { MergeList, fileNameOf, type MergeItem } from "./merge-list";
import { errorText } from "./print-errors";

export type ImagesPageSize = "fit" | "a4" | "letter";
export type ImagesOrientation = "auto" | "portrait" | "landscape";

export interface ImagesRequest {
  paths: string[];
  pageSize: ImagesPageSize;
  orientation: ImagesOrientation;
  ocr: boolean;
}

export interface ImagesSheetDeps {
  /** How many pages an image gives; rejects when it cannot be read. */
  info: (path: string) => Promise<{ pages: number }>;
  /** The file picker; the chosen paths (none if cancelled). */
  pick: () => Promise<string[]>;
}

/** Images the WebView can show as a thumbnail (not TIFF). */
const SHOWABLE = /\.(jpe?g|png|gif|bmp|webp)$/i;

function thumbnailSrc(path: string): string | null {
  if (!SHOWABLE.test(path)) return null;
  try { return convertFileSrc(path); } catch { return null; }
}

export class ImagesSheet {
  private readonly sheet: Sheet;
  private readonly listEl: HTMLOListElement;
  private readonly emptyEl: HTMLElement;
  private readonly totalEl: HTMLElement;
  private readonly summaryEl: HTMLElement;
  private readonly addBtn: HTMLButtonElement;
  private readonly runBtn: HTMLButtonElement;
  private readonly cancelBtn: HTMLButtonElement;
  private readonly fitNote: HTMLElement;
  private readonly ocrBox: HTMLInputElement;
  private readonly list = new MergeList(1);
  private confirm: ((req: ImagesRequest) => Promise<boolean>) | null = null;
  private busy = false;
  private t: Partial<Translations> = {};
  private dragId: number | null = null;

  constructor(private readonly root: HTMLElement, private readonly deps: ImagesSheetDeps) {
    this.sheet = new Sheet(root, { canClose: () => !this.busy });
    const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
    this.listEl = q("#images-list");
    this.emptyEl = q("#images-empty");
    this.totalEl = q("#images-total");
    this.summaryEl = q("#images-summary");
    this.addBtn = q("#images-add-btn");
    this.runBtn = q("#images-run-btn");
    this.cancelBtn = q("#images-cancel-btn");
    this.fitNote = q("#images-fit-note");
    this.ocrBox = q("#images-ocr");
    q<HTMLButtonElement>("#images-close-btn").addEventListener("click", () => this.close());
    this.cancelBtn.addEventListener("click", () => this.close());
    // While writing, Esc must not close the sheet (the sheet handles Esc otherwise).
    root.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && this.busy) e.stopImmediatePropagation();
    }, { capture: true });
    this.addBtn.addEventListener("click", async () => {
      const paths = await this.deps.pick().catch(() => []);
      if (paths.length > 0) this.addFiles(paths);
    });
    this.runBtn.addEventListener("click", () => void this.run());
    root.querySelectorAll<HTMLInputElement>('input[name="images-size"]').forEach(r => r.addEventListener("change", () => this.syncOrientation()));
  }

  applyTranslations(t: Translations): void {
    this.t = t;
    this.render();
  }

  setConfirmHandler(cb: (req: ImagesRequest) => Promise<boolean>): void {
    this.confirm = cb;
  }

  isOpen(): boolean {
    return this.sheet.isOpen();
  }

  /** Opens the sheet with `paths` (a new list), or shows it as it is while it is writing. */
  open(paths: string[] = []): void {
    if (this.busy) { this.sheet.open(); return; }
    this.list.clear();
    this.addFiles(paths);
    this.syncOrientation();
    this.sheet.open(this.addBtn);
  }

  close(): void {
    if (!this.busy) this.sheet.close();
  }

  /** Appends images to the list and checks each one (not while the PDF is being written). */
  addFiles(paths: string[]): void {
    if (this.busy) return;
    const added = this.list.add(paths);
    this.render();
    for (const item of added) void this.check(item);
  }

  private async check(item: MergeItem): Promise<void> {
    try {
      const { pages } = await this.deps.info(item.path);
      this.list.setStatus(item.id, { state: "ok", pages });
    } catch (err) {
      const msg = errorText(err);
      this.list.setStatus(item.id, { state: "error", message: msg.startsWith("IMAGE_UNREADABLE") ? this.tr("imagesUnreadable") : msg });
    }
    this.render();
  }

  private tr(key: keyof Translations): string {
    return String(this.t[key] ?? "");
  }

  private choice<T extends string>(name: string): T {
    return this.root.querySelector<HTMLInputElement>(`input[name="${name}"]:checked`)!.value as T;
  }

  /** An orientation only means something on a paper size. */
  private syncOrientation(): void {
    const fit = this.choice<ImagesPageSize>("images-size") === "fit";
    this.root.querySelectorAll<HTMLInputElement>('input[name="images-orient"]').forEach(r => { r.disabled = fit; });
    this.fitNote.hidden = !fit;
  }

  private async run(): Promise<void> {
    if (this.busy || this.list.readiness() !== "ready" || !this.confirm) return;
    const req: ImagesRequest = {
      paths: this.list.paths(),
      pageSize: this.choice<ImagesPageSize>("images-size"),
      orientation: this.choice<ImagesOrientation>("images-orient"),
      ocr: this.ocrBox.checked,
    };
    this.busy = true;
    this.render();
    let done = false;
    try {
      done = await this.confirm(req);
    } finally {
      this.busy = false;
      if (done) this.sheet.close();
      else this.render();
    }
  }

  private render(): void {
    if (this.dragId !== null) { this.renderSummary(); return; }
    const items = this.list.items;
    this.listEl.replaceChildren(...items.map((item, i) => this.renderRow(item, i, items.length)));
    this.emptyEl.classList.toggle("hidden", items.length > 0);
    this.listEl.classList.toggle("hidden", items.length === 0);
    this.renderSummary();
  }

  private renderSummary(): void {
    const readiness = this.list.readiness();
    const text = this.busy ? this.tr("imagesBusy")
      : readiness === "too-few" ? this.tr("imagesNeedOne")
      : readiness === "checking" ? this.tr("imagesCheckingAll")
      : readiness === "has-errors" ? this.tr("imagesHasErrors")
      : "";
    this.summaryEl.textContent = text;
    this.summaryEl.classList.toggle("error", !this.busy && readiness === "has-errors");
    this.totalEl.textContent = readiness === "ready" ? plural(this.t, "mergePagesOne", "mergePagesOther", this.list.totalPages()) : "";
    this.runBtn.disabled = this.busy || readiness !== "ready";
    this.addBtn.disabled = this.busy;
    this.cancelBtn.disabled = this.busy;
  }

  private renderRow(item: MergeItem, index: number, count: number): HTMLLIElement {
    const li = document.createElement("li");
    li.className = "merge-row";
    li.dataset["id"] = String(item.id);
    if (item.status.state === "error") li.classList.add("has-error");

    const handle = document.createElement("span");
    handle.className = "merge-handle";
    handle.innerHTML = ICON_C_GRIP;
    handle.title = this.tr("imagesDragHandle");
    handle.setAttribute("aria-hidden", "true");
    this.bindDrag(handle, li, item.id);

    const num = document.createElement("span");
    num.className = "merge-index order";
    num.textContent = `${index + 1}`;

    const thumb = document.createElement("span");
    thumb.className = "merge-thumb";
    thumb.setAttribute("aria-hidden", "true");
    const src = thumbnailSrc(item.path);
    if (src) {
      const img = document.createElement("img");
      img.src = src;
      img.alt = "";
      img.loading = "lazy";
      img.addEventListener("error", () => img.remove());
      thumb.append(img);
    }

    const file = document.createElement("div");
    file.className = "merge-file";
    const name = document.createElement("span");
    name.className = "merge-name";
    name.textContent = fileNameOf(item.path);
    name.title = item.path;
    const meta = document.createElement("span");
    meta.className = "merge-meta";
    if (item.status.state === "ok") {
      const where = splitPath(item.path)[1];
      const pages = item.status.pages > 1 ? plural(this.t, "mergePagesOne", "mergePagesOther", item.status.pages) : "";
      meta.textContent = [pages, where].filter(Boolean).join(" \u00b7 ");
    } else if (item.status.state === "checking") {
      meta.textContent = this.tr("imagesChecking");
    } else {
      meta.textContent = item.status.message;
      meta.classList.add("error");
    }
    file.append(name, meta);

    const up = this.rowButton(ICON_C_ARROW_UP, this.tr("imagesMoveUp"), "up", index === 0, () => {
      this.list.move(item.id, -1);
      this.renderKeepingFocus(item.id, "up");
    });
    const down = this.rowButton(ICON_C_ARROW_DOWN, this.tr("imagesMoveDown"), "down", index === count - 1, () => {
      this.list.move(item.id, 1);
      this.renderKeepingFocus(item.id, "down");
    });
    const remove = this.rowButton(ICON_C_CLOSE, this.tr("imagesRemove"), "remove", false, () => {
      this.list.remove(item.id);
      this.render();
      this.addBtn.focus();
    });
    for (const b of [up, down, remove]) b.disabled ||= this.busy;

    const actions = document.createElement("span");
    actions.className = "merge-actions";
    actions.append(up, down, remove);
    li.append(handle, num, thumb, file, actions);
    return li;
  }

  private rowButton(icon: string, title: string, role: string, disabled: boolean, action: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ib merge-row-btn";
    b.innerHTML = icon; // constant SVG markup
    b.title = title;
    b.setAttribute("aria-label", title);
    b.dataset["role"] = role;
    b.disabled = disabled;
    b.addEventListener("click", action);
    return b;
  }

  private renderKeepingFocus(id: number, role: string): void {
    this.render();
    const row = this.listEl.querySelector<HTMLElement>(`li[data-id="${id}"]`);
    const btn = row?.querySelector<HTMLButtonElement>(`button[data-role="${role}"]`);
    if (btn && !btn.disabled) btn.focus();
    else row?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }

  /** Pointer-driven reordering, as in Merge (HTML5 drag and drop is swallowed by Tauri's file drop). */
  private bindDrag(handle: HTMLElement, li: HTMLLIElement, id: number): void {
    handle.addEventListener("pointerdown", (e) => {
      if (this.busy || e.button !== 0) return;
      e.preventDefault();
      this.dragId = id;
      handle.setPointerCapture(e.pointerId);
      li.classList.add("dragging");
    });
    handle.addEventListener("pointermove", (e) => {
      if (this.dragId !== id || (e.buttons & 1) === 0) return;
      const others = Array.from(this.listEl.children).filter(r => r !== li) as HTMLElement[];
      const index = others.filter(r => {
        const box = r.getBoundingClientRect();
        return box.top + box.height / 2 < e.clientY;
      }).length;
      const current = Array.from(this.listEl.children).indexOf(li);
      if (index === current) return;
      this.listEl.insertBefore(li, others[index] ?? null);
      this.list.moveTo(id, index);
      this.listEl.querySelectorAll<HTMLElement>(".merge-index").forEach((el, i) => { el.textContent = `${i + 1}`; });
    });
    const end = () => {
      if (this.dragId !== id) return;
      this.dragId = null;
      this.render();
    };
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  }
}
