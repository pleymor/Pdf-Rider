import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getTranslations, type Translations } from "../i18n";
import { LANGUAGES } from "../settings";
import type { ToolKind } from "../models";

// The start screen is the app's first pitch: it must only promise what the
// app does. PDF Rider has no highlighter (annotations are text, rectangles,
// circles and signatures), so no language may claim one. (Reordering pages
// was on this list until Manage pages learned it, #62.)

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
 * Words that promise highlighting text (or reshaping a PDF), per language.
 * Matched case-insensitively as substrings of the start screen's strings.
 */
const FALSE_CLAIMS: Record<string, string[]> = {
  en: ["reshape", "highlight"],
  fr: ["remanie", "surlign"],
  es: ["resalt", "subray"],
  pt: ["realç", "marca-texto"],
  de: ["hervorheb", "bearbeitet"],
  ru: ["перекраива", "выделя"],
  tr: ["vurgula"],
  id: ["menyorot", "sorot"],
  sw: ["angazia"],
  vi: ["tô sáng", "đánh dấu nổi bật"],
  ko: ["재구성", "형광", "하이라이트"],
  zh: ["调整", "高亮", "突出显示"],
  ja: ["ハイライト", "マーカー"],
  hi: ["नया रूप", "हाइलाइट"],
  ar: ["تمييز", "تظليل"],
  bn: ["হাইলাইট"],
  ur: ["ہائی لائٹ", "نمایاں"],
  mr: ["हायलाइट"],
  te: ["హైలైట్"],
  ta: ["ஹைலைட்"],
};

describe("start screen claims", () => {
  it("the app really has no highlighter", () => {
    // If this fails, the feature exists: update FALSE_CLAIMS. The typed
    // literal also fails `tsc` (npm run build) when the type changes.
    const tools: ToolKind[] = ["select", "rect", "circle", "text", "signature"];
    expect(read("src/models.ts")).toContain(`export type ToolKind = ${tools.map(t => `"${t}"`).join(" | ")};`);
  });

  it("covers every language of the app", () => {
    expect(Object.keys(FALSE_CLAIMS).sort()).toEqual(LANGUAGES.map(l => l.code).sort());
  });

  it("does not promise highlighting, in any language", () => {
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

  it("the Store trailer does not promise highlighting either", () => {
    const src = read("scripts/store/trailer/edit.mjs");
    const trailer = src.slice(src.indexOf("export const CAPTIONS")).toLowerCase();
    expect(trailer).toContain("tools:");
    for (const w of [...FALSE_CLAIMS.en, ...FALSE_CLAIMS.fr]) expect(trailer, w).not.toContain(w.toLowerCase());
  });
});
