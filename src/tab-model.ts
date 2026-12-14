// The tabs of a window, without any DOM: their order, which one is shown,
// the side-by-side split (two panes, one focused), and which tabs keep their
// document loaded. main.ts drives the views from it.

export type Pane = 0 | 1;

export interface Split {
  /** Tabs shown in the left (0) and right (1) panes. */
  panes: [string, string];
}

/** How many tabs keep their document loaded (the visible ones count). */
export const LOADED_TABS = 3;

export class TabModel {
  private order: string[] = [];
  /** Most recently used first. */
  private mru: string[] = [];
  private _split: Split | null = null;
  private _focused: Pane = 0;

  get tabs(): readonly string[] { return this.order; }
  get split(): Split | null { return this._split; }
  get focusedPane(): Pane { return this._focused; }
  get count(): number { return this.order.length; }

  /** The tab the toolbar acts on: the focused pane's, or the only one shown. */
  get active(): string | null {
    if (this._split) return this._split.panes[this._focused];
    return this.mru[0] ?? null;
  }

  /** Tabs on screen, left to right. */
  visible(): string[] {
    if (this._split) return [...this._split.panes];
    return this.active ? [this.active] : [];
  }

  /** The pane a tab is shown in, or null. */
  paneOf(id: string): Pane | null {
    if (this._split) {
      const i = this._split.panes.indexOf(id);
      return i === -1 ? null : (i as Pane);
    }
    return this.active === id ? 0 : null;
  }

  has(id: string): boolean { return this.order.includes(id); }

  /** Adds a tab right after the active one (or at `index`) and shows it. */
  /** Adds a tab after the active one (or at `index`); `show`: it becomes the active tab. */
  add(id: string, index?: number, show = true): void {
    if (this.has(id)) { if (show) this.activate(id); return; }
    const at = index ?? (this.active ? this.order.indexOf(this.active) + 1 : this.order.length);
    this.order.splice(Math.max(0, Math.min(at, this.order.length)), 0, id);
    if (show || !this.active) this.activate(id);
  }

  /**
   * Shows a tab. In split view, a tab already in a pane gets the focus;
   * another tab replaces the focused pane's.
   */
  activate(id: string): void {
    if (!this.has(id)) return;
    if (this._split) {
      const pane = this._split.panes.indexOf(id);
      if (pane !== -1) this._focused = pane as Pane;
      else this._split.panes[this._focused] = id;
    }
    this.touch(id);
  }

  /** Gives the focus to a pane (split view). */
  focusPane(pane: Pane): void {
    if (!this._split) return;
    this._focused = pane;
    this.touch(this._split.panes[pane]);
  }

  /**
   * Removes a tab (closed or moved to another window). A tab in split view
   * ends the split, the other pane's tab stays; otherwise the tab to its
   * right is shown (else the one to its left).
   */
  remove(id: string): void {
    const i = this.order.indexOf(id);
    if (i === -1) return;
    const wasActive = this.active === id;
    let next: string | null = null;
    if (this._split && this._split.panes.includes(id)) {
      next = this._split.panes.find(p => p !== id) ?? null;
      this._split = null;
      this._focused = 0;
    } else if (wasActive) {
      next = this.order[i + 1] ?? this.order[i - 1] ?? null;
    }
    this.order.splice(i, 1);
    this.mru = this.mru.filter(t => t !== id);
    if (next) this.touch(next);
  }

  /** Moves a tab to `index` in the tab bar. */
  move(id: string, index: number): void {
    const i = this.order.indexOf(id);
    if (i === -1) return;
    this.order.splice(i, 1);
    this.order.splice(Math.max(0, Math.min(index, this.order.length)), 0, id);
  }

  /** The next (1) or previous (-1) tab in the bar, wrapping around. */
  neighbor(dir: 1 | -1): string | null {
    const a = this.active;
    if (!a || this.order.length < 2) return null;
    const i = this.order.indexOf(a);
    return this.order[(i + dir + this.order.length) % this.order.length];
  }

  /** Ctrl+1…8: the nth tab; Ctrl+9: the last one. */
  byNumber(n: number): string | null {
    if (this.order.length === 0) return null;
    if (n >= 9) return this.order[this.order.length - 1];
    return this.order[n - 1] ?? null;
  }

  /**
   * Shows `id` in a right pane, beside the active tab (or beside the last
   * used other tab when `id` is the active one). False when there is no
   * other tab to show beside it.
   */
  splitRight(id: string): boolean {
    if (!this.has(id)) return false;
    if (this._split) {
      if (this._split.panes[0] === id) {
        // Already on the left: swap sides.
        this._split.panes = [this._split.panes[1], id];
      } else {
        this._split.panes[1] = id;
      }
      this._focused = 1;
      this.touch(id);
      return true;
    }
    const left = this.active !== id ? this.active : this.mru.find(t => t !== id) ?? null;
    if (!left) return false;
    this._split = { panes: [left, id] };
    this._focused = 1;
    this.touch(left);
    this.touch(id);
    return true;
  }

  /** Ctrl+\: ends the split, or splits with the last used other tab on the right. */
  toggleSplit(): boolean {
    if (this._split) { this.unsplit(); return true; }
    const a = this.active;
    const other = this.mru.find(t => t !== a);
    if (!a || !other) return false;
    this._split = { panes: [a, other] };
    this._focused = 1;
    this.touch(other);
    return true;
  }

  /** Back to one pane, showing the focused pane's tab. */
  unsplit(): void {
    if (!this._split) return;
    const keep = this._split.panes[this._focused];
    this._split = null;
    this._focused = 0;
    this.touch(keep);
  }

  /** Tabs that keep their document loaded: the visible ones, then the last used. */
  loaded(limit = LOADED_TABS): Set<string> {
    const out = new Set(this.visible());
    for (const t of this.mru) {
      if (out.size >= limit) break;
      out.add(t);
    }
    return out;
  }

  private touch(id: string): void {
    this.mru = [id, ...this.mru.filter(t => t !== id)];
  }
}
