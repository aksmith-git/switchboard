import { describe, expect, it } from 'vitest';
import type { UsageLimit } from '@switchboard/protocol';
import { asOfText, barTone, barValue, splitLimits } from '../src/usageBars.ts';

const limit = (key: string, percent = 10): UsageLimit => ({ limit: key, label: key, percent, resetsAt: null, status: 'allowed' });

describe('usage bars', () => {
  it('the fill is muted below 80 %, warn from 80 % and err from 95 %', () => {
    expect([0, 79, 80, 94, 95, 100, 130].map(barTone)).toEqual(['muted', 'muted', 'warn', 'warn', 'err', 'err', 'err']);
  });

  it('the value is a whole number from 0 to 100', () => {
    expect([-3, 0, 41.6, 100, 130].map(barValue)).toEqual([0, 0, 42, 100, 100]);
  });

  it('splits the plan limits (5-hour, then weekly) from the per-model ones, keeping their order', () => {
    const { plan, models } = splitLimits([limit('seven_day_overage_included'), limit('seven_day'), limit('seven_day_opus'), limit('five_hour')]);
    expect(plan.map(l => l.limit)).toEqual(['five_hour', 'seven_day']);
    expect(models.map(l => l.limit)).toEqual(['seven_day_overage_included', 'seven_day_opus']);
    expect(splitLimits([])).toEqual({ plan: [], models: [] });
  });

  it('"As of" gives the clock time and how long ago', () => {
    const readAt = '2026-12-08T08:02:00.000Z';
    const clock = new Date(readAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
    expect(asOfText(readAt, Date.parse(readAt) + 10_000)).toBe(`As of ${clock}, just now`);
    expect(asOfText(readAt, Date.parse(readAt) + 3 * 60_000)).toBe(`As of ${clock}, 3 min ago`);
  });
});
