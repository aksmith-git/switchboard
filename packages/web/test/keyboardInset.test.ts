import { describe, expect, it } from 'vitest';
import { keyboardInset } from '../src/keyboardInset.ts';

describe('keyboardInset', () => {
  it('is the part of the layout viewport the visual viewport does not show', () => {
    expect(keyboardInset(800, 464, 0, true)).toBe(336);
  });
  it('allows for the visual viewport having panned down', () => {
    expect(keyboardInset(800, 464, 100, true)).toBe(236);
    expect(keyboardInset(800, 464, 336, true)).toBe(0);
  });
  it('is zero when the visual viewport is the layout viewport again', () => {
    expect(keyboardInset(800, 800, 0, true)).toBe(0);
  });
  it('is zero when no text field has the focus, whatever the viewports say (stale state)', () => {
    expect(keyboardInset(800, 464, 0, false)).toBe(0);
  });
  it('ignores browser chrome that is too small to be a keyboard', () => {
    expect(keyboardInset(800, 740, 0, true)).toBe(0);
  });
  it('is never negative and is a whole number', () => {
    expect(keyboardInset(800, 900, 0, true)).toBe(0);
    expect(keyboardInset(800, 463.6, 0, true)).toBe(336);
  });
});
