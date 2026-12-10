import { describe, expect, it } from 'vitest';
import { navDirection, swipeOutcome, swipeTrack } from '../src/navAnim.ts';
import type { Route } from '../src/route.ts';

const threads: Route = { name: 'threads' };
const thread: Route = { name: 'thread', threadId: 't1', tab: 'router' };
const task: Route = { name: 'thread', threadId: 't1', tab: 'k1' };
const settings: Route = { name: 'settings' };
const needs: Route = { name: 'needs' };

describe('the phone navigation slide', () => {
  it('slides a thread or a page in from the tree, and out back to it', () => {
    expect(navDirection(threads, thread, 'compact')).toBe('forward');
    expect(navDirection(threads, settings, 'compact')).toBe('forward');
    expect(navDirection(thread, threads, 'compact')).toBe('back');
    expect(navDirection(settings, threads, 'compact')).toBe('back');
  });

  it('does not slide between tabs, for the Needs you sheet, or on the bigger layouts', () => {
    expect(navDirection(thread, task, 'compact')).toBeNull();
    expect(navDirection(threads, needs, 'compact')).toBeNull();
    expect(navDirection(needs, thread, 'compact')).toBeNull();
    for (const kind of ['medium', 'wide', 'desktop'] as const) expect(navDirection(threads, thread, kind)).toBeNull();
  });
});

describe('the back swipe', () => {
  it('drags once the touch goes right more than up or down, and lets the pane scroll otherwise', () => {
    expect(swipeTrack(4, 2)).toBe('pending');
    expect(swipeTrack(12, 4)).toBe('drag');
    expect(swipeTrack(6, 14)).toBe('abandon');
    expect(swipeTrack(-8, 0)).toBe('abandon');
  });

  it('goes back past a third of the width or on a flick right, and cancels on a flick left', () => {
    expect(swipeOutcome({ dx: 130, velocity: 0, width: 375 })).toBe('complete');
    expect(swipeOutcome({ dx: 100, velocity: 0.1, width: 375 })).toBe('cancel');
    expect(swipeOutcome({ dx: 60, velocity: 0.5, width: 375 })).toBe('complete');
    expect(swipeOutcome({ dx: 20, velocity: 0.8, width: 375 })).toBe('cancel');
    expect(swipeOutcome({ dx: 300, velocity: -0.4, width: 375 })).toBe('cancel');
  });
});
