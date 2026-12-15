import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("pdfjs-dist", () => ({
  AnnotationMode: { DISABLE: 0, ENABLE: 1, ENABLE_FORMS: 2 },
  OPS: { paintImageXObject: 85, paintInlineImageXObject: 86, paintInlineImageXObjectGroup: 87, paintImageXObjectRepeat: 88, showText: 44 },
}));

import {
  ocrScale, toGray, wordsToPdf, recognizeDocument, documentText, looksScanned, pageNeedsOcr,
  OCR_MAX_SIDE, OCR_MAX_PIXELS, type OcrResult, type OcrEngine,
} from "../ocr";

// ── A small stand-in for pdf.js: pages with or without text, drawn as an image or not ──

interface FakePage { text?: string[]; image?: boolean; width?: number; height?: number }

function fakeDoc(pages: FakePage[]) {
  const rendered: number[] = [];
  const doc = {
    numPages: pages.length,
    rendered,
    async getPage(n: number) {
      const p = pages[n - 1];
      const width = p.width ?? 612, height = p.height ?? 792;
      return {
        async getTextContent() {
          return { items: (p.text ?? []).map((str, i, a) => ({ str, hasEOL: i < a.length - 1 })) };
        },
        async getOperatorList() {
          return { fnArray: p.image ? [85] : [44] };
        },
        getViewport({ scale }: { scale: number }) {
          return {
            width: width * scale,
            height: height * scale,
            // pdf.js: y down in the viewport, up in the page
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

// renderForOcr draws on a canvas: a white one is enough here.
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

describe("ocrScale", () => {
  it("reads a page at 300 dpi", () => {
    expect(ocrScale(595, 842)).toBeCloseTo(300 / 72);
  });

  it("stays under the engine's largest side and the pixel budget", () => {
    // A1 poster, then a long strip
    for (const [w, h] of [[1684, 2384], [612, 14400]]) {
      const s = ocrScale(w, h);
      expect(Math.max(w, h) * s).toBeLessThan(OCR_MAX_SIDE);
      expect(w * h * s * s).toBeLessThanOrEqual(OCR_MAX_PIXELS * 1.0001);
    }
  });
});

describe("toGray", () => {
  it("weighs the channels as luminance and treats transparency as white paper", () => {
    const rgba = new Uint8ClampedArray([
      0, 0, 0, 255,       // black
      255, 255, 255, 255, // white
      255, 0, 0, 255,     // red
      0, 0, 0, 0,         // transparent
    ]);
    expect([...toGray(rgba)]).toEqual([0, 255, 76, 255]);
  });
});

describe("wordsToPdf", () => {
  const scale = 300 / 72;
  const toPdf = (x: number, y: number): [number, number] => [x / scale, 792 - y / scale];

  it("places each word's box on the page, spaces between the words of a line", () => {
    const result: OcrResult = {
      language: "fr-FR",
      angle: null,
      lines: [{ words: [
        { text: "Total", x: 300, y: 600, w: 120, h: 40 },
        { text: "TTC", x: 450, y: 600, w: 90, h: 40 },
      ] }],
    };
    const [a, b] = wordsToPdf(result, toPdf);
    expect(a.text).toBe("Total ");
    expect(b.text).toBe("TTC");
    // bottom-left, bottom-right (stretched to the next word), top-left
    expect(a.x0).toBeCloseTo(72);
    expect(a.y0).toBeCloseTo(792 - 640 / scale);
    expect(a.x1).toBeCloseTo(450 / scale);
    expect(a.y2).toBeCloseTo(792 - 600 / scale);
    expect(b.x1).toBeCloseTo(540 / scale);
  });

  it("follows a turned page: the box turns with it", () => {
    // Page shown turned 90°: x of the image runs down the page.
    const turned = (x: number, y: number): [number, number] => [y, x];
    const [w] = wordsToPdf({ language: "", angle: null, lines: [{ words: [{ text: "A", x: 10, y: 20, w: 30, h: 5 }] }] }, turned);
    expect([w.x0, w.y0, w.x1, w.y1, w.x2, w.y2]).toEqual([25, 10, 25, 40, 20, 10]);
  });

  it("drops empty words and boxes", () => {
    const words = wordsToPdf({ language: "", angle: null, lines: [{ words: [
      { text: " ", x: 0, y: 0, w: 10, h: 10 },
      { text: "x", x: 0, y: 0, w: 0, h: 10 },
      { text: "ok", x: 20, y: 0, w: 10, h: 10 },
    ] }] }, toPdf);
    expect(words.map(w => w.text)).toEqual(["ok"]);
  });
});

describe("scanned pages", () => {
  it("needs OCR only for an image without text", async () => {
    const doc = fakeDoc([{ image: true }, { image: true, text: ["Bonjour"] }, {}]);
    expect(await pageNeedsOcr(await doc.getPage(1))).toBe(true);
    expect(await pageNeedsOcr(await doc.getPage(2))).toBe(false);
    expect(await pageNeedsOcr(await doc.getPage(3))).toBe(false);
  });

  it("calls a document scanned from its first pages", async () => {
    expect(await looksScanned(fakeDoc([{ text: ["a"] }, { image: true }]))).toBe(true);
    expect(await looksScanned(fakeDoc([{ text: ["a"] }, { text: ["b"] }, { text: ["c"] }, { image: true }]))).toBe(false);
  });
});

describe("recognizeDocument", () => {
  const read: OcrEngine = async (gray, width, height) => {
    expect(gray.length).toBe(width * height);
    return { language: "fr-FR", angle: 0, lines: [{ words: [{ text: "Facture", x: 100, y: 100, w: 200, h: 40 }] }] };
  };

  it("reads only the pages without text, and reports its progress", async () => {
    const doc = fakeDoc([{ image: true }, { text: ["Déjà du texte"] }, { image: true }]);
    const progress: string[] = [];
    const out = await recognizeDocument(doc, {
      engine: read,
      language: "fr-FR",
      onProgress: p => progress.push(`${p.done}/${p.total}`),
    });
    expect(out.cancelled).toBe(false);
    expect(out.withText).toBe(1);
    expect(out.scanned).toBe(2);
    expect(out.pages.map(p => p.page)).toEqual([1, 3]);
    expect(out.words).toBe(2);
    expect(doc.rendered).toEqual([1, 3]);
    expect(progress).toEqual(["0/2", "1/2", "2/2"]);
  });

  it("passes the chosen language to the engine", async () => {
    const langs: string[] = [];
    await recognizeDocument(fakeDoc([{ image: true }]), {
      engine: async (_g, _w, _h, lang) => { langs.push(lang); return { language: lang, angle: null, lines: [] }; },
      language: "de-DE",
    });
    expect(langs).toEqual(["de-DE"]);
  });

  it("leaves out pages where nothing was read", async () => {
    const out = await recognizeDocument(fakeDoc([{ image: true }]), {
      engine: async () => ({ language: "", angle: null, lines: [] }),
      language: "",
    });
    expect(out.scanned).toBe(1);
    expect(out.pages).toEqual([]);
  });

  it("stops between pages when cancelled, and keeps nothing", async () => {
    const ctrl = new AbortController();
    const doc = fakeDoc([{ image: true }, { image: true }, { image: true }]);
    const out = await recognizeDocument(doc, {
      engine: async (...a) => { ctrl.abort(); return read(...a); },
      language: "",
      signal: ctrl.signal,
    });
    expect(out.cancelled).toBe(true);
    expect(doc.rendered).toEqual([1]);
  });

  it("passes engine errors on", async () => {
    await expect(recognizeDocument(fakeDoc([{ image: true }]), {
      engine: async () => { throw new Error("OCR_NO_LANGUAGE"); },
      language: "",
    })).rejects.toThrow("OCR_NO_LANGUAGE");
  });
});

describe("documentText", () => {
  it("joins the pages' lines, a form feed between pages", async () => {
    const text = await documentText(fakeDoc([{ text: ["Ligne 1 ", "Ligne 2"] }, { text: ["Page 2"] }]));
    expect(text).toBe("Ligne 1\nLigne 2\n\f\nPage 2\n");
  });

  it("is empty for a document without text", async () => {
    expect(await documentText(fakeDoc([{ image: true }, { text: ["  "] }]))).toBe("");
  });
});
