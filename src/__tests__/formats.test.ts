import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { kindOf, pdfNameFor, formatErrorKey, needsPdf, IMAGE_EXTS, COMIC_EXTS } from "../formats";

describe("formats opened beside PDFs", () => {
  it("tells PDFs, images and comics apart by extension, whatever the case", () => {
    expect(kindOf(String.raw`C:\Docs\Report.PDF`)).toBe("pdf");
    for (const n of ["a.jpg", "a.JPEG", "a.png", "a.gif", "a.bmp", "a.webp", "a.tif", "a.tiff", "a.jfif"]) {
      expect(kindOf(n), n).toBe("image");
    }
    expect(kindOf("/x/Vol 1.cbz")).toBe("comic");
    for (const n of ["a.cbr", "a.epub", "a.txt", "noext", "dir.png/file", "a.png.exe"]) expect(kindOf(n), n).toBeNull();
  });

  it("offers the same extensions as the backend", () => {
    const rust = readFileSync(resolve(__dirname, "../../src-tauri/src/formats/mod.rs"), "utf8");
    const list = (name: string) => JSON.parse(rust.match(new RegExp(`${name}: &\\[&str\\] = &(\\[[^\\]]*\\])`))![1]);
    expect([...IMAGE_EXTS]).toEqual(list("IMAGE_EXTS"));
    expect([...COMIC_EXTS]).toEqual(list("COMIC_EXTS"));
  });

  it("suggests the same name as a PDF when saving", () => {
    expect(pdfNameFor(String.raw`C:\Photos\IMG_0042.JPG`)).toBe(String.raw`C:\Photos\IMG_0042.pdf`);
    expect(pdfNameFor("/c/Vol.1.cbz")).toBe("/c/Vol.1.pdf");
    expect(pdfNameFor(String.raw`C:\a.b\noext`)).toBe(String.raw`C:\a.b\noext.pdf`);
  });

  it("reads the reason a file could not be opened", () => {
    expect(formatErrorKey("FORMAT_DAMAGED: bad PNG")).toBe("formatDamaged");
    expect(formatErrorKey("Error: FORMAT_EMPTY")).toBe("formatEmpty");
    expect(formatErrorKey("FORMAT_ENCRYPTED")).toBe("formatEncrypted");
    expect(formatErrorKey("FORMAT_RAR")).toBe("formatRar");
    expect(formatErrorKey("FORMAT_UNSUPPORTED: archive")).toBe("formatUnsupported");
    expect(formatErrorKey("The system cannot find the file specified. (os error 2)")).toBeNull();
  });

  it("asks for a PDF before any tool that writes the document, not for reading ones", () => {
    for (const a of ["flatten", "add-password", "remove-password", "compress", "ocr", "clean-scan", "pages", "split",
      "tool-change", "signature", "annotate", "sign", "scan", "redact"]) expect(needsPdf(a), a).toBe(true);
    for (const a of ["open", "save", "save-as", "print", "slideshow", "present", "rotate", "zoom-in", "fit-width",
      "page-next", "toggle-split", "merge", "export-text", "settings", "read", "close-tab"]) expect(needsPdf(a), a).toBe(false);
  });
});
