import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  shouldAskForRating, recordSuccess, recordAsked, recordAnswer, parseRatingState,
  RatingPrompter, EMPTY_RATING_STATE, RATING_STORAGE_KEY, RATING_MIN_SUCCESSES,
  RATING_REASK_DAYS, RATING_MAX_ASKS, type RatingState,
} from "../store-rating";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 16);
const ready: RatingState = { ...EMPTY_RATING_STATE, successes: RATING_MIN_SUCCESSES };

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string): string | null { return this.data.get(k) ?? null; }
  setItem(k: string, v: string): void { this.data.set(k, v); }
}

describe("when to ask for a Store rating", () => {
  it("never asks outside the Store build (portable exe, installer)", () => {
    expect(shouldAskForRating(false, ready, NOW)).toBe(false);
    expect(shouldAskForRating(false, { ...ready, successes: 1000 }, NOW)).toBe(false);
    expect(shouldAskForRating(true, ready, NOW)).toBe(true);
  });

  it("waits for a few tasks that worked before the first prompt", () => {
    for (let n = 0; n < RATING_MIN_SUCCESSES; n++) {
      expect(shouldAskForRating(true, { ...EMPTY_RATING_STATE, successes: n }, NOW), `${n}`).toBe(false);
    }
    expect(shouldAskForRating(true, { ...EMPTY_RATING_STATE, successes: RATING_MIN_SUCCESSES }, NOW)).toBe(true);
  });

  it("waits months before asking again", () => {
    const asked = recordAsked(ready, NOW);
    expect(shouldAskForRating(true, asked, NOW)).toBe(false);
    expect(shouldAskForRating(true, asked, NOW + (RATING_REASK_DAYS - 1) * DAY)).toBe(false);
    expect(shouldAskForRating(true, asked, NOW + RATING_REASK_DAYS * DAY)).toBe(true);
  });

  it("stops after the second prompt, however long ago", () => {
    let s = ready;
    for (let i = 0; i < RATING_MAX_ASKS; i++) s = recordAsked(s, NOW);
    expect(RATING_MAX_ASKS).toBe(2);
    expect(shouldAskForRating(true, s, NOW + 10 * 365 * DAY)).toBe(false);
  });

  it("remembers the answer: never again once rated or refused", () => {
    const later = NOW + 10 * 365 * DAY;
    expect(shouldAskForRating(true, recordAnswer(recordAsked(ready, NOW), "rated"), later)).toBe(false);
    expect(shouldAskForRating(true, recordAnswer(recordAsked(ready, NOW), "never"), later)).toBe(false);
    expect(shouldAskForRating(true, recordAnswer(recordAsked(ready, NOW), "later"), later)).toBe(true);
  });

  it("counts a prompt nobody answered as 'not now'", () => {
    expect(recordAsked(ready, NOW)).toEqual({ ...ready, asks: 1, lastAskedAt: NOW, answer: "later" });
    expect(recordSuccess(ready).successes).toBe(RATING_MIN_SUCCESSES + 1);
  });

  it("starts over from nothing on a missing or damaged record", () => {
    expect(parseRatingState(null)).toEqual(EMPTY_RATING_STATE);
    expect(parseRatingState("{oops")).toEqual(EMPTY_RATING_STATE);
    expect(parseRatingState(JSON.stringify({ successes: -4, asks: "x", lastAskedAt: "y", answer: "maybe" }))).toEqual(EMPTY_RATING_STATE);
    const s: RatingState = { successes: 5, asks: 1, lastAskedAt: NOW, answer: "later" };
    expect(parseRatingState(JSON.stringify(s))).toEqual(s);
  });
});

describe("RatingPrompter", () => {
  let storage: MemoryStorage;
  let now: number;
  let shown: number;

  beforeEach(() => {
    vi.useFakeTimers();
    storage = new MemoryStorage();
    now = NOW;
    shown = 0;
  });
  afterEach(() => vi.useRealTimers());

  const prompter = (store: boolean) =>
    new RatingPrompter(storage, async () => store, () => { shown++; }, () => now, 1000);
  const saved = () => parseRatingState(storage.getItem(RATING_STORAGE_KEY));

  it("keeps nothing and shows nothing in the portable and installer builds", async () => {
    const p = prompter(false);
    for (let i = 0; i < 10; i++) await p.taskSucceeded();
    await vi.runAllTimersAsync();
    expect(shown).toBe(0);
    expect(storage.getItem(RATING_STORAGE_KEY)).toBeNull();
  });

  it("shows the prompt once, a little after the third task that worked", async () => {
    const p = prompter(true);
    await p.taskSucceeded();
    await p.taskSucceeded();
    await vi.runAllTimersAsync();
    expect(shown).toBe(0);
    await p.taskSucceeded();
    expect(shown).toBe(0); // not over the task's own "done" toast
    await vi.advanceTimersByTimeAsync(1000);
    expect(shown).toBe(1);
    expect(saved()).toMatchObject({ successes: 3, asks: 1, lastAskedAt: NOW, answer: "later" });
    for (let i = 0; i < 20; i++) await p.taskSucceeded();
    await vi.runAllTimersAsync();
    expect(shown).toBe(1);
  });

  it("asks a second time only months later, and never a third", async () => {
    const p = prompter(true);
    for (let i = 0; i < 3; i++) await p.taskSucceeded();
    await vi.runAllTimersAsync();
    now += RATING_REASK_DAYS * DAY;
    await p.taskSucceeded();
    await vi.runAllTimersAsync();
    expect(shown).toBe(2);
    now += 10 * RATING_REASK_DAYS * DAY;
    await p.taskSucceeded();
    await vi.runAllTimersAsync();
    expect(shown).toBe(2);
  });

  it("never asks again after 'Don't ask again' or 'Rate'", async () => {
    for (const answer of ["never", "rated"] as const) {
      storage = new MemoryStorage();
      shown = 0;
      const p = prompter(true);
      for (let i = 0; i < 3; i++) await p.taskSucceeded();
      await vi.runAllTimersAsync();
      p.answer(answer);
      now += 10 * RATING_REASK_DAYS * DAY;
      await p.taskSucceeded();
      await vi.runAllTimersAsync();
      expect(shown, answer).toBe(1);
      expect(saved().answer).toBe(answer);
    }
  });

  it("does not ask twice when another window asked during the wait", async () => {
    const a = prompter(true);
    const b = prompter(true);
    storage.setItem(RATING_STORAGE_KEY, JSON.stringify({ ...ready, successes: 2 }));
    await a.taskSucceeded();
    await b.taskSucceeded();
    await vi.runAllTimersAsync();
    expect(shown).toBe(1);
    expect(saved().asks).toBe(1);
  });

  it("treats a failed Store-build check as not the Store build", async () => {
    const p = new RatingPrompter(storage, () => Promise.reject(new Error("no backend")), () => { shown++; }, () => now, 0);
    for (let i = 0; i < 5; i++) await p.taskSucceeded();
    await vi.runAllTimersAsync();
    expect(shown).toBe(0);
  });
});
