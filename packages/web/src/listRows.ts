// Two rules for the scrolling lists of rows (project picker, command palette, slash menu, @pc/ list). Pure
// (listRows.test.ts); components/listHooks.ts applies them.
//
// Only the keyboard scrolls the active row into view. A hover only highlights: scrolling the row the pointer is on
// would move the list under the pointer (a half-shown last row scrolled the first one out of sight on the way in).
// And Blink sends a mousemove when a list scrolls under a still pointer, which must not steal the keyboard's row.

/** Whether a mousemove at (x, y) is a real move, given the last one seen (null: none yet). */
export function pointerMoved(last: { x: number; y: number } | null, x: number, y: number): boolean {
  return !last || last.x !== x || last.y !== y;
}

/**
 * The height that shows only whole rows, for a list that overflows `room` px: the bottom of the last row that ends
 * within it (row bottoms from the top of the list's content). null when nothing needs cutting: every row fits, or not
 * even the first one does.
 */
export function wholeRowsHeight(rowBottoms: readonly number[], room: number): number | null {
  if (!rowBottoms.length || rowBottoms[rowBottoms.length - 1] <= room) return null;
  let fit: number | null = null;
  for (const b of rowBottoms) {
    if (b > room) break;
    fit = b;
  }
  return fit;
}
