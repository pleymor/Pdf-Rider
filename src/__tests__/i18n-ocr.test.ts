import { describe, it, expect } from "vitest";
import { OCR_EN, OCR_TRANSLATIONS, type OcrStrings } from "../i18n-ocr";
import { TABS_EN } from "../i18n-tabs";
import { RIDER_EN } from "../i18n-rider";
import { LANGUAGES } from "../settings";
import { getTranslations, plural } from "../i18n";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const KEYS = Object.keys(OCR_EN) as (keyof OcrStrings)[];
const placeholders = (s: string) => [...s.matchAll(/\{\w+\}/g)].map(m => m[0]).sort();

describe("OCR strings in the 20 languages", () => {
  const others = LANGUAGES.map(l => l.code).filter(c => c !== "en");

  it("translates every string in every language, with the English placeholders", () => {
    expect(others).toHaveLength(19);
    for (const lang of others) {
      const t = OCR_TRANSLATIONS[lang];
      expect(t, lang).toBeTruthy();
      expect(KEYS.filter(k => !t[k]), lang).toEqual([]);
      for (const k of KEYS) expect(placeholders(t[k]!), `${lang}.${k}`).toEqual(placeholders(OCR_EN[k]));
    }
  });

  it("share no key with the other strings", () => {
    const src = readFileSync(resolve(__dirname, "../i18n.ts"), "utf8");
    expect(KEYS.filter((k) => new RegExp(`^\\s+${k}\\??:`, "m").test(src))).toEqual([]);
    expect(KEYS.filter((k) => k in RIDER_EN || k in TABS_EN)).toEqual([]);
  });

  it("reach every language as written", () => {
    for (const k of KEYS) expect(getTranslations("en")[k]).toBe(OCR_EN[k]);
    for (const [lang, strings] of Object.entries(OCR_TRANSLATIONS)) {
      for (const [k, v] of Object.entries(strings)) expect(getTranslations(lang)[k as keyof OcrStrings]).toBe(v);
    }
  });

  it("counts recognized pages in the language's plural form", () => {
    const fr = getTranslations("fr");
    expect(plural(fr, "ocrDoneOne", "ocrDoneOther", 1)).toBe("Texte reconnu sur 1 page. Enregistrez pour le garder dans le PDF.");
    expect(plural(fr, "ocrDoneOne", "ocrDoneOther", 3)).toBe("Texte reconnu sur 3 pages. Enregistrez pour le garder dans le PDF.");
  });
});
