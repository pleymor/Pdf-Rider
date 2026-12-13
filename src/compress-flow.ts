import type { CompressLevel } from "./compress-modal";
import type { CompressResult } from "./tauri-bridge";

/**
 * Compressing overwrites the open file: no Save As dialog. The backend writes
 * a temporary file next to it and swaps it in only once it is complete, so
 * every failure below leaves the original as it was.
 */
export interface CompressFlowDeps {
  /** The open document's file. */
  filePath(): string | null;
  /** Annotations, form values or page changes not yet written to the file. */
  isDirty(): boolean;
  /** Asks whether to save the unsaved changes first; false cancels the compression. */
  confirmSaveFirst(): Promise<boolean>;
  /** Saves the changes into the file; false when the save failed (it reports why). */
  save(): Promise<boolean>;
  /** Whether the file has interactive form fields, which compression removes. */
  hasFormFields(): Promise<boolean>;
  /** Asks whether to go on although the form fields will be removed. */
  confirmFormFieldsLoss(): Promise<boolean>;
  compressInPlace(path: string, level: CompressLevel): Promise<CompressResult>;
  /** Shows the file again, as it now is on disk. */
  reload(path: string): Promise<void>;
}

export type CompressFailure = "read-only" | "locked" | "write-failed" | "unsafe" | "other";

export type CompressOutcome =
  | { kind: "cancelled" }
  /** The unsaved changes could not be saved; the save already said why. */
  | { kind: "save-failed" }
  | { kind: "compressed"; path: string; result: CompressResult }
  | { kind: "not-smaller"; path: string; result: CompressResult }
  | { kind: "failed"; reason: CompressFailure; message: string };

/** "840 KB", "12.4 MB": the sizes shown once a file is compressed. */
export function formatBytes(bytes: number): string {
  if (bytes < 1_048_576) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

export function compressFailure(message: string): CompressFailure {
  if (message.includes("COMPRESS_READ_ONLY")) return "read-only";
  if (message.includes("COMPRESS_LOCKED")) return "locked";
  if (message.includes("COMPRESS_WRITE_FAILED")) return "write-failed";
  if (message.includes("COMPRESS_UNSAFE")) return "unsafe";
  return "other";
}

export async function runCompress(level: CompressLevel, deps: CompressFlowDeps): Promise<CompressOutcome> {
  if (!deps.filePath()) return { kind: "cancelled" };

  // Unsaved work is never dropped: it goes into the file first, or nothing happens.
  if (deps.isDirty()) {
    if (!(await deps.confirmSaveFirst())) return { kind: "cancelled" };
    if (!(await deps.save())) return { kind: "save-failed" };
  }
  if ((await deps.hasFormFields()) &&!(await deps.confirmFormFieldsLoss())) return { kind: "cancelled" };

  // Read after the save, which may have moved the document.
  const path = deps.filePath();
  if (!path) return { kind: "cancelled" };

  let result: CompressResult;
  try {
    result = await deps.compressInPlace(path, level);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { kind: "failed", reason: compressFailure(message), message };
  }
  if (!result.replaced) return { kind: "not-smaller", path, result };
  await deps.reload(path);
  return { kind: "compressed", path, result };
}
