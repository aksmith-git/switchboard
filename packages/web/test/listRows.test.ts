import { describe, expect, it } from 'vitest';
import { pointerMoved, wholeRowsHeight } from '../src/listRows.ts';

describe('wholeRowsHeight', () => {
  it('cuts at the last row that ends within the room', () => {
    expect(wholeRowsHeight([37, 74, 111, 148], 130)).toBe(111);
    expect(wholeRowsHeight([37, 74, 111, 148], 111)).toBe(111);
  });
  it('leaves a list alone when every row fits, or none does', () => {
    expect(wholeRowsHeight([37, 74], 80)).toBeNull();
    expect(wholeRowsHeight([], 80)).toBeNull();
    expect(wholeRowsHeight([90, 180], 80)).toBeNull();
  });
});

describe('pointerMoved', () => {
  it('counts the first move and real moves, not a mousemove at the same place (a scroll under a still pointer)', () => {
    expect(pointerMoved(null, 5, 5)).toBe(true);
    expect(pointerMoved({ x: 5, y: 5 }, 5, 6)).toBe(true);
    expect(pointerMoved({ x: 5, y: 5 }, 5, 5)).toBe(false);
  });
});
