import {
  checkPdfAssociation,
  registerPdfHandler,
  openWithState,
  setOpenWith,
  unregisterPdfHandler,
  registerPrintVerb,
  openDefaultAppsSettings,
  ocrLanguages,
  openLanguageSettings,
  openUrl,
  type OcrLanguage,
} from "./tauri-bridge";
import { getTranslations, type Translations } from "./i18n";
import { DEFAULT_THEME_MODE, parseThemeMode, type ThemeMode } from "./theme";
import { AboutSection } from "./about";

// ── Types ─────────────────────────────────────────────────────────────────────

export interface AppSettings {
  language: string; // BCP-47 code, e.g. "fr"
  theme: ThemeMode; // "auto" follows Windows
  /** OCR language (BCP-47 tag of a Windows OCR language); "" = Windows' languages. */
  ocrLanguage: string;
}

// ── Persistence ───────────────────────────────────────────────────────────────

/** Also read by public/theme-boot.js before the app starts. */
export const SETTINGS_STORAGE_KEY = "pdf-rider-settings";
const DEFAULTS: AppSettings = { language: "fr", theme: DEFAULT_THEME_MODE, ocrLanguage: "" };

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) {
      const s = { ...DEFAULTS, ...(JSON.parse(raw) as Partial<AppSettings>) };
      return { ...s, theme: parseThemeMode(s.theme) };
    }
  } catch {
    // ignore parse errors
  }
  return { ...DEFAULTS };
}

export function saveSettings(s: AppSettings): void {
  localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(s));
}

// ── Language list (20 most spoken) ────────────────────────────────────────────

export const LANGUAGES: { code: string; native: string; label: string }[] = [
  { code: "en", native: "English",          label: "Anglais"           },
  { code: "zh", native: "中文",              label: "Chinois mandarin"  },
  { code: "hi", native: "हिन्दी",             label: "Hindi"             },
  { code: "es", native: "Español",          label: "Espagnol"          },
  { code: "fr", native: "Français",         label: "Français"          },
  { code: "ar", native: "العربية",           label: "Arabe"             },
  { code: "bn", native: "বাংলা",              label: "Bengali"           },
  { code: "ru", native: "Русский",           label: "Russe"             },
  { code: "pt", native: "Português",        label: "Portugais"         },
  { code: "ur", native: "اردو",              label: "Ourdou"            },
  { code: "id", native: "Bahasa Indonesia", label: "Indonésien"        },
  { code: "de", native: "Deutsch",          label: "Allemand"          },
  { code: "ja", native: "日本語",             label: "Japonais"          },
  { code: "sw", native: "Kiswahili",        label: "Swahili"           },
  { code: "mr", native: "मराठी",              label: "Marathi"           },
  { code: "te", native: "తెలుగు",             label: "Télougou"          },
  { code: "tr", native: "Türkçe",           label: "Turc"              },
  { code: "ta", native: "தமிழ்",              label: "Tamoul"            },
  { code: "vi", native: "Tiếng Việt",       label: "Vietnamien"        },
  { code: "ko", native: "한국어",             label: "Coréen"            },
];

// ── Settings page ─────────────────────────────────────────────────────────────

/**
 * Settings (direction C): a page of the work area. Theme as three picture
 * cards, language under each language's own name, the default-app status,
 * and About. Esc or the close button goes back to where the user was.
 */
export class SettingsModal {
  private backdrop: HTMLElement;
  private opener: HTMLElement | null = null;
  private closeHandlers: (() => void)[] = [];
  private settings: AppSettings;
  private changeHandlers: Array<(s: AppSettings) => void> = [];
  /** The OCR languages installed in Windows, once read. */
  private ocrLangs: OcrLanguage[] | null = null;
  private about: AboutSection;

  constructor() {
    this.settings = loadSettings();
    this.backdrop = document.getElementById("settings-modal")!;
    this.populateLangSelect();
    this.bind();
    this.about = new AboutSection(undefined, openUrl);
    this.renderAbout();
    void this.about.loadVersion();
  }

  getSettings(): AppSettings {
    return { ...this.settings };
  }

  onChange(cb: (s: AppSettings) => void): void {
    this.changeHandlers.push(cb);
  }

  onClose(cb: () => void): void { this.closeHandlers.push(cb); }

  isOpen(): boolean { return !this.backdrop.classList.contains("hidden"); }

