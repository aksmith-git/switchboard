import { describe, expect, it } from 'vitest';
import { collapseKey, COLLAPSED_LINES, isOpened, setOpened } from '../src/collapse.ts';

describe('collapse state', () => {
  it('collapses to three lines', () => expect(COLLAPSED_LINES).toBe(3));
  it('is remembered per pane and message', () => {
    const a = collapseKey('thread:t1', 4);
    expect(a).not.toBe(collapseKey('task:t1', 4));
    expect(a).not.toBe(collapseKey('thread:t1', 5));
    expect(isOpened(a)).toBe(false);
    setOpened(a, true);
    expect(isOpened(a)).toBe(true);
    expect(isOpened(collapseKey('thread:t1', 5))).toBe(false);
    setOpened(a, false);
    expect(isOpened(a)).toBe(false);
  });
});
