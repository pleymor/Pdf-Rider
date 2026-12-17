import { describe, it, expect } from "vitest";
import { CONVERT_EN, CONVERT_TRANSLATIONS, type ConvertStrings } from "../i18n-convert";
import { TABS_EN } from "../i18n-tabs";
import { OCR_EN } from "../i18n-ocr";
import { CLEAN_EN } from "../i18n-clean";
import { ABOUT_EN } from "../i18n-about";
import { RATING_EN } from "../i18n-rating";
import { RIDER_EN } from "../i18n-rider";
import { PASSWORD_EN } from "../i18n-password";
import { LANGUAGES } from "../settings";
import { getTranslations } from "../i18n";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const KEYS = Object.keys(CONVERT_EN) as (keyof ConvertStrings)[];
const placeholders = (s: string) => [...s.matchAll(/\{\w+\}/g)].map(m => m[0]).sort();

describe("Conversion strings in the 20 languages", () => {
  const others = LANGUAGES.map(l => l.code).filter(c => c !== "en");

  it("translates every string in every language, with the English placeholders", () => {
    expect(others).toHaveLength(19);
    for (const lang of others) {
      const t = CONVERT_TRANSLATIONS[lang];
      expect(t, lang).toBeTruthy();
      expect(KEYS.filter(k => !t[k]), lang).toEqual([]);
      for (const k of KEYS) expect(placeholders(t[k]!), `${lang}.${k}`).toEqual(placeholders(CONVERT_EN[k]));
    }
  });

  it("share no key with the other strings", () => {
    const src = readFileSync(resolve(__dirname, "../i18n.ts"), "utf8");
    expect(KEYS.filter((k) => new RegExp(`^\\s+${k}\\??:`, "m").test(src))).toEqual([]);
    expect(KEYS.filter((k) => k in RIDER_EN || k in TABS_EN || k in OCR_EN || k in CLEAN_EN || k in ABOUT_EN || k in RATING_EN || k in PASSWORD_EN)).toEqual([]);
  });

  it("reach every language as written", () => {
    for (const k of KEYS) expect(getTranslations("en")[k]).toBe(CONVERT_EN[k]);
    for (const [lang, strings] of Object.entries(CONVERT_TRANSLATIONS)) {
      for (const [k, v] of Object.entries(strings)) expect(getTranslations(lang)[k as keyof ConvertStrings]).toBe(v);
    }
  });

  it("say dpi with the number, and keep the format names the menus show", () => {
    for (const lang of ["en", ...others]) {
      const t = getTranslations(lang);
      expect(t.exportDpi, lang).toContain("{n}");
      expect(t.imagesOnlyImages, lang).toMatch(/JPEG.*PNG.*TIFF/);
    }
  });
});
