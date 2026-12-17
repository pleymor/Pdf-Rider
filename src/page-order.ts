// Page order in Manage pages: moving the selected pages as one block, and
// telling which pages were moved (for the list of pending changes).

/**
 * `items` with those at `indices` taken out, in their order, and put back as
 * one block starting at position `start` of the result (clamped to the list).
 */
export function moveBlock<T>(items: readonly T[], indices: readonly number[], start: number): T[] {
  const picked = new Set(indices);
  const block = items.filter((_, i) => picked.has(i));
  const rest = items.filter((_, i) => !picked.has(i));
  const at = Math.max(0, Math.min(rest.length, start));
  return [...rest.slice(0, at), ...block, ...rest.slice(at)];
}

/**
 * The block's start (for `moveBlock`) when it is dropped in front of the item
 * at `before` (`items.length`: after the last one).
 */
export function dropStart(indices: readonly number[], before: number): number {
  return before - indices.filter(i => i < before).length;
}

/**
 * The page numbers of `order` (distinct) that were moved: those outside its
 * longest increasing run, so that moving page 4 to the front names page 4
 * only, not pages 1 to 3 that shifted to make room. When several runs are as
 * long (two neighbours swapped: did 1 go right, or 2 left?), the pages in
 * `hint`, those the user moved, are the ones named.
 */
export function movedItems(order: readonly number[], hint: ReadonlySet<number> = new Set()): Set<number> {
  const n = order.length;
  const rank = new Map([...order].sort((a, b) => a - b).map((v, i) => [v, i + 1]));
  // Heaviest increasing subsequence, O(n log n): a page weighs n + 1, plus 1
  // when the user did not move it, so length comes first and the hint second.
  // A Fenwick tree over the ranks keeps the best chain ending below each rank.
  const treeBest = new Array<number>(n + 1).fill(0);
  const treeAt = new Array<number>(n + 1).fill(-1);
  const best = new Array<number>(n).fill(0);
  const prev = new Array<number>(n).fill(-1);
  let end = -1;
  for (let i = 0; i < n; i++) {
    const r = rank.get(order[i])!;
    let b = 0, at = -1;
    for (let q = r - 1; q > 0; q -= q & -q) if (treeBest[q] > b) { b = treeBest[q]; at = treeAt[q]; }
    best[i] = b + n + 1 + (hint.has(order[i]) ? 0 : 1);
    prev[i] = at;
    for (let u = r; u <= n; u += u & -u) if (best[i] > treeBest[u]) { treeBest[u] = best[i]; treeAt[u] = i; }
    if (end < 0 || best[i] > best[end]) end = i;
  }
  const kept = new Set<number>();
  for (let i = end; i >= 0; i = prev[i]) kept.add(order[i]);
  return new Set(order.filter(p => !kept.has(p)));
}