  open(): void {
    if (!this.isOpen()) {
      this.opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    this.backdrop.classList.remove("hidden");
    document.getElementById("app")?.classList.add("page-open");
    this.backdrop.querySelector<HTMLInputElement>("input[name='settings-theme']:checked")?.focus();
    void this.refreshDefaultBtn();
    void this.refreshOpenWith();
    void this.refreshOcrLanguages();
  }

  /** The OCR languages installed in Windows (read again when Settings opens: one may have been added). */
  async ocrLanguageList(refresh = false): Promise<OcrLanguage[]> {
    if (this.ocrLangs && !refresh) return this.ocrLangs;
    try { this.ocrLangs = await ocrLanguages(); } catch { this.ocrLangs = []; }
    return this.ocrLangs;
  }

  /** The name of the OCR language used, for the Scan sheet. */
  async ocrLanguageLabel(): Promise<string> {
    const t = getTranslations(this.settings.language);
    const tag = this.settings.ocrLanguage;
    const found = (await this.ocrLanguageList()).find(l => l.tag === tag);
    return found ? `${found.name} (${found.tag})` : (t.settingsOcrAuto ?? "Automatic (Windows languages)");
  }

  private async refreshOcrLanguages(): Promise<void> {
    const sel = document.getElementById("settings-ocr-lang") as HTMLSelectElement | null;
    if (!sel) return;
    const langs = await this.ocrLanguageList(true);
    const t = getTranslations(this.settings.language);
    // Keep the "automatic" option (first), rebuild the others.
    while (sel.options.length > 1) sel.remove(1);
    for (const l of langs) {
      const opt = document.createElement("option");
      opt.value = l.tag;
      opt.textContent = `${l.name} (${l.tag})`;
      opt.lang = l.tag;
      sel.appendChild(opt);
    }
    if (langs.length === 0) {
      const opt = document.createElement("option");
      opt.disabled = true;
      opt.textContent = t.settingsOcrNone ?? "No language installed";
      sel.appendChild(opt);
    }
    sel.value = langs.some(l => l.tag === this.settings.ocrLanguage) ? this.settings.ocrLanguage : "";
  }

  /** `restoreFocus`: false when the caller moves focus somewhere else itself. */
  close(restoreFocus = true): void {
    if (!this.isOpen()) return;
    this.backdrop.classList.add("hidden");
    document.getElementById("app")?.classList.remove("page-open");
    this.closeHandlers.forEach(h => h());
    if (restoreFocus && this.opener?.isConnected) this.opener.focus();
    this.opener = null;
  }

  /** The release date, in the interface language. */
  private renderAbout(): void {
    const lang = this.settings.language;
    this.about.render(lang, getTranslations(lang));
  }

  private set<K extends keyof AppSettings>(key: K, value: AppSettings[K]): void {
    this.settings[key] = value;
    saveSettings(this.settings);
    if (key === "language") this.renderAbout();
    this.changeHandlers.forEach(h => h({ ...this.settings }));
  }

  private populateLangSelect(): void {
    const sel = document.getElementById("settings-lang") as HTMLSelectElement;
    for (const lang of LANGUAGES) {
      const opt = document.createElement("option");
      opt.value = lang.code;
      // Each language under its own name, whatever the interface language.
      opt.textContent = lang.native;
      opt.lang = lang.code;
      sel.appendChild(opt);
    }
  }

  private async refreshDefaultBtn(): Promise<void> {
    const btn = document.getElementById("settings-default-btn") as HTMLButtonElement;
    const status = document.getElementById("settings-default-status");
    if (!btn) return;
    try {
      const isSet = await checkPdfAssociation();
      const t = this.getSettings();
      const lang = t.language;
      // Use translated strings if available, else fall back to English
      const translations = getTranslations(lang);
      status?.classList.toggle("hidden", !isSet);
      if (isSet) {
        btn.textContent = translations.settingsRemoveDefault ?? "Remove as default";
        btn.dataset["state"] = "remove";
      } else {
        btn.textContent = translations.settingsSetDefault ?? "Set as default PDF viewer";
        btn.dataset["state"] = "set";
      }
    } catch {
      // Not running in Tauri (browser preview)
      btn.style.display = "none";
      status?.classList.add("hidden");
    }
  }

  /** Images and comics in "Open with": shown only where the app writes it (not the Store package). */
  private async refreshOpenWith(): Promise<void> {
    const row = document.getElementById("settings-openwith-row");
    const box = document.getElementById("settings-openwith") as HTMLInputElement | null;
    if (!row || !box) return;
    try {
      const state = await openWithState();
      row.hidden = state === null;
      box.checked = state === true;
    } catch {
      row.hidden = true; // browser preview
    }
  }

  private bind(): void {
    document.getElementById("settings-close-btn")!
      .addEventListener("click", () => this.close());

    this.backdrop.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.close(); }
    });

    // Language selector
    const langSelect = document.getElementById("settings-lang") as HTMLSelectElement;
    langSelect.value = this.settings.language;
    langSelect.addEventListener("change", () => {
      this.set("language", langSelect.value);
    });

    // Theme cards
    const themeRadios = this.backdrop.querySelectorAll<HTMLInputElement>("input[name='settings-theme']");
    themeRadios.forEach(r => {
      r.checked = r.value === this.settings.theme;
      r.addEventListener("change", () => { if (r.checked) this.set("theme", parseThemeMode(r.value)); });
    });

    // OCR language
    const ocrSelect = document.getElementById("settings-ocr-lang") as HTMLSelectElement | null;
    ocrSelect?.addEventListener("change", () => this.set("ocrLanguage", ocrSelect.value));
    document.getElementById("settings-ocr-add")?.addEventListener("click", () => {
      void openLanguageSettings().catch(() => { /* browser preview */ });
    });

    // Default app button
    const defaultBtn = document.getElementById("settings-default-btn") as HTMLButtonElement;
    defaultBtn?.addEventListener("click", () => void this.handleDefaultBtn());

    // Images and comics in "Open with" (never their default app)
    const openWith = document.getElementById("settings-openwith") as HTMLInputElement | null;
    openWith?.addEventListener("change", () => {
      openWith.disabled = true;
      void setOpenWith(openWith.checked)
        .catch(() => { /* left as it was: shown below */ })
        .finally(() => { openWith.disabled = false; void this.refreshOpenWith(); });
    });
  }

  private async handleDefaultBtn(): Promise<void> {
    const btn = document.getElementById("settings-default-btn") as HTMLButtonElement;
    btn.disabled = true;
    try {
      if (btn.dataset["state"] === "set") {
        await registerPdfHandler();
        await registerPrintVerb();
        void openDefaultAppsSettings();
      } else {
        await unregisterPdfHandler();
      }
      await this.refreshDefaultBtn();
    } catch {
      // ignore errors silently
    } finally {
      btn.disabled = false;
    }
  }
}
