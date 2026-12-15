import { describe, it, expect } from "vitest";
import { ABOUT_EN, ABOUT_TRANSLATIONS, type AboutStrings } from "../i18n-about";
import { TABS_EN } from "../i18n-tabs";
import { OCR_EN } from "../i18n-ocr";
import { CLEAN_EN } from "../i18n-clean";
import { RIDER_EN } from "../i18n-rider";
import { LANGUAGES } from "../settings";
import { getTranslations } from "../i18n";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const KEYS = Object.keys(ABOUT_EN) as (keyof AboutStrings)[];
const placeholders = (s: string) => [...s.matchAll(/\{\w+\}/g)].map(m => m[0]).sort();

describe("About strings in the 20 languages", () => {
  const others = LANGUAGES.map(l => l.code).filter(c => c !== "en");

  it("translates every string in every language, with the English placeholders", () => {
    expect(others).toHaveLength(19);
    for (const lang of others) {
      const t = ABOUT_TRANSLATIONS[lang];
      expect(t, lang).toBeTruthy();
      expect(KEYS.filter(k => !t[k]), lang).toEqual([]);
      for (const k of KEYS) expect(placeholders(t[k]!), `${lang}.${k}`).toEqual(placeholders(ABOUT_EN[k]));
    }
  });

  it("share no key with the other strings", () => {
    const src = readFileSync(resolve(__dirname, "../i18n.ts"), "utf8");
    expect(KEYS.filter((k) => new RegExp(`^\\s+${k}\\??:`, "m").test(src))).toEqual([]);
    expect(KEYS.filter((k) => k in RIDER_EN || k in TABS_EN || k in OCR_EN || k in CLEAN_EN)).toEqual([]);
  });

  it("reach every language as written", () => {
    for (const k of KEYS) expect(getTranslations("en")[k]).toBe(ABOUT_EN[k]);
    for (const [lang, strings] of Object.entries(ABOUT_TRANSLATIONS)) {
      for (const [k, v] of Object.entries(strings)) expect(getTranslations(lang)[k as keyof AboutStrings]).toBe(v);
    }
  });

  it("label every About entry of the page", () => {
    const html = readFileSync(resolve(__dirname, "../../index.html"), "utf8");
    for (const k of ["aboutAuthor", "aboutVersion", "aboutReleaseDate", "aboutSourceCode", "aboutLicense"]) {
      expect(html, k).toContain(`data-i18n="${k}"`);
    }
  });
});
