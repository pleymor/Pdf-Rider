// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { RatingPrompt, RATING_PROMPT_VISIBLE_MS } from "../rating-prompt";
import type { RatingAnswer } from "../store-rating";
import { RATING_EN } from "../i18n-rating";

const labels = { prompt: RATING_EN.ratingPrompt, rate: RATING_EN.ratingRate, never: RATING_EN.ratingNever, dismiss: "Dismiss" };

describe("RatingPrompt", () => {
  let el: HTMLElement;
  let answers: RatingAnswer[];
  let prompt: RatingPrompt;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = `<div id="rating-prompt" class="toast rating-prompt hidden"></div>`;
    el = document.getElementById("rating-prompt")!;
    answers = [];
    prompt = new RatingPrompt(el, a => answers.push(a));
  });
  afterEach(() => vi.useRealTimers());

  const button = (text: string) => [...el.querySelectorAll("button")].find(b => b.textContent === text || b.title === text)!;

  it("is a polite status, not a dialog that blocks the window", () => {
    prompt.show(labels);
    expect(prompt.isVisible()).toBe(true);
    expect(el.getAttribute("role")).toBe("status");
    expect(el.textContent).toContain(RATING_EN.ratingPrompt);
  });

  it("offers nothing in exchange and does not sort people by how they like the app", () => {
    // One way in, the same for everyone: Rate leads to the Store's dialog, whatever the stars.
    const text = Object.values(RATING_EN).join(" ").toLowerCase();
    for (const word of ["free", "reward", "gift", "unlock", "premium", "discount", "5 star", "five star", "enjoy", "like"]) {
      expect(text, word).not.toContain(word);
    }
  });

  it("reports each choice and goes away", () => {
    for (const [label, answer] of [[labels.rate, "rated"], [labels.never, "never"], [labels.dismiss, "later"]] as const) {
      prompt.show(labels);
      button(label).click();
      expect(prompt.isVisible()).toBe(false);
      expect(answers.at(-1)).toBe(answer);
    }
  });

  it("goes away by itself when nobody answers", () => {
    prompt.show(labels);
    vi.advanceTimersByTime(RATING_PROMPT_VISIBLE_MS);
    expect(prompt.isVisible()).toBe(false);
    expect(answers).toEqual([]);
  });

  it("is placed in the page", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const html = readFileSync(resolve(__dirname, "../../index.html"), "utf8");
    expect(html).toContain(`id="rating-prompt"`);
  });
});
