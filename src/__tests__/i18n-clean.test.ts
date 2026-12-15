import { describe, it, expect } from "vitest";
import { CLEAN_EN, CLEAN_TRANSLATIONS, type CleanStrings } from "../i18n-clean";
import { TABS_EN } from "../i18n-tabs";
import { OCR_EN } from "../i18n-ocr";
import { RIDER_EN } from "../i18n-rider";
import { LANGUAGES } from "../settings";
import { getTranslations, plural } from "../i18n";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const KEYS = Object.keys(CLEAN_EN) as (keyof CleanStrings)[];
const placeholders = (s: string) => [...s.matchAll(/\{\w+\}/g)].map(m => m[0]).sort();

describe("Clean-up strings in the 20 languages", () => {
  const others = LANGUAGES.map(l => l.code).filter(c => c !== "en");

  it("translates every string in every language, with the English placeholders", () => {
    expect(others).toHaveLength(19);
    for (const lang of others) {
      const t = CLEAN_TRANSLATIONS[lang];
      expect(t, lang).toBeTruthy();
      expect(KEYS.filter(k => !t[k]), lang).toEqual([]);
      for (const k of KEYS) expect(placeholders(t[k]!), `${lang}.${k}`).toEqual(placeholders(CLEAN_EN[k]));
    }
  });

  it("share no key with the other strings", () => {
    const src = readFileSync(resolve(__dirname, "../i18n.ts"), "utf8");
    expect(KEYS.filter((k) => new RegExp(`^\\s+${k}\\??:`, "m").test(src))).toEqual([]);
    expect(KEYS.filter((k) => k in RIDER_EN || k in TABS_EN || k in OCR_EN)).toEqual([]);
  });

  it("reach every language as written", () => {
    for (const k of KEYS) expect(getTranslations("en")[k]).toBe(CLEAN_EN[k]);
    for (const [lang, strings] of Object.entries(CLEAN_TRANSLATIONS)) {
      for (const [k, v] of Object.entries(strings)) expect(getTranslations(lang)[k as keyof CleanStrings]).toBe(v);
    }
  });

  it("counts cleaned pages in the language's plural form", () => {
    const fr = getTranslations("fr");
    expect(plural(fr, "cleanDoneOne", "cleanDoneOther", 1, { name: "a.pdf" })).toBe("1 page nettoyée, enregistrée sous a.pdf.");
    expect(plural(fr, "cleanDoneOne", "cleanDoneOther", 4, { name: "a.pdf" })).toBe("4 pages nettoyées, enregistrées sous a.pdf.");
  });
});
