import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("pdfjs-dist", () => ({
  AnnotationMode: { DISABLE: 0, ENABLE: 1, ENABLE_FORMS: 2 },
  OPS: {
    save: 10, restore: 11, transform: 12,
    paintFormXObjectBegin: 74, paintFormXObjectEnd: 75,
    paintImageXObject: 85, paintInlineImageXObject: 86, showText: 44,
  },
}));

import {
  imageCoverage, scanImage, storeDpi, scannedPages, cleanScale, toRgb, imageMatrix, cleanDocument, cleanedCopyPath, samePath,
  CLEAN_MAX_PIXELS, type CleanEngine,
} from "../cleanup";
import { OCR_MAX_SIDE } from "../ocr";

// ── pdf.js stand-in: each page is a list of operators (fn, args) ──

type Op = [number, unknown?];
const S: Op = [10], R: Op = [11];
const cm = (...m: number[]): Op => [12, m];
const IMG: Op = [85, ["img", 1275, 1650]];
const TEXT: Op = [44, []];

interface FakePage { ops: Op[]; width?: number; height?: number }

function fakeDoc(pages: FakePage[]) {
  const rendered: number[] = [];
  const doc = {
    numPages: pages.length,
    rendered,
    async getPage(n: number) {
      const p = pages[n - 1];
      const width = p.width ?? 612, height = p.height ?? 792;
      return {
        view: [0, 0, width, height],
        async getOperatorList() {
          return { fnArray: p.ops.map(o => o[0]), argsArray: p.ops.map(o => o[1] ?? null) };
        },
        getViewport({ scale }: { scale: number }) {
          return {
            width: width * scale,
            height: height * scale,
            convertToPdfPoint: (x: number, y: number) => [x / scale, height - y / scale],
          };
        },
        render() {
          rendered.push(n);
          return { promise: Promise.resolve() };
        },
      };
    },
  };
  return doc as unknown as import("pdfjs-dist").PDFDocumentProxy & { rendered: number[] };
}

const page = async (p: FakePage) => (await fakeDoc([p]).getPage(1));

beforeEach(() => {
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      fillStyle: "",
      fillRect() {},
      getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
    }),
  };
  vi.stubGlobal("document", { createElement: () => canvas });
});
afterEach(() => vi.unstubAllGlobals());

describe("imageCoverage", () => {
  it("measures the largest image through the transforms, saves and restores", async () => {
    // A scan: one image over the whole page
    expect(await imageCoverage(await page({ ops: [S, cm(612, 0, 0, 792, 0, 0), IMG, R] }))).toBeCloseTo(1);
    // A logo in a text document: a small image
    expect(await imageCoverage(await page({ ops: [TEXT, S, cm(100, 0, 0, 50, 40, 700), IMG, R, TEXT] }))).toBeLessThan(0.02);
    // Scaled in two steps; the restore brings the page back to identity
    expect(await imageCoverage(await page({ ops: [S, cm(2, 0, 0, 2, 0, 0), cm(306, 0, 0, 396, 0, 0), IMG, R, IMG] }))).toBeCloseTo(1);
    // Turned a quarter (a rotated scan): the area is the same
    expect(await imageCoverage(await page({ ops: [S, cm(0, 792, -612, 0, 612, 0), IMG, R] }))).toBeCloseTo(1);
  });

  it("follows form XObjects' matrices", async () => {
    const begin: Op = [74, [[612, 0, 0, 792, 0, 0], [0, 0, 1, 1]]];
    expect(await imageCoverage(await page({ ops: [begin, IMG, [75]] }))).toBeCloseTo(1);
  });

  it("finds the scanned pages, text-only pages and small images left out", async () => {
    const doc = fakeDoc([
      { ops: [S, cm(612, 0, 0, 792, 0, 0), IMG, R] },
      { ops: [TEXT] },
      { ops: [S, cm(612, 0, 0, 792, 0, 0), IMG, R, TEXT] }, // already recognized: still a scan
      { ops: [S, cm(200, 0, 0, 200, 0, 0), IMG, R, TEXT] },
    ]);
    expect(await scannedPages(doc)).toEqual([1, 3]);
  });
});

describe("scan resolution", () => {
  it("is read from the image's pixels and the area it covers", async () => {
    const at = (w: number, h: number) => [S, cm(612, 0, 0, 792, 0, 0), [85, ["img", w, h]] as Op, R];
    expect(Math.round((await scanImage(await page({ ops: at(1275, 1650) }))).dpi!)).toBe(150);
    // A sharper 1-bit text mask over a coarser background: the finer counts
    const two = [...at(1275, 1650), ...at(2550, 3300)];
    expect(Math.round((await scanImage(await page({ ops: two }))).dpi!)).toBe(300);
    // A small logo does not count
    const logo = [...at(1275, 1650), S, cm(50, 0, 0, 50, 10, 10), [85, ["logo", 2000, 2000]] as Op, R];
    expect(Math.round((await scanImage(await page({ ops: logo }))).dpi!)).toBe(150);
  });

  it("stores a page at its scan's resolution, between 150 and 300 dpi", () => {
    expect(storeDpi(150)).toBe(150);
    expect(storeDpi(200.4)).toBe(200);
    expect(storeDpi(96)).toBe(150);
    expect(storeDpi(600)).toBe(300);
    expect(storeDpi(null)).toBe(300);
  });
});

