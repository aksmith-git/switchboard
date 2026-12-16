import { describe, expect, it } from 'vitest';
import { pinnedStartTime, SPIN_MS, spinDelayMs } from '../src/spinSync.ts';

describe('spinner phase', () => {
  it('delays a spinner by minus its position in the turn', () => {
    expect(spinDelayMs(0)).toBe(0);
    expect(spinDelayMs(250)).toBe(-250);
    expect(spinDelayMs(SPIN_MS + 250)).toBe(-250);
    expect(spinDelayMs(12_345_678)).toBe(-(12_345_678 % SPIN_MS));
  });
  it('puts spinners mounted at different times at the same angle', () => {
    const angle = (mountedAt: number, now: number) => (((now - mountedAt + -spinDelayMs(mountedAt)) % SPIN_MS) + SPIN_MS) % SPIN_MS;
    // Elapsed animation time is (now - mount) minus the negative delay; the phase must match across mount times.
    for (const now of [5000, 5333, 9999]) expect(new Set([100, 777, 4200, 4999].map(m => angle(m, now))).size).toBe(1);
  });
  it('is never positive, and 0 (not -0) on a boundary', () => {
    expect(spinDelayMs(3 * SPIN_MS)).toBe(0);
    expect(Object.is(spinDelayMs(3 * SPIN_MS), 0)).toBe(true);
    expect(spinDelayMs(999.5)).toBeLessThan(0);
  });
});

describe('classIsSpinner', () => {
  it('recognises the spinner classes among others', async () => {
    const { classIsSpinner } = await import('../src/spinSync.ts');
    expect(classIsSpinner('glyph glyph-spin glyph-run')).toBe(true);
    expect(classIsSpinner('spinner')).toBe(true);
    expect(classIsSpinner('glyph glyph-run')).toBe(false);
    expect(classIsSpinner(null)).toBe(false);
  });
  it('pins a started animation to the clock whatever its delay, at or before time zero', () => {
    // The effect's time is (now - start) - delay; it must be now, give or take whole turns.
    const effectTime = (now: number, delay: number) => now - pinnedStartTime(delay) - delay;
    for (const delay of [0, -1, -250, -999, -12_345, 300]) {
      for (const now of [0, 16, 5000, 98_765]) expect((((effectTime(now, delay) - now) % SPIN_MS) + SPIN_MS) % SPIN_MS).toBe(0);
      expect(pinnedStartTime(delay)).toBeLessThanOrEqual(0);
      expect(pinnedStartTime(delay)).toBeGreaterThan(-SPIN_MS);
    }
  });
});
