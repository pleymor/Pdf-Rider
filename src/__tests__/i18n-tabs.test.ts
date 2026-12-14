import { describe, it, expect } from "vitest";
import { TABS_EN, TABS_TRANSLATIONS, type TabStrings } from "../i18n-tabs";
import { LANGUAGES } from "../settings";
import { getTranslations } from "../i18n";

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
