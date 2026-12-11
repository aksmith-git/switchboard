import { describe, expect, it } from 'vitest';
import type { TaskInfo, ThreadInfo, UsageInfo, UsageLimit } from '@switchboard/protocol';
import { asOfText, barTone, barValue, selectedMachine, splitLimits, usageFor, withUsage } from '../src/usageBars.ts';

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

  describe('per machine', () => {
    const reading = (machine: string | null, readAt: string, percent = 10): UsageInfo => ({ machine, readAt, limits: [limit('five_hour', percent)] });
    const mac = reading('mac', '2026-12-08T08:00:00.000Z', 40);
    const pc = reading('pc', '2026-12-08T09:00:00.000Z', 90);

    it('keeps one reading per machine, newest replacing oldest, sorted by machine', () => {
      const next = withUsage([pc, mac], reading('mac', '2026-12-08T10:00:00.000Z', 50));
      expect(next.map(u => [u.machine, u.limits[0]!.percent])).toEqual([['mac', 50], ['pc', 90]]);
    });

    it('drops a reading saved before per-machine ones once a machine reports', () => {
      expect(withUsage([reading(null, '2026-12-01T00:00:00.000Z')], pc)).toEqual([pc]);
    });

    it("shows the selected machine's reading, else the most recently read, else nothing", () => {
      expect(usageFor([mac, pc], 'mac')).toBe(mac);
      expect(usageFor([mac, pc], null)).toBe(pc);
      expect(usageFor([mac, pc], 'nas')).toBe(pc);
      expect(usageFor([], 'mac')).toBeNull();
    });

    it("finds the machine of the open task, or of the thread's router on its Router tab", () => {
      const tasks = { t1: { id: 't1', machine: 'pc' } as TaskInfo };
      const threads = [{ id: 'th', routerMachine: 'mac' } as ThreadInfo];
      expect(selectedMachine({ name: 'thread', threadId: 'th', tab: 't1' }, tasks, threads)).toBe('pc');
      expect(selectedMachine({ name: 'task', taskId: 't1' }, tasks, threads)).toBe('pc');
      expect(selectedMachine({ name: 'thread', threadId: 'th', tab: 'router' }, tasks, threads)).toBe('mac');
      expect(selectedMachine({ name: 'thread', threadId: 'other', tab: 'router' }, tasks, threads)).toBeNull();
      expect(selectedMachine({ name: 'usage' }, tasks, threads)).toBeNull();
    });
  });
});
