// Runs in the pdf.js worker, before pdf.js (see pdf-jpeg-worker.ts).
//
// The browser's JPEG decoder (ImageDecoder) is several times faster than
// pdf.js's own, but it does two things a PDF must not: it turns the image by
// its EXIF orientation and converts it by its embedded ICC profile. In a PDF,
// the page's transform places the image and its /ColorSpace gives its colours.
// So colour profiles are switched off, and a JPEG with an orientation is
// refused: pdf.js then decodes that image itself, as it does for the JPEGs it
// keeps for itself (CMYK, masks, /Decode arrays).

/** EXIF orientation of a JPEG (1 = as stored; 1 when there is none). */
export function exifOrientation(data: Uint8Array): number {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return 1;
  let p = 2;
  while (p + 4 <= data.length) {
    if (data[p] !== 0xff) return 1;
    const marker = data[p + 1];
    if (marker === 0xff) { p++; continue; } // fill byte
    if (marker === 0xd9 || marker === 0xda) return 1; // end of image, start of scan
    const len = (data[p + 2] << 8) | data[p + 3];
    if (len < 2) return 1;
    const seg = p + 4;
    if (marker === 0xe1 && len >= 16 &&
        data[seg] === 0x45 && data[seg + 1] === 0x78 && data[seg + 2] === 0x69 && data[seg + 3] === 0x66 && data[seg + 4] === 0 && data[seg + 5] === 0) {
      const o = readExifOrientation(data, seg + 6, Math.min(data.length, p + 2 + len));
      if (o) return o;
    }
    p += 2 + len;
  }
  return 1;
}

/** Tag 0x0112 of IFD0 of the TIFF structure at `tiff`..`end`, or 0. */
function readExifOrientation(d: Uint8Array, tiff: number, end: number): number {
  if (tiff + 8 > end) return 0;
  const le = d[tiff] === 0x49 && d[tiff + 1] === 0x49;
  if (!le && !(d[tiff] === 0x4d && d[tiff + 1] === 0x4d)) return 0;
  const u16 = (at: number) => (le ? d[at] | (d[at + 1] << 8) : (d[at] << 8) | d[at + 1]);
  const u32 = (at: number) => (le
    ? d[at] + d[at + 1] * 0x100 + d[at + 2] * 0x10000 + d[at + 3] * 0x1000000
    : d[at] * 0x1000000 + d[at + 1] * 0x10000 + d[at + 2] * 0x100 + d[at + 3]);
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return 0;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > end) return 0;
    if (u16(e) === 0x0112) return u16(e + 8);
  }
  return 0;
}

interface DecoderInit { type: string; data: unknown; colorSpaceConversion?: string; [k: string]: unknown }
type DecoderClass = new (init: DecoderInit) => object;

/** Replaces the worker's ImageDecoder by the guarded one. */
export function installJpegDecoderGuard(scope: { ImageDecoder?: DecoderClass }): void {
  const Native = scope.ImageDecoder;
  if (!Native) return;
  scope.ImageDecoder = class extends Native {
    constructor(init: DecoderInit) {
      if (init.type === "image/jpeg") {
        const bytes = init.data instanceof Uint8Array ? init.data
          : init.data instanceof ArrayBuffer ? new Uint8Array(init.data) : null;
        // pdf.js catches this and decodes the image itself.
        if (!bytes || exifOrientation(bytes) > 1) throw new Error("JPEG left to pdf.js (EXIF orientation)");
      }
      super({ ...init, colorSpaceConversion: "none" });
    }
  };
}
