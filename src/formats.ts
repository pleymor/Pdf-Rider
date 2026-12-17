// Files that are not PDFs, opened in a tab like one (#69): images and comic
// archives (CBZ). The backend (src-tauri/src/formats) converts them into a
// PDF in the temp folder, which the tab shows read-only: reading tools work
// on it, tools that write the document ask for it to be saved as a PDF first.

export type DocKind = "pdf" | "image" | "comic";

/** Image extensions opened as one page (as src-tauri/src/formats/mod.rs). */
export const IMAGE_EXTS: readonly string[] = ["jpg", "jpeg", "jpe", "jfif", "png", "gif", "bmp", "dib", "webp", "tif", "tiff"];
/** Comic archives (ZIP). */
export const COMIC_EXTS: readonly string[] = ["cbz"];

function extOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** What `path` is, by its extension; null for a file PDF Rider does not open. */
export function kindOf(path: string): DocKind | null {
  const ext = extOf(path);
  if (ext === "pdf") return "pdf";
  if (IMAGE_EXTS.includes(ext)) return "image";
  if (COMIC_EXTS.includes(ext)) return "comic";
  return null;
}

/** `path` with the extension of a PDF (the name Save as PDF suggests). */
export function pdfNameFor(path: string): string {
  const ext = extOf(path);
  return (ext ? path.slice(0, -(ext.length + 1)) : path) + ".pdf";
}

export type FormatErrorKey = "formatDamaged" | "formatEmpty" | "formatEncrypted" | "formatRar" | "formatUnsupported";

const ERROR_KEYS: Record<string, FormatErrorKey> = {
  FORMAT_DAMAGED: "formatDamaged",
  FORMAT_EMPTY: "formatEmpty",
  FORMAT_ENCRYPTED: "formatEncrypted",
  FORMAT_RAR: "formatRar",
  FORMAT_UNSUPPORTED: "formatUnsupported",
};

/** The translation key of the reason the backend gave (FORMAT_… codes); null for another error. */
export function formatErrorKey(err: string): FormatErrorKey | null {
  const code = /FORMAT_[A-Z]+/.exec(err)?.[0];
  return code ? ERROR_KEYS[code] ?? null : null;
}

/**
 * Toolbar, menu, shortcut and rail actions that write the document (or
 * change its pages): on an image or a comic, they ask for a PDF first.
 */
const NEEDS_PDF: ReadonlySet<string> = new Set([
  "flatten", "add-password", "remove-password", "compress", "ocr", "clean-scan", "pages", "split",
  "tool-change", "signature", "annotate", "edit", "sign", "scan", "redact",
]);

export function needsPdf(action: string): boolean {
  return NEEDS_PDF.has(action);
}
