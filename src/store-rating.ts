// When to ask for a Microsoft Store rating (#41). Only the Store (MSIX) build
// asks: the portable exe and the installer never do. It asks after a task
// that worked (a signed document saved, a merge, a text recognition), not
// before the third one, then waits months before asking again, and stops for
// good once the person rated, said no, or was asked twice. Nothing is offered
// in exchange: every "Rate" leads to the Store's own rating dialog, whatever
// the stars.

/** What the person did with the last prompt. */
export type RatingAnswer = "rated" | "never" | "later";

export interface RatingState {
  /** Tasks that worked, counted while the app is the Store build. */
  successes: number;
  /** How many times the prompt was shown. */
  asks: number;
  /** When it was last shown (ms since the epoch). */
  lastAskedAt: number | null;
  answer: RatingAnswer | null;
}

export const RATING_STORAGE_KEY = "pdf-rider:store-rating";
/** Tasks that must have worked before the first prompt. */
export const RATING_MIN_SUCCESSES = 3;
/** Days between two prompts. */
export const RATING_REASK_DAYS = 120;
/** Prompts in all, ever. */
export const RATING_MAX_ASKS = 2;
/** The prompt appears once the "done" toast of the task has gone (6 s with an action). */
export const RATING_PROMPT_DELAY_MS = 7000;

const DAY_MS = 24 * 60 * 60 * 1000;

export const EMPTY_RATING_STATE: RatingState = { successes: 0, asks: 0, lastAskedAt: null, answer: null };

/** Whether to show the prompt now. */
export function shouldAskForRating(storeBuild: boolean, s: RatingState, now: number): boolean {
  if (!storeBuild) return false;
  if (s.answer === "rated" || s.answer === "never") return false;
  if (s.asks >= RATING_MAX_ASKS) return false;
  if (s.successes < RATING_MIN_SUCCESSES) return false;
  if (s.lastAskedAt !== null && now - s.lastAskedAt < RATING_REASK_DAYS * DAY_MS) return false;
  return true;
}

export function recordSuccess(s: RatingState): RatingState {
  return { ...s, successes: s.successes + 1 };
}

/** The prompt was shown: it counts even when nobody answers it. */
export function recordAsked(s: RatingState, now: number): RatingState {
  return { ...s, asks: s.asks + 1, lastAskedAt: now, answer: "later" };
}

export function recordAnswer(s: RatingState, answer: RatingAnswer): RatingState {
  return { ...s, answer };
}

/** Reads the saved state; anything unreadable starts over from nothing. */
export function parseRatingState(raw: string | null): RatingState {
  if (!raw) return { ...EMPTY_RATING_STATE };
  try {
    const o = JSON.parse(raw) as Partial<RatingState>;
    const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0);
    const answer = o.answer === "rated" || o.answer === "never" || o.answer === "later" ? o.answer : null;
    const last = typeof o.lastAskedAt === "number" && Number.isFinite(o.lastAskedAt) ? o.lastAskedAt : null;
    return { successes: count(o.successes), asks: count(o.asks), lastAskedAt: last, answer };
  } catch {
    return { ...EMPTY_RATING_STATE };
  }
}

export interface RatingStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * The prompt's bookkeeping, over a storage (localStorage in the app).
 * `isStoreBuild` answers whether the app runs from its MSIX package.
 */
export class RatingPrompter {
  private storeBuild: Promise<boolean> | null = null;
  private pending: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly storage: RatingStorage,
    private readonly isStoreBuild: () => Promise<boolean>,
    private readonly show: () => void,
    private readonly now: () => number = Date.now,
    private readonly delayMs = RATING_PROMPT_DELAY_MS,
  ) {}

  private load(): RatingState {
    try { return parseRatingState(this.storage.getItem(RATING_STORAGE_KEY)); } catch { return { ...EMPTY_RATING_STATE }; }
  }

  private save(s: RatingState): void {
    try { this.storage.setItem(RATING_STORAGE_KEY, JSON.stringify(s)); } catch { /* private mode, full disk */ }
  }

  private async store(): Promise<boolean> {
    this.storeBuild ??= this.isStoreBuild().catch(() => false);
    return this.storeBuild;
  }

  /** A task worked: count it, and ask a little later if the time has come. */
  async taskSucceeded(): Promise<void> {
    if (!(await this.store())) return; // the portable and installer builds keep nothing
    const s = recordSuccess(this.load());
    this.save(s);
    if (this.pending !== undefined || !shouldAskForRating(true, s, this.now())) return;
    this.pending = setTimeout(() => {
      this.pending = undefined;
      const latest = this.load();
      if (!shouldAskForRating(true, latest, this.now())) return; // another window asked first
      this.save(recordAsked(latest, this.now()));
      this.show();
    }, this.delayMs);
  }

  answer(a: RatingAnswer): void {
    this.save(recordAnswer(this.load(), a));
  }
}
