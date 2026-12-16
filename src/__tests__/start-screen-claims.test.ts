import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getTranslations, type Translations } from "../i18n";
import { LANGUAGES } from "../settings";
import type { ToolKind } from "../models";
import type { PageOperation } from "../tauri-bridge";

// The start screen is the app's first pitch: it must only promise what the
// app does. PDF Rider does not reorder pages (Pages rotates and deletes), so
// no language may claim it. (Highlighting text is a tool since #68.)

const root = resolve(__dirname, "../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

/** The i18n keys the start screen shows, read from index.html. */
function startScreenKeys(): (keyof Translations)[] {
  const html = read("index.html");
  const start = html.indexOf('id="welcome-screen"');
  const end = html.indexOf('id="drop-overlay"', start);
  expect(start, "welcome screen in index.html").toBeGreaterThan(0);
  const block = html.slice(start, end);
  const keys = [...block.matchAll(/data-i18n="(\w+)"/g)].map(m => m[1]);
  // The feature descriptions written for the start screen, shown or not.
  const feat = Object.keys(getTranslations("en")).filter(k => k.startsWith("welcomeFeat"));
  return [...new Set([...keys, ...feat])] as (keyof Translations)[];
}

/**
 * Words that promise reordering pages, per language.
 * Matched case-insensitively as substrings of the start screen's strings.
 */
const FALSE_CLAIMS: Record<string, string[]> = {
  en: ["reorder", "rearrang", "reorganiz", "reorganis", "reshape"],
  fr: ["réorganis","remanie", "réordonn"],
  es: ["reorganiz", "reordena"],
  pt: ["reorganiz", "reordena"],
  de: ["anordn", "sortier", "bearbeitet"],
  ru: ["перекраива", "упорядоч", "переставл"],
  tr: ["yeniden düzen", "sırala"],
  id: ["menata ulang", "mengurutkan"],
  sw: ["kupanga upya"],
  vi: ["sắp xếp lại"],
  ko: ["재구성", "재정렬", "순서"],
  zh: ["调整", "重新排列", "排序"],
  ja: ["組み替え", "並べ替え", "並び替え"],
  hi: ["नया रूप", "पुनर्व्यवस्थ", "क्रम"],
  ar: ["ترتيب"],
  bn: ["সাজা"],
  ur: ["ترتیب"],
  mr: ["पुनर्रचना", "क्रम"],
  te: ["పునర్వ్యవస్థ", "క్రమ"],
  ta: ["மறுஒழுங்க", "வரிசை"],
};

describe("start screen claims", () => {
  it("the app really has no page reordering", () => {
    // If one of these fails, the feature exists: update FALSE_CLAIMS. The
    // typed literals also fail `tsc` (npm run build) when the types change.
    const pageOp: Record<keyof PageOperation, true> = { page: true, rotation: true, delete: true };
    void pageOp;
    expect(read("src/tauri-bridge.ts")).toMatch(/interface PageOperation \{\s*page: number;\s*rotation: number;\s*delete: boolean;\s*\}/);
    const tools: ToolKind[] = ["select", "rect", "circle", "text", "signature", "highlight", "underline", "strikeout"];
    void tools;
  });

  it("covers every language of the app", () => {
    expect(Object.keys(FALSE_CLAIMS).sort()).toEqual(LANGUAGES.map(l => l.code).sort());
  });

  it("does not promise page reordering, in any language", () => {
    const keys = startScreenKeys();
    expect(keys).toContain("welcomeLede");
    const found: string[] = [];
    for (const { code } of LANGUAGES) {
      const t = getTranslations(code);
      for (const k of keys) {
        const text = String(t[k] ?? "").toLowerCase();
        for (const w of new Set([...FALSE_CLAIMS.en, ...FALSE_CLAIMS[code]])) {
          if (text.includes(w.toLowerCase())) found.push(`${code}.${String(k)}: "${t[k]}" (${w})`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  it("names, in the English lede, only tools the app has", () => {
    const lede = getTranslations("en").welcomeLede!;
    const verbs = lede.match(/^PDF Rider (.+?) your PDFs/)?.[1].split(/, | and /) ?? [];
    expect(verbs.length).toBeGreaterThan(0);
    const implemented: Record<string, string> = {
      opens: "src/pdf-viewer.ts",
      annotates: "src/canvas-overlay.ts",
      signs: "src/signature-modal.ts",
      splits: "src/split-modal.ts",
      merges: "src/merge-modal.ts",
      compresses: "src/compress-modal.ts",
      prints: "src/print-modal.ts",
    };
    for (const v of verbs) {
      expect(implemented[v], `"${v}" in the lede`).toBeTruthy();
      expect(read(implemented[v]).length, implemented[v]).toBeGreaterThan(0);
    }
  });

  it("the Store trailer does not promise rearranging either", () => {
    const src = read("scripts/store/trailer/edit.mjs");
    const trailer = src.slice(src.indexOf("export const CAPTIONS")).toLowerCase();
    expect(trailer).toContain("tools:");
    for (const w of [...FALSE_CLAIMS.en, ...FALSE_CLAIMS.fr]) expect(trailer, w).not.toContain(w.toLowerCase());
  });
});
