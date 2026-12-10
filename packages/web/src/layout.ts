// The layout follows the size of the window, never the device (spec section 8, "Devices and layouts"). The fold APIs
// only tune it: with two side-by-side segments (book pose) the Wide divider sits exactly on the fold; with two stacked
// segments (laptop pose) the conversation goes on top and the composer at the bottom. Pure (layout.test.ts).

export type LayoutKind = 'compact' | 'medium' | 'wide' | 'desktop';

/** A viewport segment, as window.viewport.segments reports it (CSS pixels from the top left of the window). */
export interface Segment { x: number; y: number; width: number; height: number }

export interface Layout {
  kind: LayoutKind;
  /** Height under 450: one-line header, one-line composer until focused, the "Needs you" strip as a badge. */
  short: boolean;
  /** Book pose in Wide: the divider's left edge and its width, so nothing sits on the fold. Null: a plain 50 / 50. */
  fold: { divider: number; gap: number } | null;
  /** Laptop pose: the height of the top segment (conversation above, composer below). */
  stacked: { top: number } | null;
}

export const COMPACT_MAX = 600;
export const MEDIUM_MAX = 900;
export const WIDE_MAX = 1200;
export const SHORT_MAX = 450;

export function layoutKind(width: number): LayoutKind {
  if (width < COMPACT_MAX) return 'compact';
  if (width < MEDIUM_MAX) return 'medium';
  if (width < WIDE_MAX) return 'wide';
  return 'desktop';
}

export function chooseLayout(width: number, height: number, segments: readonly Segment[] | null = null): Layout {
  const kind = layoutKind(width);
  let fold: Layout['fold'] = null;
  let stacked: Layout['stacked'] = null;
  if (segments && segments.length === 2) {
    const [a, b] = [...segments].sort((s, t) => s.x - t.x || s.y - t.y);
    if (b.x >= a.x + a.width && kind === 'wide') fold = { divider: a.x + a.width, gap: Math.max(0, b.x - (a.x + a.width)) };
    else if (b.y >= a.y + a.height) stacked = { top: a.y + a.height };
  }
  return { kind, short: height < SHORT_MAX, fold, stacked };
}

/**
 * Where the companion cat goes (D12): the sidebar's COMPANION view on Desktop, the empty task group on Wide. Never on
 * Compact or Medium, and never when Short (an iPhone in landscape is Wide and Short): a null place means three.js and
 * the model are never downloaded.
 */
export function companionPlace(layout: Layout): 'view' | 'group' | null {
  if (layout.short) return null;
  return layout.kind === 'desktop' ? 'view' : layout.kind === 'wide' ? 'group' : null;
}

export function sameLayout(a: Layout, b: Layout): boolean {
  return a.kind === b.kind && a.short === b.short && a.fold?.divider === b.fold?.divider && a.fold?.gap === b.fold?.gap
    && a.stacked?.top === b.stacked?.top;
}
