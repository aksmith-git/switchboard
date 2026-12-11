import { describe, expect, it } from 'vitest';
import { dropIndex, edgeScroll } from '../src/reorder.ts';

describe('dropIndex', () => {
  const mids = [10, 30, 50];
  it('drops after every row whose middle is above the pointer', () => {
    expect([0, 10, 11, 31, 49, 51, 400].map(y => dropIndex(mids, y))).toEqual([0, 0, 1, 2, 2, 3, 3]);
    expect(dropIndex([], 5)).toBe(0);
  });
});

describe('edgeScroll', () => {
  it('scrolls toward the edge the pointer is near, faster the closer, and not in the middle', () => {
    expect(edgeScroll(300, 0, 600)).toBe(0);
    expect(edgeScroll(0, 0, 600)).toBe(-16);
    expect(edgeScroll(28, 0, 600)).toBeLessThan(0);
    expect(edgeScroll(28, 0, 600)).toBeGreaterThan(-16);
    expect(edgeScroll(600, 0, 600)).toBe(16);
  });
});
