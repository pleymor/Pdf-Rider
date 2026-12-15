// What the build knows about itself, stamped into the app at build time by
// vite.config.ts (the __PDF_RIDER_BUILD__ constant), for Settings › About.
// No DOM and no Tauri here: vite.config.ts imports this file.

/** A release build (CI release workflows) or any other build. */
export interface BuildInfo {
  channel: "release" | "dev";
  /** Day as YYYY-MM-DD: the release build's date, or the last commit's date for other builds. */
  date: string | null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day written YYYY-MM-DD, or null. */
export function parseDay(s: string | null | undefined): string | null {
  const day = s?.trim() ?? "";
  if (!DAY.test(day)) return null;
  const d = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day ? day : null;
}

/**
 * The build's channel and date, from the build's environment:
 * - PDF_RIDER_RELEASE_DATE=YYYY-MM-DD: a release of that day;
 * - PDF_RIDER_RELEASE=true (set by the release workflows on their build step):
 *   a release of the day of the build (UTC);
 * - otherwise a development build, dated by its last commit (null without git).
 */
export function resolveBuildInfo(
  env: Record<string, string | undefined>,
  now: Date,
  commitDate: () => string | null,
): BuildInfo {
  const explicit = parseDay(env["PDF_RIDER_RELEASE_DATE"]);
  if (explicit) return { channel: "release", date: explicit };
  const flag = (env["PDF_RIDER_RELEASE"] ?? "").trim().toLowerCase();
  if (flag === "true" || flag === "1") return { channel: "release", date: now.toISOString().slice(0, 10) };
  let commit: string | null = null;
  try { commit = parseDay(commitDate()); } catch { commit = null; }
  return { channel: "dev", date: commit };
}
