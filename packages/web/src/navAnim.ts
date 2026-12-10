import type { LayoutKind } from './layout.ts';
import { viewFor } from './panes.ts';
import type { Route } from './route.ts';

// The phone's navigation motion, as on iOS: opening a thread or a page slides it in from the right over the threads
// tree, Back slides it off to the right, and a swipe from the left edge drags it there with the finger. Only Compact
// moves this way (one screen at a time); the bigger layouts keep the tree on screen. Pure (navAnim.test.ts); the
// router (app.ts) runs the slides as view transitions and useSwipeBack drives the drag.

export type NavDirection = 'forward' | 'back';

/** Which way a route change slides on the phone, or null for no slide (tabs, the Needs you sheet, bigger layouts). */
export function navDirection(from: Route, to: Route, kind: LayoutKind): NavDirection | null {
  if (kind !== 'compact' || from.name === 'needs' || to.name === 'needs') return null;
  const a = viewFor(from, kind), b = viewFor(to, kind);
  if (a === 'threads' && b !== 'threads') return 'forward';
  if (a !== 'threads' && b === 'threads') return 'back';
  return null;
}

/** How far a touch must start from the left edge to be a back swipe, in px. */
export const EDGE = 24;

/**
 * Is a touch from the edge a back swipe yet? 'drag' once it has moved right more than it has moved up or down,
 * 'abandon' when it goes left or mostly vertical first (the pane scrolls instead), 'pending' until it is clear.
 */
export function swipeTrack(dx: number, dy: number): 'pending' | 'drag' | 'abandon' {
  const ady = Math.abs(dy);
  if (dx < -6 || (ady > 10 && ady >= dx)) return 'abandon';
  if (dx > 8 && dx > ady) return 'drag';
  return 'pending';
}

/**
 * On release: back when the screen has been dragged past a third of the way, or flicked right (0.35 px/ms or more)
 * past 30 px; a flick back to the left cancels, wherever it is.
 */
export function swipeOutcome(o: { dx: number; velocity: number; width: number }): 'complete' | 'cancel' {
  if (o.velocity <= -0.2) return 'cancel';
  if (o.dx >= o.width / 3) return 'complete';
  return o.velocity >= 0.35 && o.dx > 30 ? 'complete' : 'cancel';
}
