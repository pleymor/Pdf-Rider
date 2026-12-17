import { describe, it, expect } from "vitest";
import { TEXT_EDIT_EN, TEXT_EDIT_TRANSLATIONS, type TextEditStrings } from "../i18n-text-edit";
import { TABS_EN } from "../i18n-tabs";
import { OCR_EN } from "../i18n-ocr";
import { CLEAN_EN } from "../i18n-clean";
import { ABOUT_EN } from "../i18n-about";
import { RATING_EN } from "../i18n-rating";
import { PASSWORD_EN } from "../i18n-password";
import { RIDER_EN } from "../i18n-rider";
import { LANGUAGES } from "../settings";
import { getTranslations } from "../i18n";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const KEYS = Object.keys(TEXT_EDIT_EN) as (keyof TextEditStrings)[];
const placeholders = (s: string) => [...s.matchAll(/\{\w+\}/g)].map(m => m[0]).sort();

describe("Edit text strings in the 20 languages", () => {
  const others = LANGUAGES.map(l => l.code).filter(c => c !== "en");

  it("translates every string in every language, with the English placeholders", () => {
    expect(others).toHaveLength(19);
    for (const lang of others) {
      const t = TEXT_EDIT_TRANSLATIONS[lang];
      expect(t, lang).toBeTruthy();
      expect(KEYS.filter(k => !t[k]), lang).toEqual([]);
      for (const k of KEYS) expect(placeholders(t[k]!), `${lang}.${k}`).toEqual(placeholders(TEXT_EDIT_EN[k]));
    }
  });

  it("share no key with the other strings", () => {
    const src = readFileSync(resolve(__dirname, "../i18n.ts"), "utf8");
    expect(KEYS.filter((k) => new RegExp(`^\\s+${k}\\??:`, "m").test(src))).toEqual([]);
    expect(KEYS.filter((k) => k in RIDER_EN || k in TABS_EN || k in OCR_EN || k in CLEAN_EN || k in ABOUT_EN || k in RATING_EN || k in PASSWORD_EN)).toEqual([]);
  });

  it("reach every language as written", () => {
    for (const k of KEYS) expect(getTranslations("en")[k]).toBe(TEXT_EDIT_EN[k]);
    for (const [lang, strings] of Object.entries(TEXT_EDIT_TRANSLATIONS)) {
      for (const [k, v] of Object.entries(strings)) expect(getTranslations(lang)[k as keyof TextEditStrings]).toBe(v);
    }
  });

  it("name the edited copy with a suffix a file name can hold", () => {
    for (const lang of ["en", ...others]) expect(getTranslations(lang).editTextSuffix!, lang).not.toMatch(/[\\/:*?"<>|]/);
  });
});
