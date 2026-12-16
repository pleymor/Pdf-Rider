import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getTranslations, type Translations } from "../i18n";
import { LANGUAGES } from "../settings";
import type { ToolKind } from "../models";
import type { PageOperation } from "../tauri-bridge";

// The start screen is the app's first pitch: it must only promise what the
// app does. PDF Rider does not reorder pages (Pages rotates and deletes) and
// has no highlighter (annotations are text, rectangles, circles and
// signatures), so no language may claim either.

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
 * Words that promise reordering pages or highlighting text, per language.
 * Matched case-insensitively as substrings of the start screen's strings.
 */
const FALSE_CLAIMS: Record<string, string[]> = {
  en: ["reorder", "rearrang", "reorganiz", "reorganis", "reshape", "highlight"],
  fr: ["réorganis","remanie", "réordonn", "surlign"],
  es: ["reorganiz", "reordena", "resalt", "subray"],
  pt: ["reorganiz", "reordena", "realç", "marca-texto"],
  de: ["anordn", "sortier", "hervorheb", "bearbeitet"],
  ru: ["перекраива", "упорядоч", "переставл", "выделя"],
  tr: ["yeniden düzen", "sırala", "vurgula"],
  id: ["menata ulang", "mengurutkan", "menyorot", "sorot"],
  sw: ["kupanga upya", "angazia"],
  vi: ["sắp xếp lại", "tô sáng", "đánh dấu nổi bật"],
  ko: ["재구성", "재정렬", "순서", "형광", "하이라이트"],
  zh: ["调整", "重新排列", "排序", "高亮", "突出显示"],
  ja: ["組み替え", "並べ替え", "並び替え", "ハイライト", "マーカー"],
  hi: ["नया रूप", "पुनर्व्यवस्थ", "क्रम", "हाइलाइट"],
  ar: ["ترتيب", "تمييز", "تظليل"],
  bn: ["সাজা", "হাইলাইট"],
  ur: ["ترتیب", "ہائی لائٹ", "نمایاں"],
  mr: ["पुनर्रचना", "क्रम", "हायलाइट"],
  te: ["పునర్వ్యవస్థ", "క్రమ", "హైలైట్"],
  ta: ["மறுஒழுங்க", "வரிசை", "ஹைலைட்"],
};

describe("start screen claims", () => {
  it("the app really has no page reordering and no highlighter", () => {
    // If one of these fails, the feature exists: update FALSE_CLAIMS. The
    // typed literals also fail `tsc` (npm run build) when the types change.
    const pageOp: Record<keyof PageOperation, true> = { page: true, rotation: true, delete: true };
    void pageOp;
    expect(read("src/tauri-bridge.ts")).toMatch(/interface PageOperation \{\s*page: number;\s*rotation: number;\s*delete: boolean;\s*\}/);
    const tools: ToolKind[] = ["select", "rect", "circle", "text", "signature"];
    expect(read("src/models.ts")).toContain(`export type ToolKind = ${tools.map(t => `"${t}"`).join(" | ")};`);
  });

  it("covers every language of the app", () => {
    expect(Object.keys(FALSE_CLAIMS).sort()).toEqual(LANGUAGES.map(l => l.code).sort());
  });

  it("promises neither page reordering nor highlighting, in any language", () => {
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
