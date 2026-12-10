// Each pane keeps its place by message, not by pixel: folding or rotating reflows the text, so the same scrollTop
// would show something else. The anchor is the first message still visible at the top and how far above or below the
// top it sits; "stuck to the bottom" stays stuck. Pure (scroll.test.ts); useAnchoredScroll applies it to the DOM.

export interface Anchor { key: string | null; offset: number; atBottom: boolean }

export interface Box { scrollTop: number; scrollHeight: number; clientHeight: number }
/** A message's position inside the scrolled content (top from the content's top). */
export interface Item { key: string; top: number; height: number }

export const BOTTOM_SLACK = 24;

export function captureAnchor(box: Box, items: readonly Item[]): Anchor {
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight <= BOTTOM_SLACK;
  const first = items.find(i => i.top + i.height > box.scrollTop);
  return { key: first?.key ?? null, offset: first ? first.top - box.scrollTop : 0, atBottom };
}

/** The scrollTop that puts the anchor back where it was. */
export function restoreTop(anchor: Anchor, box: Box, items: readonly Item[]): number {
  const max = Math.max(0, box.scrollHeight - box.clientHeight);
  if (anchor.atBottom) return max;
  const item = anchor.key === null ? undefined : items.find(i => i.key === anchor.key);
  if (!item) return Math.min(box.scrollTop, max);
  return Math.min(max, Math.max(0, item.top - anchor.offset));
}

/** A swipe from the left edge to the right: back (Compact, Medium) or open the drawer (Wide). */
export function isEdgeSwipe(start: { x: number; y: number }, end: { x: number; y: number }, edge = 24): boolean {
  const dx = end.x - start.x;
  const dy = Math.abs(end.y - start.y);
  return start.x <= edge && dx >= 70 && dy < dx / 2;
}

export interface Wheel { deltaX: number; deltaY: number; deltaMode: number }
export interface Strip { scrollLeft: number; scrollWidth: number; clientWidth: number }

/** Pixels per wheel line (deltaMode 1, as some browsers report a mouse wheel). */
export const WHEEL_LINE = 40;

/**
 * A mouse wheel over a sideways strip (the tab strip): the scrollLeft that a vertical turn moves it to, or null to
 * leave the event to the browser (a sideways trackpad swipe or Shift+wheel already scrolls it, and a strip that
 * fits or is already at that end has nowhere to go).
 */
export function wheelToLeft(wheel: Wheel, strip: Strip): number | null {
  if (wheel.deltaY === 0 || Math.abs(wheel.deltaX) >= Math.abs(wheel.deltaY)) return null;
  const max = strip.scrollWidth - strip.clientWidth;
  if (max <= 0) return null;
  const step = wheel.deltaMode === 1 ? wheel.deltaY * WHEEL_LINE : wheel.deltaMode === 2 ? wheel.deltaY * strip.clientWidth : wheel.deltaY;
  const left = Math.min(max, Math.max(0, strip.scrollLeft + step));
  return left === strip.scrollLeft ? null : left;
}
