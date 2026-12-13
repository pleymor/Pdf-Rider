import { describe, it, expect, vi } from "vitest";
import { runCompress, compressFailure, formatBytes, type CompressFlowDeps } from "../compress-flow";

function deps(over: Partial<CompressFlowDeps> = {}): CompressFlowDeps & { calls: string[] } {
  const calls: string[] = [];
  let path: string | null = "C:\\docs\\report.pdf";
  const d: CompressFlowDeps = {
    filePath: () => path,
    isDirty: () => false,
    confirmSaveFirst: async () => { calls.push("confirmSaveFirst"); return true; },
    save: async () => { calls.push("save"); return true; },
    hasFormFields: async () => false,
    confirmFormFieldsLoss: async () => { calls.push("confirmFormFieldsLoss"); return true; },
    compressInPlace: async (p, level) => {
      calls.push(`compress ${p} ${level}`);
      return { originalBytes: 1000, compressedBytes: 400, replaced: true };
    },
    reload: async (p) => { calls.push(`reload ${p}`); },
    ...over,
  };
  if (over.filePath === undefined) d.filePath = () => path;
  return Object.assign(d, { calls, setPath: (p: string | null) => { path = p; } });
}

describe("compress in place", () => {
  it("compresses the open file itself and shows the result, with no dialog", async () => {
    const d = deps();
    const out = await runCompress("ebook", d);
    expect(out).toEqual({
      kind: "compressed", path: "C:\\docs\\report.pdf",
      result: { originalBytes: 1000, compressedBytes: 400, replaced: true },
    });
    expect(d.calls).toEqual(["compress C:\\docs\\report.pdf ebook", "reload C:\\docs\\report.pdf"]);
  });

  it("saves unsaved changes first, once the user agrees", async () => {
    const d = deps({ isDirty: () => true });
    const out = await runCompress("screen", d);
    expect(out.kind).toBe("compressed");
    expect(d.calls).toEqual(["confirmSaveFirst", "save", "compress C:\\docs\\report.pdf screen", "reload C:\\docs\\report.pdf"]);
  });

  it("does nothing when the user declines to save the unsaved changes", async () => {
    const d = deps({ isDirty: () => true, confirmSaveFirst: async () => false });
    expect(await runCompress("ebook", d)).toEqual({ kind: "cancelled" });
    expect(d.calls).toEqual([]);
  });

  it("does not compress when saving the changes failed", async () => {
    const d = deps({ isDirty: () => true, save: async () => false });
    expect(await runCompress("ebook", d)).toEqual({ kind: "save-failed" });
    expect(d.calls.some(c => c.startsWith("compress"))).toBe(false);
  });

  it("asks before removing form fields, and stops if the user declines", async () => {
    const d = deps({ hasFormFields: async () => true, confirmFormFieldsLoss: async () => false });
    expect(await runCompress("ebook", d)).toEqual({ kind: "cancelled" });
    expect(d.calls.some(c => c.startsWith("compress"))).toBe(false);
  });

  it("keeps the original and does not reload when the result is not smaller", async () => {
    const reload = vi.fn();
    const d = deps({
      compressInPlace: async () => ({ originalBytes: 1000, compressedBytes: 1010, replaced: false }),
      reload,
    });
    const out = await runCompress("print", d);
    expect(out.kind).toBe("not-smaller");
    expect(reload).not.toHaveBeenCalled();
  });

  it("reports read-only and locked files as such, without reloading", async () => {
    for (const [msg, reason] of [
      ["COMPRESS_READ_ONLY: C:\\docs\\report.pdf is read-only", "read-only"],
      ["COMPRESS_LOCKED: could not be replaced (Access is denied. (os error 5))", "locked"],
      ["COMPRESS_WRITE_FAILED: disk full", "write-failed"],
      ["COMPRESS_UNSAFE: page 2 would lose its content", "unsafe"],
      ["Invalid file header", "other"],
    ] as const) {
      const reload = vi.fn();
      const d = deps({ compressInPlace: async () => { throw msg; }, reload });
      expect(await runCompress("ebook", d)).toEqual({ kind: "failed", reason, message: msg });
      expect(compressFailure(msg)).toBe(reason);
      expect(reload).not.toHaveBeenCalled();
    }
  });

  it("shows small files in KB and larger ones in MB", () => {
    expect(formatBytes(300)).toBe("1 KB");
    expect(formatBytes(860_000)).toBe("840 KB");
    expect(formatBytes(13_002_342)).toBe("12.4 MB");
  });

  it("does nothing without an open document", async () => {
    const d = deps({ filePath: () => null });
    expect(await runCompress("ebook", d)).toEqual({ kind: "cancelled" });
    expect(d.calls).toEqual([]);
  });
});