describe("cleanScale", () => {
  it("cleans at 300 dpi, within the engine's side and the pixel budget", () => {
    expect(cleanScale(595, 842)).toBeCloseTo(300 / 72);
    for (const [w, h] of [[1684, 2384], [612, 14400]]) {
      const s = cleanScale(w, h);
      expect(Math.max(w, h) * s).toBeLessThan(OCR_MAX_SIDE);
      expect(w * h * s * s).toBeLessThanOrEqual(CLEAN_MAX_PIXELS * 1.0001);
    }
  });
});

describe("toRgb", () => {
  it("drops alpha, transparency being white paper", () => {
    expect([...toRgb(new Uint8ClampedArray([10, 20, 30, 255, 0, 0, 0, 0]))]).toEqual([10, 20, 30, 255, 255, 255]);
  });
});

describe("imageMatrix", () => {
  it("draws the image over the rendered page, bottom-left at the origin", () => {
    const scale = 300 / 72;
    const toPdf = (x: number, y: number): [number, number] => [x / scale, 792 - y / scale];
    const m = imageMatrix(612 * scale, 792 * scale, toPdf);
    expect(m.map(v => Math.round(v * 1000) / 1000)).toEqual([612, 0, 0, 792, 0, 0]);
  });

  it("follows a page turned by /Rotate 90 (the image is drawn turned back)", () => {
    // pdf.js for /Rotate 90 on a 612×792 page: viewport 792×612, x → page y, y → page x
    const s = 2;
    const toPdf = (x: number, y: number): [number, number] => [y / s, x / s];
    const [a, b, c, d, e, f] = imageMatrix(792 * s, 612 * s, toPdf);
    // The image's unit square covers the whole page
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => [a * u + c * v + e, b * u + d * v + f]);
    const xs = corners.map(p => p[0]), ys = corners.map(p => p[1]);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([0, 612, 0, 792]);
  });
});

describe("cleanDocument", () => {
  const scan: FakePage = { ops: [S, cm(612, 0, 0, 792, 0, 0), IMG, R] };

  it("cleans each page and places its words in page space", async () => {
    const doc = fakeDoc([scan, scan]);
    const calls: unknown[] = [];
    const engine: CleanEngine = async (rgb, w, h, dpi, mode, session, n, language, store) => {
      calls.push({ len: rgb.length, w, h, dpi: Math.round(dpi), mode, session, n, language, store: Math.round(store) });
      return {
        angle: n === 2 ? 1.2 : 0,
        ocr: { language: "fr-FR", angle: null, lines: [{ words: [{ text: "Total", x: 0, y: 0, w: 300, h: 100 }] }] },
        ocrError: null,
      };
    };
    const progress: number[] = [];
    const out = await cleanDocument(doc, {
      engine, mode: "color", language: "fr-FR", session: "s", pages: [1, 2], onProgress: p => progress.push(p.done),
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ w: 2550, h: 3300, dpi: 300, mode: "color", session: "s", n: 1, language: "fr-FR", len: 2550 * 3300 * 3 });
    // A 1275 × 1650 px scan over 612 × 792 pt: 150 dpi, stored at that (cleaned at 300)
    expect((calls[0] as { store: number }).store).toBe(150);
    expect(out.placements.map(p => p.page)).toEqual([1, 2]);
    expect(out.placements[0].matrix.map(v => Math.round(v))).toEqual([612, 0, 0, 792, 0, 0]);
    expect(out.placements[0].words[0].text).toBe("Total");
    expect(out.placements[0].words[0].x0).toBeCloseTo(0);
    expect(out.placements[0].words[0].y0).toBeCloseTo(792 - 100 * 72 / 300);
    expect(out).toMatchObject({ straightened: 1, words: 2, ocrError: null, cancelled: false });
    expect(progress).toEqual([0, 1, 2]);
  });

  it("cleans without text when the OCR cannot run, and remembers why", async () => {
    const engine: CleanEngine = async () => ({ angle: 0, ocr: null, ocrError: "OCR_NO_LANGUAGE" });
    const out = await cleanDocument(fakeDoc([scan]), { engine, mode: "gray", language: "", session: "s", pages: [1] });
    expect(out.placements[0].words).toEqual([]);
    expect(out.ocrError).toBe("OCR_NO_LANGUAGE");
  });

  it("stops when cancelled", async () => {
    const ctrl = new AbortController();
    const engine: CleanEngine = async () => { ctrl.abort(); return { angle: 0, ocr: null, ocrError: null }; };
    const doc = fakeDoc([scan, scan, scan]);
    const out = await cleanDocument(doc, { engine, mode: "bw", language: "", session: "s", pages: [1, 2, 3], signal: ctrl.signal });
    expect(out.cancelled).toBe(true);
    expect(doc.rendered).toEqual([1]);
  });
});

describe("file names", () => {
  it("suggests a new file next to the original", () => {
    expect(cleanedCopyPath("C:\\Docs\\facture.PDF", "nettoyé")).toBe("C:\\Docs\\facture (nettoyé).pdf");
    expect(cleanedCopyPath("C:\\Docs\\scan", "cleaned")).toBe("C:\\Docs\\scan (cleaned).pdf");
  });

  it("knows the same file whatever the case or slashes", () => {
    expect(samePath("C:\\Docs\\A.pdf", "c:/docs/a.pdf")).toBe(true);
    expect(samePath("C:\\Docs\\A.pdf", "C:\\Docs\\A (nettoyé).pdf")).toBe(false);
  });
});
