import { describe, it, expect } from "vitest";
import { TabModel } from "../tab-model";

function model(...ids: string[]): TabModel {
  const m = new TabModel();
  for (const id of ids) m.add(id);
  return m;
}

describe("TabModel", () => {
  it("adds tabs after the active one and shows them", () => {
    const m = model("a", "b");
    expect(m.tabs).toEqual(["a", "b"]);
    expect(m.active).toBe("b");
    m.activate("a");
    m.add("c");
    expect(m.tabs).toEqual(["a", "c", "b"]);
    expect(m.active).toBe("c");
    // Adding a tab that is already there only shows it
    m.add("a");
    expect(m.tabs).toEqual(["a", "c", "b"]);
    expect(m.active).toBe("a");
  });

  it("shows the tab to the right of a closed active tab, else the one to its left", () => {
    const m = model("a", "b", "c");
    m.activate("b");
    m.remove("b");
    expect(m.active).toBe("c");
    m.remove("c");
    expect(m.active).toBe("a");
    m.remove("a");
    expect(m.active).toBeNull();
    expect(m.visible()).toEqual([]);
  });

  it("keeps the active tab when another one closes", () => {
    const m = model("a", "b", "c");
    m.activate("a");
    m.remove("c");
    expect(m.active).toBe("a");
  });

  it("reorders tabs", () => {
    const m = model("a", "b", "c");
    m.move("a", 2);
    expect(m.tabs).toEqual(["b", "c", "a"]);
    m.move("a", 0);
    expect(m.tabs).toEqual(["a", "b", "c"]);
    m.move("b", 99);
    expect(m.tabs).toEqual(["a", "c", "b"]);
  });

  it("cycles with Ctrl+Tab and jumps with Ctrl+number", () => {
    const m = model("a", "b", "c");
    expect(m.neighbor(1)).toBe("a"); // wraps around from the last
    expect(m.neighbor(-1)).toBe("b");
    expect(m.byNumber(1)).toBe("a");
    expect(m.byNumber(2)).toBe("b");
    expect(m.byNumber(9)).toBe("c"); // Ctrl+9: the last tab
    expect(m.byNumber(5)).toBeNull();
    expect(model("a").neighbor(1)).toBeNull();
  });

  describe("split view", () => {
    it("opens a tab on the right of the active one", () => {
      const m = model("a", "b", "c");
      m.activate("a");
      expect(m.splitRight("c")).toBe(true);
      expect(m.split?.panes).toEqual(["a", "c"]);
      expect(m.focusedPane).toBe(1);
      expect(m.active).toBe("c");
      expect(m.visible()).toEqual(["a", "c"]);
    });

    it("splitting the active tab puts the last used other tab on the left", () => {
      const m = model("a", "b", "c");
      m.activate("b");
      m.activate("c");
      expect(m.splitRight("c")).toBe(true);
      expect(m.split?.panes).toEqual(["b", "c"]);
    });

    it("needs two tabs", () => {
      const m = model("a");
      expect(m.splitRight("a")).toBe(false);
      expect(m.toggleSplit()).toBe(false);
      expect(m.split).toBeNull();
    });

    it("each pane has its tab; clicking a tab shown in the other pane focuses it", () => {
      const m = model("a", "b", "c");
      m.activate("a");
      m.splitRight("b");
      m.activate("a");
      expect(m.focusedPane).toBe(0);
      expect(m.split?.panes).toEqual(["a", "b"]);
      // Another tab replaces the focused pane's tab
      m.activate("c");
      expect(m.split?.panes).toEqual(["c", "b"]);
      m.focusPane(1);
      expect(m.active).toBe("b");
    });

    it("Ctrl+\\ toggles the split with the last used other tab", () => {
      const m = model("a", "b", "c");
      m.activate("a");
      expect(m.toggleSplit()).toBe(true);
      expect(m.split?.panes).toEqual(["a", "c"]);
      expect(m.toggleSplit()).toBe(true);
      expect(m.split).toBeNull();
      expect(m.active).toBe("c"); // the focused pane's tab stays
    });

    it("closing a tab of a pane ends the split, the other pane's tab stays", () => {
      const m = model("a", "b", "c");
      m.activate("a");
      m.splitRight("b");
      m.remove("b");
      expect(m.split).toBeNull();
      expect(m.active).toBe("a");
      m.splitRight("c");
      m.focusPane(1);
      m.remove("a");
      expect(m.split).toBeNull();
      expect(m.active).toBe("c");
    });

    it("closing a tab that is not shown keeps the split", () => {
      const m = model("a", "b", "c");
      m.activate("a");
      m.splitRight("b");
      m.remove("c");
      expect(m.split?.panes).toEqual(["a", "b"]);
    });

    it("splitting the left pane's tab to the right swaps the panes", () => {
      const m = model("a", "b");
      m.activate("a");
      m.splitRight("b");
      m.splitRight("a");
      expect(m.split?.panes).toEqual(["b", "a"]);
      expect(m.active).toBe("a");
    });
  });

  it("keeps the visible tabs and the last used ones loaded, up to three", () => {
    const m = model("a", "b", "c", "d", "e");
    m.activate("a");
    m.activate("b");
    m.activate("c");
    expect([...m.loaded()].sort()).toEqual(["a", "b", "c"]);
    m.activate("e");
    expect([...m.loaded()].sort()).toEqual(["b", "c", "e"]);
    // Split: both panes, then the last used one
    m.splitRight("d");
    expect([...m.loaded()].sort()).toEqual(["d", "e", "c"].sort());
    // The visible tabs always stay loaded, even over the limit
    expect([...m.loaded(1)].sort()).toEqual(["d", "e"]);
  });

  it("adds a tab behind the one in front when asked", () => {
    const m = new TabModel();
    m.add("a");
    m.add("b", undefined, false);
    expect(m.tabs).toEqual(["a", "b"]);
    expect(m.active).toBe("a");
    // An empty window shows it anyway
    const e = new TabModel();
    e.add("x", undefined, false);
    expect(e.active).toBe("x");
  });
});
