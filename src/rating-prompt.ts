// The Store rating prompt (#41): a small card at the bottom right, beside the
// toasts, that never blocks the window. "Rate" opens the Store's own rating
// dialog; "Don't ask again" and the close button dismiss it. Left alone, it
// goes away by itself. When to show it is decided in store-rating.ts.

import { ICON_C_CLOSE } from "./icons";
import type { RatingAnswer } from "./store-rating";

export interface RatingPromptLabels {
  prompt: string;
  rate: string;
  never: string;
  dismiss: string;
}

/** How long the card stays when nobody answers it. */
export const RATING_PROMPT_VISIBLE_MS = 30000;

export class RatingPrompt {
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly el: HTMLElement,
    private readonly onAnswer: (a: RatingAnswer) => void,
  ) {}

  show(l: RatingPromptLabels): void {
    const el = this.el;
    el.className = "toast rating-prompt";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");

    const msg = document.createElement("span");
    msg.className = "toast-msg";
    msg.textContent = l.prompt;

    const button = (cls: string, text: string, answer: RatingAnswer) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = cls;
      b.textContent = text;
      b.addEventListener("click", () => this.answer(answer));
      return b;
    };
    const rate = button("toast-act rating-rate", l.rate, "rated");
    const never = button("toast-act rating-never", l.never, "never");

    const x = document.createElement("button");
    x.type = "button";
    x.className = "toast-x";
    x.innerHTML = ICON_C_CLOSE;
    x.title = l.dismiss;
    x.setAttribute("aria-label", l.dismiss);
    x.addEventListener("click", () => this.answer("later"));

    el.replaceChildren(msg, rate, never, x);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.hide(), RATING_PROMPT_VISIBLE_MS);
  }

  isVisible(): boolean {
    return !this.el.classList.contains("hidden");
  }

  hide(): void {
    clearTimeout(this.timer);
    this.el.classList.add("hidden");
  }

  private answer(a: RatingAnswer): void {
    this.hide();
    this.onAnswer(a);
  }
}
