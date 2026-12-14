import { describe, it, expect } from "vitest";
import { compressedCopyPath } from "../compress-modal";

describe("compressedCopyPath", () => {
  it("suggests 'name - compressed.pdf' next to the original", () => {
    expect(compressedCopyPath("C:\\Docs\\report.pdf", "compressed")).toBe("C:\\Docs\\report - compressed.pdf");
  });

  it("uses the language's suffix", () => {
    expect(compressedCopyPath("C:\\Docs\\rapport.pdf", "compressé")).toBe("C:\\Docs\\rapport - compressé.pdf");
  });

  it("handles an upper-case extension and dots in the name", () => {
    expect(compressedCopyPath("C:\\Docs\\v1.2 scan.PDF", "compressed")).toBe("C:\\Docs\\v1.2 scan - compressed.pdf");
  });

  it("adds .pdf to a file without the extension", () => {
    expect(compressedCopyPath("/home/a/notes", "compressed")).toBe("/home/a/notes - compressed.pdf");
  });
});
