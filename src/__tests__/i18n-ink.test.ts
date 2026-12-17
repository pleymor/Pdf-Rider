import { describe, it, expect } from "vitest";
import { INK_EN, INK_TRANSLATIONS, type InkStrings } from "../i18n-ink";
import { MARKUP_EN } from "../i18n-markup";
import { PASSWORD_EN } from "../i18n-password";
import { TABS_EN } from "../i18n-tabs";
import { OCR_EN } from "../i18n-ocr";
import { CLEAN_EN } from "../i18n-clean";
import { ABOUT_EN } from "../i18n-about";
import { RATING_EN } from "../i18n-rating";
import { RIDER_EN } from "../i18n-rider";
import { LANGUAGES } from "../settings";
import { getTranslations } from "../i18n";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const KEYS = Object.keys(INK_EN) as (keyof InkStrings)[];

describe("Draw tool strings in the 20 languages", () => {
  const others = LANGUAGES.map(l => l.code).filter(c => c !== "en");

  it("translates every string in every language", () => {
    expect(others).toHaveLength(19);
    for (const lang of others) {
      const t = INK_TRANSLATIONS[lang];
      expect(t, lang).toBeTruthy();
      expect(KEYS.filter(k => !t[k]), lang).toEqual([]);
      // The tool and its eraser: two different names.
      expect(t.annDraw, lang).not.toBe(t.annEraser);
    }
  });

  it("share no key with the other strings", () => {
    const src = readFileSync(resolve(__dirname, "../i18n.ts"), "utf8");
    expect(KEYS.filter((k) => new RegExp(`^\\s+${k}\\??:`, "m").test(src))).toEqual([]);
    expect(KEYS.filter((k) => k in RIDER_EN || k in TABS_EN || k in OCR_EN || k in CLEAN_EN || k in ABOUT_EN
      || k in RATING_EN || k in PASSWORD_EN || k in MARKUP_EN)).toEqual([]);
  });

  it("reach every language as written", () => {
    for (const k of KEYS) expect(getTranslations("en")[k]).toBe(INK_EN[k]);
    for (const [lang, strings] of Object.entries(INK_TRANSLATIONS)) {
      for (const [k, v] of Object.entries(strings)) expect(getTranslations(lang)[k as keyof InkStrings]).toBe(v);
    }
  });
});
