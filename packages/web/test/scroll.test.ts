import { describe, expect, it } from 'vitest';
import { captureAnchor, isEdgeSwipe, restoreTop, WHEEL_LINE, wheelToLeft } from '../src/scroll.ts';

const items = (heights: number[]) => {
  let top = 0;
  return heights.map((height, i) => { const it = { key: `m${i}`, top, height }; top += height; return it; });
};

describe('scroll anchors', () => {
  it('anchors on the first message still visible at the top', () => {
    const list = items([100, 100, 100, 100, 100]);
    expect(captureAnchor({ scrollTop: 150, scrollHeight: 500, clientHeight: 200 }, list)).toEqual({ key: 'm1', offset: -50, atBottom: false });
  });

  it('puts the same message back at the same place after the text reflows', () => {
    const anchor = captureAnchor({ scrollTop: 150, scrollHeight: 500, clientHeight: 200 }, items([100, 100, 100, 100, 100]));
    // Narrower: every message is twice as tall.
    const tall = items([200, 200, 200, 200, 200]);
    expect(restoreTop(anchor, { scrollTop: 150, scrollHeight: 1000, clientHeight: 200 }, tall)).toBe(250);
  });

  it('stays stuck to the bottom', () => {
    const anchor = captureAnchor({ scrollTop: 290, scrollHeight: 500, clientHeight: 200 }, items([100, 100, 100, 100, 100]));
    expect(anchor.atBottom).toBe(true);
    expect(restoreTop(anchor, { scrollTop: 290, scrollHeight: 900, clientHeight: 300 }, [])).toBe(600);
  });

  it('keeps the position, within range, when the anchor message is gone', () => {
    expect(restoreTop({ key: 'gone', offset: 0, atBottom: false }, { scrollTop: 900, scrollHeight: 500, clientHeight: 200 }, [])).toBe(300);
  });

  it('recognises a swipe from the left edge, not a scroll or a swipe from the middle', () => {
    expect(isEdgeSwipe({ x: 10, y: 300 }, { x: 120, y: 320 })).toBe(true);
    expect(isEdgeSwipe({ x: 100, y: 300 }, { x: 220, y: 300 })).toBe(false);
    expect(isEdgeSwipe({ x: 10, y: 300 }, { x: 90, y: 400 })).toBe(false);
    expect(isEdgeSwipe({ x: 10, y: 300 }, { x: 50, y: 300 })).toBe(false);
  });
});

describe('wheelToLeft', () => {
  const strip = { scrollLeft: 100, scrollWidth: 1000, clientWidth: 400 };

  it('turns a vertical wheel into sideways scrolling, down moving right', () => {
    expect(wheelToLeft({ deltaX: 0, deltaY: 100, deltaMode: 0 }, strip)).toBe(200);
    expect(wheelToLeft({ deltaX: 0, deltaY: -60, deltaMode: 0 }, strip)).toBe(40);
  });

  it('scales lines and pages to pixels', () => {
    expect(wheelToLeft({ deltaX: 0, deltaY: 3, deltaMode: 1 }, strip)).toBe(100 + 3 * WHEEL_LINE);
    expect(wheelToLeft({ deltaX: 0, deltaY: 1, deltaMode: 2 }, strip)).toBe(500);
  });

  it('stops at either end', () => {
    expect(wheelToLeft({ deltaX: 0, deltaY: 900, deltaMode: 0 }, strip)).toBe(600);
    expect(wheelToLeft({ deltaX: 0, deltaY: -900, deltaMode: 0 }, strip)).toBe(0);
  });

  it('leaves the event to the browser for a sideways swipe, a strip that fits, or one already at that end', () => {
    expect(wheelToLeft({ deltaX: 50, deltaY: 20, deltaMode: 0 }, strip)).toBeNull();
    expect(wheelToLeft({ deltaX: 0, deltaY: 0, deltaMode: 0 }, strip)).toBeNull();
    expect(wheelToLeft({ deltaX: 0, deltaY: 100, deltaMode: 0 }, { scrollLeft: 0, scrollWidth: 400, clientWidth: 400 })).toBeNull();
    expect(wheelToLeft({ deltaX: 0, deltaY: 100, deltaMode: 0 }, { ...strip, scrollLeft: 600 })).toBeNull();
    expect(wheelToLeft({ deltaX: 0, deltaY: -100, deltaMode: 0 }, { ...strip, scrollLeft: 0 })).toBeNull();
  });
});
