import { describe, expect, it } from 'vitest';
import { FOLD_CHARS, isOpened, setOpened, shouldFold } from '../src/fold.ts';

describe('shouldFold', () => {
  it('leaves short messages alone', () => {
    expect(shouldFold('Done. Want me to push it?')).toBe(false);
    expect(shouldFold('a\nb\nc\nd\ne')).toBe(false);
    expect(shouldFold('x'.repeat(FOLD_CHARS))).toBe(false);
  });
  it('folds a message past the character limit', () => {
    expect(shouldFold('x'.repeat(FOLD_CHARS + 1))).toBe(true);
  });
  it('folds a message with more than five non-blank lines, ignoring blank ones', () => {
    expect(shouldFold('1\n2\n3\n4\n5\n6')).toBe(true);
    expect(shouldFold('1\n\n2\n\n\n3\n4\n5\n\n')).toBe(false);
  });
  it('ignores surrounding whitespace in the length', () => {
    expect(shouldFold(`  ${'x'.repeat(FOLD_CHARS)}  \n\n`)).toBe(false);
  });
});

describe('opened state', () => {
  it('is remembered per message', () => {
    expect(isOpened('t:1')).toBe(false);
    setOpened('t:1', true);
    expect(isOpened('t:1')).toBe(true);
    expect(isOpened('t:2')).toBe(false);
    setOpened('t:1', false);
    expect(isOpened('t:1')).toBe(false);
  });
});
