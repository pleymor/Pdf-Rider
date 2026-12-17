import { describe, it, expect } from "vitest";
import {
  exportFileName, exportPages, exportScale, withDpi, isImagePath, defaultPdfNameForImages, MAX_EXPORT_SIDE, MAX_EXPORT_PIXELS,
} from "../image-export";

/** A minimal PNG: signature, IHDR (1×1 gray), IDAT, IEND (CRCs not checked here). */
function png(extra: Uint8Array[] = []): Uint8Array {
  const chunk = (type: string, body: number[]) => {
    const len = [0, 0, 0, body.length];
    return Uint8Array.from([...len, ...[...type].map(c => c.charCodeAt(0)), ...body, 0, 0, 0, 0]);
  };
  const parts = [
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]),
    ...extra,
    chunk("IDAT", [0x78, 0x9c, 0x63, 0x60, 0, 0, 0, 2, 0, 1]),
    chunk("IEND", []),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}

/** The chunks of a PNG: type and body. */
function chunks(bytes: Uint8Array): { type: string; body: Uint8Array; crc: number }[] {
  const out = [];
  let i = 8;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  while (i + 12 <= bytes.length) {
    const len = dv.getUint32(i);
    const type = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
    out.push({ type, body: bytes.subarray(i + 8, i + 8 + len), crc: dv.getUint32(i + 8 + len) });
    i += 12 + len;
  }
  return out;
}

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** A JPEG as Chromium's canvas writes it: SOI, JFIF APP0 with no unit (aspect 1:1), then the rest. */
const JPEG = Uint8Array.from([
  0xff, 0xd8,
  0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  0xff, 0xdb, 0x00, 0x03, 0x00,
  0xff, 0xd9,
]);

describe("exported image names", () => {
  it("are named after the document, with the page number padded to sort in order", () => {
    expect(exportFileName("report", 3, 12, "png")).toBe("report-03.png");
    expect(exportFileName("report", 3, 120, "jpeg")).toBe("report-003.jpg");
    expect(exportFileName("Contrat signé", 1, 1, "png")).toBe("Contrat signé-1.png");
    expect(exportFileName("scan", 10, 10, "jpeg")).toBe("scan-10.jpg");
  });
});

describe("pages to export", () => {
  it("are all pages, the current one, or a range in the order written", () => {
    expect(exportPages("all", 2, "", 4)).toEqual([1, 2, 3, 4]);
    expect(exportPages("current", 2, "", 4)).toEqual([2]);
    expect(exportPages("range", 2, "3-4, 1", 4)).toEqual([3, 4, 1]);
    expect(exportPages("range", 2, " 2 ", 4)).toEqual([2]);
  });

  it("refuse a range that is empty, malformed or past the last page, and repeat no page", () => {
    expect(exportPages("range", 1, "", 4)).toBeNull();
    expect(exportPages("range", 1, "2-", 4)).toBeNull();
    expect(exportPages("range", 1, "5", 4)).toBeNull();
    expect(exportPages("range", 1, "1-3, 2-4", 4)).toEqual([1, 2, 3, 4]);
  });
});

describe("export resolution", () => {
  it("draws pages at the chosen dots per inch", () => {
    expect(exportScale(595, 842, 150)).toBeCloseTo(150 / 72);
    expect(exportScale(612, 792, 300)).toBeCloseTo(300 / 72);
  });

  it("stays within what a canvas can draw for a huge page", () => {
    const s = exportScale(2384, 3370, 600); // A0 at 600 dpi
    expect(Math.max(2384, 3370) * s).toBeLessThanOrEqual(MAX_EXPORT_SIDE);
    expect(2384 * s * 3370 * s).toBeLessThanOrEqual(MAX_EXPORT_PIXELS);
  });
});

describe("resolution recorded in the exported file", () => {
  it("adds a pHYs chunk after IHDR in a PNG, with a valid CRC", () => {
    const out = withDpi(png(), "png", 300);
    const cs = chunks(out);
    expect(cs.map(c => c.type)).toEqual(["IHDR", "pHYs", "IDAT", "IEND"]);
    const phys = cs[1];
    const dv = new DataView(phys.body.buffer, phys.body.byteOffset, 9);
    expect(dv.getUint32(0)).toBe(11811); // 300 dpi in pixels per metre
    expect(dv.getUint32(4)).toBe(11811);
    expect(phys.body[8]).toBe(1);
    const typed = out.subarray(8 + 25 + 4, 8 + 25 + 4 + 4 + 9);
    expect(phys.crc).toBe(crc32(typed));
    // The image data is untouched.
    expect([...cs[2].body]).toEqual([0x78, 0x9c, 0x63, 0x60, 0, 0, 0, 2, 0, 1]);
  });

  it("replaces a pHYs chunk already there", () => {
    const old = new Uint8Array([0, 0, 0, 9, 0x70, 0x48, 0x59, 0x73, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0]);
    const cs = chunks(withDpi(png([old]), "png", 150));
    expect(cs.filter(c => c.type === "pHYs")).toHaveLength(1);
    expect(new DataView(cs[1].body.buffer, cs[1].body.byteOffset).getUint32(0)).toBe(5906);
  });

  it("sets the JFIF density of a JPEG in dots per inch", () => {
    const out = withDpi(JPEG, "jpeg", 150);
    expect(out.length).toBe(JPEG.length);
    expect(out[13]).toBe(1); // units: dots per inch
    expect((out[14] << 8) | out[15]).toBe(150);
    expect((out[16] << 8) | out[17]).toBe(150);
    expect(out.subarray(18)).toEqual(JPEG.subarray(18));
  });

  it("adds a JFIF segment to a JPEG without one", () => {
    const bare = Uint8Array.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x03, 0x00, 0xff, 0xd9]);
    const out = withDpi(bare, "jpeg", 300);
    expect([...out.subarray(0, 4)]).toEqual([0xff, 0xd8, 0xff, 0xe0]);
    expect(String.fromCharCode(...out.subarray(6, 10))).toBe("JFIF");
    expect((out[14] << 8) | out[15]).toBe(300);
    expect(out.subarray(20)).toEqual(bare.subarray(2));
  });
});

describe("images for a new PDF", () => {
  it("are recognised by their extension, whatever its case", () => {
    for (const p of ["C:\\a.jpg", "b.JPEG", "c.png", "d.tif", "e.TIFF", "f.bmp", "g.gif", "h.webp"]) expect(isImagePath(p), p).toBe(true);
    for (const p of ["a.pdf", "b.txt", "jpg", "C:\\photos.jpg\\x.doc"]) expect(isImagePath(p), p).toBe(false);
  });

  it("suggest a PDF named after the first image, in its folder", () => {
    expect(defaultPdfNameForImages(["C:\\Scans\\page1.jpg", "C:\\Scans\\page2.jpg"])).toBe("C:\\Scans\\page1.pdf");
    expect(defaultPdfNameForImages(["/home/u/photo.tiff"])).toBe("/home/u/photo.pdf");
    expect(defaultPdfNameForImages([])).toBe("images.pdf");
  });
});

describe("exportStem", () => {
  it("drops the document's extension, whatever it is", async () => {
    const { exportStem } = await import("../image-export");
    expect(exportStem("report.pdf")).toBe("report");
    expect(exportStem("photo.PNG")).toBe("photo");
    expect(exportStem("issue 3.cbz")).toBe("issue 3");
    expect(exportStem("v1.2 notes.pdf")).toBe("v1.2 notes");
    expect(exportStem(".hidden")).toBe(".hidden");
    expect(exportStem("noext")).toBe("noext");
  });
});
