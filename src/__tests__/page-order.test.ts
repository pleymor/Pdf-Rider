import { describe, it, expect } from "vitest";
import { moveBlock, dropStart, movedItems } from "../page-order";

describe("Moving a block of pages", () => {
  const pages = [1, 2, 3, 4, 5];

  it("moves one page to a new position", () => {
    expect(moveBlock(pages, [0], 2)).toEqual([2, 3, 1, 4, 5]);
    expect(moveBlock(pages, [4], 0)).toEqual([5, 1, 2, 3, 4]);
  });

  it("moves a selection as one block, keeping its order, even when it was not contiguous", () => {
    expect(moveBlock(pages, [1, 3], 0)).toEqual([2, 4, 1, 3, 5]);
    expect(moveBlock(pages, [3, 1], 3)).toEqual([1, 3, 5, 2, 4]);
  });

  it("keeps the block inside the document", () => {
    expect(moveBlock(pages, [3, 4], 9)).toEqual([1, 2, 3, 4, 5]);
    expect(moveBlock(pages, [0], -3)).toEqual([1, 2, 3, 4, 5]);
  });

  it("leaves the list it is given alone", () => {
    const copy = [...pages];
    moveBlock(copy, [0], 4);
    expect(copy).toEqual(pages);
  });

  it("turns a drop between two pages into the block's new start", () => {
    // Dropping before the page at index 4: pages 0 and 1 leave from before it.
    expect(dropStart([0, 1], 4)).toBe(2);
    expect(moveBlock(pages, [0, 1], dropStart([0, 1], 4))).toEqual([3, 4, 1, 2, 5]);
    // Dropping at the very end, and before the first page.
    expect(moveBlock(pages, [1], dropStart([1], 5))).toEqual([1, 3, 4, 5, 2]);
    expect(moveBlock(pages, [3], dropStart([3], 0))).toEqual([4, 1, 2, 3, 5]);
  });
});

describe("Which pages moved", () => {
  it("names nothing while the order is unchanged", () => {
    expect([...movedItems([1, 2, 3, 4])]).toEqual([]);
  });

  it("names only the pages that were moved, not those that shifted to make room", () => {
    expect([...movedItems([4, 1, 2, 3])]).toEqual([4]);
    expect([...movedItems([2, 3, 4, 1])]).toEqual([1]);
    // Two halves swapped: either half moved, two pages either way.
    expect(movedItems([3, 4, 1, 2]).size).toBe(2);
  });

  it("works with gaps (deleted pages left out)", () => {
    expect([...movedItems([5, 1, 3])]).toEqual([5]);
  });

  it("names the page the user moved when two neighbours swapped", () => {
    expect([...movedItems([2, 1, 3, 4], new Set([1]))]).toEqual([1]);
    expect([...movedItems([2, 1, 3, 4], new Set([2]))]).toEqual([2]);
    expect([...movedItems([3, 4, 1, 2], new Set([3, 4]))].sort()).toEqual([3, 4]);
    expect([...movedItems([3, 4, 1, 2], new Set([1, 2]))].sort()).toEqual([1, 2]);
  });

  it("stays fast on a long document", () => {
    const order = Array.from({ length: 20000 }, (_, i) => i + 1).reverse();
    const t = performance.now();
    expect(movedItems(order).size).toBe(19999);
    expect(performance.now() - t).toBeLessThan(500);
  });
});
