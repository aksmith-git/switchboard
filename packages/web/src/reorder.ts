// Drag to reorder (the grip on a thread or group row): which place in the list the dragged row would drop into.
// Pure (reorder.test.ts); components/useReorder.ts reads the rows' positions and moves them.

/**
 * `mids`: the vertical middle of every other row in the list, top to bottom (the dragged row left out); `y`: where
 * the pointer is. The row drops after every row whose middle is above the pointer: 0 is first, mids.length last.
 */
export function dropIndex(mids: readonly number[], y: number): number {
  let n = 0;
  for (const m of mids) if (m < y) n++;
  return n;
}

/** Near the top or bottom edge of the scrolling area, how far to scroll this frame (negative: up); 0 elsewhere. */
export function edgeScroll(y: number, top: number, bottom: number, zone = 56, max = 16): number {
  if (y < top + zone) return -Math.ceil(max * Math.min(1, (top + zone - y) / zone));
  if (y > bottom - zone) return Math.ceil(max * Math.min(1, (y - (bottom - zone)) / zone));
  return 0;
}
