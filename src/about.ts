// Settings › About: author, version and release date of the app.
// - The version is read from the app at run time (Tauri's app version, which
//   is tauri.conf.json's "version", set by the release workflows), never
//   written in the page.
// - The release date is stamped at build time (see build-info.ts and
//   vite.config.ts) and written in the interface language.
import { getVersion } from "@tauri-apps/api/app";
import { fill, type Translations } from "./i18n";
import type { BuildInfo } from "./build-info";

export const ABOUT_AUTHOR = "Pleymor";
export const REPOSITORY_URL = "https://github.com/pleymor/Pdf-Rider";
export const LICENSE_URL = `${REPOSITORY_URL}/blob/main/LICENSE`;

/** This build's channel and date, as vite.config.ts stamped them. */
export const BUILD_INFO: BuildInfo = typeof __PDF_RIDER_BUILD__ !== "undefined"
  ? __PDF_RIDER_BUILD__
  : { channel: "dev", date: null };

/** The app's version, or null where it cannot be read (browser preview). */
export async function readAppVersion(read: () => Promise<string> = getVersion): Promise<string | null> {
  try {
    const v = (await read())?.trim();
    return v ? v : null;
  } catch {
    return null;
  }
}

/** A YYYY-MM-DD day written in the language's long date format. */
export function formatDay(day: string, lang: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  try {
    return new Intl.DateTimeFormat(lang, { dateStyle: "long", timeZone: "UTC" }).format(date);
  } catch {
    return day;
  }
}

/** What Settings › About shows as the release date. */
export function releaseDateText(info: BuildInfo, lang: string, t: Translations): string {
  if (info.channel === "release" && info.date) return formatDay(info.date, lang);
  if (info.date) return fill(t.aboutDevBuildOn ?? "Development build (commit of {date})", { date: formatDay(info.date, lang) });
  return t.aboutDevBuild ?? "Development build";
}

/**
 * Fills the About section in place: the release date in `lang` (called again
 * when the language changes), and the version once it has been read.
 */
export class AboutSection {
  private version: string | null = null;

  constructor(
    private info: BuildInfo = BUILD_INFO,
    private openLink: (url: string) => Promise<void> | void = () => {},
  ) {
    const author = document.getElementById("settings-author");
    if (author) author.textContent = ABOUT_AUTHOR;
    for (const [id, url] of [["settings-about-source", REPOSITORY_URL], ["settings-about-license", LICENSE_URL]] as const) {
      const a = document.getElementById(id) as HTMLAnchorElement | null;
      if (!a) continue;
      a.href = url;
      a.title = url;
      a.addEventListener("click", (e) => {
        e.preventDefault();
        void Promise.resolve(this.openLink(url)).catch(() => { /* browser preview */ });
      });
    }
  }

  /** Reads the version from the app and shows it. */
  async loadVersion(read?: () => Promise<string>): Promise<string | null> {
    this.version = await readAppVersion(read);
    const el = document.getElementById("settings-version");
    if (el) el.textContent = this.version ?? "—";
    return this.version;
  }

  render(lang: string, t: Translations): void {
    const el = document.getElementById("settings-release-date");
    if (!el) return;
    el.textContent = releaseDateText(this.info, lang, t);
    if (this.info.date) el.setAttribute("datetime", this.info.date);
    else el.removeAttribute("datetime");
    el.lang = lang;
  }
}
