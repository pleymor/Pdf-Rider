import { describe, it, expect } from "vitest";
import { exifOrientation, installJpegDecoderGuard } from "../jpeg-decoder-guard";

/** A JPEG header: SOI, optional APP0 (JFIF), optional APP1 (Exif with an orientation), then SOS. */
function jpeg({ orientation, bigEndian = false, jfif = true }: { orientation?: number; bigEndian?: boolean; jfif?: boolean }): Uint8Array {
  const b: number[] = [0xff, 0xd8];
  if (jfif) b.push(0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0);
  if (orientation !== undefined) {
    const u16 = (v: number) => (bigEndian ? [v >> 8, v & 0xff] : [v & 0xff, v >> 8]);
    const u32 = (v: number) => (bigEndian ? [0, 0, v >> 8, v & 0xff] : [v & 0xff, v >> 8, 0, 0]);
    const tiff = [
      ...(bigEndian ? [0x4d, 0x4d] : [0x49, 0x49]), ...u16(42), ...u32(8), // header, IFD0 at 8
      ...u16(2), // two entries
      ...u16(0x010f), ...u16(2), ...u32(4), 0x41, 0x43, 0x4d, 0x00, // Make "ACM"
      ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, // Orientation
      ...u32(0),
    ];
    const seg = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    const len = seg.length + 2;
    b.push(0xff, 0xe1, len >> 8, len & 0xff, ...seg);
  }
  b.push(0xff, 0xda, 0x00, 0x02, 0xff, 0xd9);
  return new Uint8Array(b);
}

describe("exifOrientation", () => {
  it("is 1 without Exif", () => {
    expect(exifOrientation(jpeg({}))).toBe(1);
    expect(exifOrientation(jpeg({ jfif: false }))).toBe(1);
  });
  it("reads the orientation, little- and big-endian", () => {
    expect(exifOrientation(jpeg({ orientation: 6 }))).toBe(6);
    expect(exifOrientation(jpeg({ orientation: 8, bigEndian: true }))).toBe(8);
    expect(exifOrientation(jpeg({ orientation: 1, jfif: false }))).toBe(1);
  });
  it("is 1 for what is not a JPEG, and does not read past truncated data", () => {
    expect(exifOrientation(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(1);
    const cut = jpeg({ orientation: 6 }).slice(0, 30);
    expect(exifOrientation(cut)).toBe(1);
  });
});

describe("installJpegDecoderGuard", () => {
  class FakeDecoder {
    static isTypeSupported = (t: string) => Promise.resolve(t === "image/jpeg");
    init: Record<string, unknown>;
    constructor(init: Record<string, unknown>) { this.init = init; }
  }
  const scope = { ImageDecoder: FakeDecoder as unknown as new (init: { type: string; data: unknown }) => object };
  installJpegDecoderGuard(scope);
  const D = scope.ImageDecoder as unknown as typeof FakeDecoder;

  it("decodes JPEGs without an orientation, ignoring their colour profile", () => {
    const d = new D({ type: "image/jpeg", data: jpeg({}) });
    expect(d.init.colorSpaceConversion).toBe("none");
    expect(new D({ type: "image/jpeg", data: jpeg({ orientation: 1 }) })).toBeInstanceOf(FakeDecoder);
  });
  it("refuses a JPEG with an orientation (pdf.js decodes it itself)", () => {
    expect(() => new D({ type: "image/jpeg", data: jpeg({ orientation: 6 }) })).toThrow();
    expect(() => new D({ type: "image/jpeg", data: jpeg({ orientation: 3, bigEndian: true }).buffer })).toThrow();
  });
  it("keeps the static isTypeSupported", async () => {
    expect(await D.isTypeSupported("image/jpeg")).toBe(true);
  });
  it("does nothing where there is no ImageDecoder", () => {
    const none: { ImageDecoder?: undefined } = {};
    installJpegDecoderGuard(none);
    expect(none.ImageDecoder).toBeUndefined();
  });
});
