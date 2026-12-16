import { describe, expect, it } from 'vitest';
import type { TaskInfo, ThreadInfo, UsageInfo, UsageLimit } from '@switchboard/protocol';
import {
  activeMachine, asOfText, barTone, barValue, currentLimits, limitReset, resetNote, selectedMachine, splitLimits, usageFor, withUsage,
} from '../src/usageBars.ts';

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

    it("shows the selected machine's reading, never another machine's for it; with none selected, the most recently read", () => {
      expect(usageFor([mac, pc], 'mac')).toBe(mac);
      expect(usageFor([mac, pc], null)).toBe(pc);
      // A machine with no reading yet gets an empty one of its own.
      expect(usageFor([mac, pc], 'nas')).toEqual({ machine: 'nas', limits: [], readAt: null });
      expect(usageFor([], 'mac')).toEqual({ machine: 'mac', limits: [], readAt: null });
      expect(usageFor([], null)).toBeNull();
    });

    it('follows the focused pane of a split workspace: the task group\'s task, or the thread\'s router', () => {
      const tasks = { t1: { id: 't1', machine: 'mac' } as TaskInfo, t2: { id: 't2', machine: 'pc' } as TaskInfo };
      const threads = [{ id: 'th', routerMachine: 'pc' } as ThreadInfo, { id: 'fresh', routerMachine: null } as ThreadInfo];
      const onRouter = { name: 'thread', threadId: 'th', tab: 'router' } as const;
      const onTask = { name: 'thread', threadId: 'th', tab: 't2' } as const;
      // The screenshot: Router tab in the address, the mac task in the right group focused.
      expect(activeMachine({ route: onRouter, split: true, groupTask: 't1', focused: 'task' }, tasks, threads)).toBe('mac');
      expect(activeMachine({ route: onRouter, split: true, groupTask: 't1', focused: 'router' }, tasks, threads)).toBe('pc');
      // No pane used since the route changed: the open tab decides.
      expect(activeMachine({ route: onRouter, split: true, groupTask: 't1', focused: null }, tasks, threads)).toBe('pc');
      expect(activeMachine({ route: onTask, split: true, groupTask: 't2', focused: null }, tasks, threads)).toBe('pc');
      expect(activeMachine({ route: onTask, split: true, groupTask: 't2', focused: 'router' }, tasks, threads)).toBe('pc');
      // An empty task group: the open tab.
      expect(activeMachine({ route: onRouter, split: true, groupTask: null, focused: 'task' }, tasks, threads)).toBe('pc');
      // One pane (phone, Medium): the open tab, whatever was focused.
      expect(activeMachine({ route: { name: 'thread', threadId: 'th', tab: 't1' }, split: false, groupTask: null, focused: 'router' }, tasks, threads)).toBe('mac');
      expect(activeMachine({ route: { name: 'task', taskId: 't2' }, split: false, groupTask: null, focused: null }, tasks, threads)).toBe('pc');
      // A router that has not run yet, or a page: nothing says (the most recently read reading is shown).
      expect(activeMachine({ route: { name: 'thread', threadId: 'fresh', tab: 'router' }, split: true, groupTask: null, focused: 'router' }, tasks, threads)).toBeNull();
      expect(activeMachine({ route: { name: 'usage' }, split: false, groupTask: null, focused: 'task' }, tasks, threads)).toBeNull();
    });

    it('a limit whose reset time has passed is not current: no old percentage until the next reading', () => {
      const at = Date.parse('2026-12-16T03:00:00.000Z');
      const five = { ...limit('five_hour', 101), resetsAt: '2026-12-16T03:00:00.000Z' };
      const week = { ...limit('seven_day', 22), resetsAt: '2026-12-20T03:00:00.000Z' };
      expect(limitReset(five, at - 1)).toBe(false);
      expect(limitReset(five, at)).toBe(true);
      expect(limitReset(week, at)).toBe(false);
      expect(limitReset(week, Date.parse('2026-12-20T03:00:01.000Z'))).toBe(true);
      // The coordinator marks one that had reset when it was served.
      expect(limitReset({ ...week, status: 'reset', percent: 0 }, at)).toBe(true);
      expect(limitReset(limit('seven_day_opus'), at)).toBe(false);
      expect(currentLimits([five, week], at + 60_000)).toEqual([week]);
      const clock = new Date(five.resetsAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
      expect(resetNote(five)).toBe(`Reset at ${clock} · no new reading yet`);
      expect(resetNote({ ...five, resetsAt: null, status: 'reset' })).toBe('Reset · no new reading yet');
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
