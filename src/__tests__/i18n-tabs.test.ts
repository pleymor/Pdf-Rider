import { describe, it, expect } from "vitest";
import { TABS_EN, TABS_TRANSLATIONS, type TabStrings } from "../i18n-tabs";
import { LANGUAGES } from "../settings";
import { getTranslations } from "../i18n";
import { RIDER_EN } from "../i18n-rider";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const KEYS = Object.keys(TABS_EN) as (keyof TabStrings)[];
const placeholders = (s: string) => [...s.matchAll(/\{\w+\}/g)].map(m => m[0]).sort();

describe("tab strings in the 20 languages", () => {
  const others = LANGUAGES.map(l => l.code).filter(c => c !== "en");

  it("translates every string in every language, with the English placeholders", () => {
    expect(others).toHaveLength(19);
    for (const lang of others) {
      const t = TABS_TRANSLATIONS[lang];
      expect(t, lang).toBeTruthy();
      expect(KEYS.filter(k => !t[k]), lang).toEqual([]);
      for (const k of KEYS) expect(placeholders(t[k]!), `${lang}.${k}`).toEqual(placeholders(TABS_EN[k]));
    }
  });

  it("reaches the app's translations", () => {
    expect(getTranslations("en").tabOpenRight).toBe("Open on the right");
    expect(getTranslations("fr").tabOpenRight).toBe("Ouvrir à droite");
  });
});

describe("tab strings and the other strings", () => {
  // A tab key also defined in i18n.ts would overwrite (or be overwritten by)
  // another button's label, in some languages only.
  it("share no key", () => {
    const src = readFileSync(resolve(__dirname, "../i18n.ts"), "utf8");
    const clashes = KEYS.filter((k) => new RegExp(`^\\s+${k}\\??:`, "m").test(src));
    expect(clashes).toEqual([]);
    expect(KEYS.filter((k) => k in RIDER_EN)).toEqual([]);
  });

  it("reach every language as written", () => {
    for (const k of KEYS) expect(getTranslations("en")[k]).toBe(TABS_EN[k]);
    for (const [lang, strings] of Object.entries(TABS_TRANSLATIONS)) {
      for (const [k, v] of Object.entries(strings)) expect(getTranslations(lang)[k as keyof TabStrings]).toBe(v);
    }
  });
});
