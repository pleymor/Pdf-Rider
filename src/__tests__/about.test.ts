import { describe, it, expect } from "vitest";
import { parseDay, resolveBuildInfo } from "../build-info";
import { BUILD_INFO, formatDay, readAppVersion, releaseDateText, LICENSE_URL, REPOSITORY_URL, ABOUT_AUTHOR } from "../about";
import { getTranslations } from "../i18n";

const NOW = new Date("2026-12-15T23:30:00Z");
const noGit = () => null;

describe("build date (stamped at build time)", () => {
  it("dates a release build by the day it was built (UTC)", () => {
    expect(resolveBuildInfo({ PDF_RIDER_RELEASE: "true" }, NOW, () => "2026-11-02"))
      .toEqual({ channel: "release", date: "2026-12-15" });
    expect(resolveBuildInfo({ PDF_RIDER_RELEASE: "1" }, NOW, noGit).channel).toBe("release");
  });

  it("takes an explicit release date over the build day", () => {
    expect(resolveBuildInfo({ PDF_RIDER_RELEASE: "true", PDF_RIDER_RELEASE_DATE: "2026-12-01" }, NOW, noGit))
      .toEqual({ channel: "release", date: "2026-12-01" });
  });

  it("dates any other build by its last commit, or not at all without git", () => {
    expect(resolveBuildInfo({}, NOW, () => "2026-12-14\n")).toEqual({ channel: "dev", date: "2026-12-14" });
    expect(resolveBuildInfo({ PDF_RIDER_RELEASE: "false" }, NOW, noGit)).toEqual({ channel: "dev", date: null });
    expect(resolveBuildInfo({}, NOW, () => { throw new Error("no git"); })).toEqual({ channel: "dev", date: null });
  });

  it("ignores dates that are not real days", () => {
    expect(parseDay("2026-02-30")).toBeNull();
    expect(parseDay("15/12/2026")).toBeNull();
    expect(parseDay("")).toBeNull();
    expect(resolveBuildInfo({ PDF_RIDER_RELEASE_DATE: "soon" }, NOW, () => "garbage")).toEqual({ channel: "dev", date: null });
  });

  it("is stamped into the app by vite.config.ts", () => {
    expect(["release", "dev"]).toContain(BUILD_INFO.channel);
    if (BUILD_INFO.date !== null) expect(parseDay(BUILD_INFO.date)).toBe(BUILD_INFO.date);
  });
});

describe("version (read from the app at run time)", () => {
  it("returns the app's version", async () => {
    expect(await readAppVersion(async () => "0.2.31")).toBe("0.2.31");
  });

  it("returns null where the app cannot be asked (browser preview)", async () => {
    expect(await readAppVersion(async () => { throw new Error("no Tauri"); })).toBeNull();
    expect(await readAppVersion(async () => "  ")).toBeNull();
  });
});

describe("release date as shown", () => {
  it("is written in the interface language's long format", () => {
    expect(formatDay("2026-12-01", "en")).toBe("December 1, 2026");
    expect(formatDay("2026-12-01", "fr")).toBe("1 décembre 2026");
    expect(formatDay("2026-12-01", "de")).toBe("1. Dezember 2026");
    expect(formatDay("2026-12-01", "ja")).toBe("2026年12月1日");
  });

  it("does not move to another day whatever the time zone", () => {
    expect(formatDay("2026-01-01", "en")).toBe("January 1, 2026");
  });

  it("shows the release's date, or says a build is not a release", () => {
    const en = getTranslations("en"), fr = getTranslations("fr");
    expect(releaseDateText({ channel: "release", date: "2026-12-01" }, "fr", fr)).toBe("1 décembre 2026");
    expect(releaseDateText({ channel: "dev", date: "2026-12-14" }, "en", en)).toBe("Development build (commit of December 14, 2026)");
    expect(releaseDateText({ channel: "dev", date: "2026-12-14" }, "fr", fr)).toBe("Version de développement (commit du 14 décembre 2026)");
    expect(releaseDateText({ channel: "dev", date: null }, "fr", fr)).toBe("Version de développement");
  });
});

describe("author and links", () => {
  it("credits Pleymor and points at the repository and its MIT licence", () => {
    expect(ABOUT_AUTHOR).toBe("Pleymor");
    expect(REPOSITORY_URL).toBe("https://github.com/pleymor/Pdf-Rider");
    expect(LICENSE_URL).toBe("https://github.com/pleymor/Pdf-Rider/blob/main/LICENSE");
  });
});
