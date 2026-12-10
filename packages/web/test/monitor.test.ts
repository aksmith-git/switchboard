import { describe, expect, it } from 'vitest';
import type { CoordinatorStats, LiveMessage, MachineStatus, TaskInfo } from '@switchboard/protocol';
import { HISTORY_MAX, Monitor, sampleOf, withMachines, withSample, withTasksSeen, type History } from '../src/monitor.ts';

const machine = (name: string, lastSeen: string | null, stats: MachineStatus['stats']): MachineStatus => ({
  name, state: stats ? 'online' : 'offline', detail: null, hostname: null, os: null, runnerVersion: null, claudeVersion: null,
  projects: [], projectDetails: [], busy: 0, routerCapable: false, lastSeen, stats,
});
const stats = (cpu: number | null, memUsed = 50, uptime = 100) => ({ cpu, memUsed, memTotal: 100, uptime, slots: 4, busy: 0 });

const task = (id: string, state: TaskInfo['state'], createdAt: string, updatedAt: string): TaskInfo => ({
  id, threadId: 't', machine: 'pc', project: 'demo', title: id, mode: 'auto', model: null, effort: null, state, detail: null,
  sessionId: null, procId: null, pausedUntil: null, lastAction: null, costUsd: 0, source: 'user', parentTaskId: null, commandsVersion: 0,
  createdAt, updatedAt, lastSeq: 0,
});

describe('sparkline history', () => {
  it('keeps the last 20 readings per machine, newest last', () => {
    let h: History = {};
    for (let i = 0; i < 25; i++) h = withSample(h, 'pc', { key: `k${i}`, cpu: i, mem: 50 });
    expect(h.pc).toHaveLength(HISTORY_MAX);
    expect(h.pc[0].cpu).toBe(5);
    expect(h.pc[19].cpu).toBe(24);
  });

  it('does not add the same reading twice (a machine message for a slot change repeats its health)', () => {
    const h = withSample({}, 'pc', { key: 'a', cpu: 10, mem: 20 });
    expect(withSample(h, 'pc', { key: 'a', cpu: 10, mem: 20 })).toBe(h);
    expect(withSample(h, 'mac', { key: 'a', cpu: 1, mem: 2 }).mac).toHaveLength(1);
  });

  it('samples machines with stats, as CPU and memory percents, skipping those without', () => {
    expect(sampleOf(machine('pc', '2026-12-09T00:00:00Z', stats(37, 61)))).toEqual({ key: '2026-12-09T00:00:00Z', cpu: 37, mem: 61 });
    expect(sampleOf(machine('pc', null, stats(null, 25, 77)))).toEqual({ key: '77', cpu: null, mem: 25 });
    const h = withMachines({}, [machine('pc', 'a', stats(5)), machine('mac', null, null)]);
    expect(Object.keys(h)).toEqual(['pc']);
    expect(withMachines(h, [machine('pc', 'a', stats(5))])).toBe(h);
  });
});

describe('running task start times', () => {
  it('dates a task seen going busy from that update, one first seen busy from its creation', () => {
    let track = withTasksSeen({}, [task('a', 'idle', '2026-12-09T01:00:00Z', '2026-12-09T02:00:00Z'), task('b', 'working', '2026-12-09T03:00:00Z', '2026-12-09T03:30:00Z')]);
    expect(track.a).toEqual({ busy: false, since: null });
    expect(track.b).toEqual({ busy: true, since: Date.parse('2026-12-09T03:00:00Z') });
    track = withTasksSeen(track, [task('a', 'starting', '2026-12-09T01:00:00Z', '2026-12-09T04:00:00Z')]);
    expect(track.a.since).toBe(Date.parse('2026-12-09T04:00:00Z'));
    // Starting → working → waiting keeps the start.
    const same = withTasksSeen(track, [task('a', 'waiting', '2026-12-09T01:00:00Z', '2026-12-09T04:05:00Z')]);
    expect(same).toBe(track);
    track = withTasksSeen(track, [task('a', 'idle', '2026-12-09T01:00:00Z', '2026-12-09T04:10:00Z')]);
    expect(track.a).toEqual({ busy: false, since: null });
  });
});

describe('Monitor', () => {
  function setup(o: { pingFails?: boolean } = {}) {
    let t = 1000;
    const timers: { fn: () => void; ms: number }[] = [];
    const calls = { ping: 0, stats: 0 };
    const pending: ((s: CoordinatorStats) => void)[] = [];
    const m = new Monitor({
      api: {
        ping: async () => { calls.ping++; t += 42; if (o.pingFails) throw new Error('down'); return { serverTime: '' }; },
        stats: () => { calls.stats++; return new Promise<CoordinatorStats>(r => pending.push(r)); },
      },
      clock: () => t,
      setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
      clearTimer: () => {},
    });
    return { m, timers, calls, pending };
  }
  const s = (costToday: number): CoordinatorStats => ({ costToday, costWeek: 1, turnsToday: 3, running: 0, queued: 0, waiting: 0 });
  const flush = () => new Promise(r => setTimeout(r, 0));

  it('pings every 30 s and fetches the stats every 60 s', () => {
    const { m, timers } = setup();
    m.start();
    expect(timers.map(x => x.ms)).toEqual([30_000, 60_000]);
  });

  it('measures the round trip on a hello and fetches the stats', async () => {
    const { m, calls, pending } = setup();
    m.onLive({ kind: 'hello', serverTime: '' });
    await flush();
    expect(m.get().rtt).toBe(42);
    expect(calls.stats).toBe(1);
    pending[0](s(0.5));
    await flush();
    expect(m.get().stats?.costToday).toBe(0.5);
  });

  it('clears the round trip when a ping fails', async () => {
    const { m } = setup({ pingFails: true });
    await m.ping();
    expect(m.get().rtt).toBeNull();
  });

  it('fetches the stats again on a finished turn, once more after one already on its way', async () => {
    const { m, calls, pending } = setup();
    const done: LiveMessage = { kind: 'task_event', taskId: 'x', threadId: 't', event: { seq: 1, at: '', body: { type: 'turn_done', result: '', isError: false, costUsd: 0.01, durationMs: 1 } } };
    m.onLive(done);
    m.onLive(done);
    m.onLive(done);
    expect(calls.stats).toBe(1);
    pending[0](s(1));
    await flush();
    expect(calls.stats).toBe(2);
    pending[1](s(2));
    await flush();
    expect(m.get().stats?.costToday).toBe(2);
    m.onLive({ kind: 'task_delta', taskId: 'x', threadId: 't', text: 'hi' });
    expect(calls.stats).toBe(2);
  });

  it('tells its listeners when the history changes, not when nothing does', () => {
    const { m } = setup();
    let heard = 0;
    m.subscribe(() => heard++);
    const ms = [machine('pc', 'a', stats(5))];
    m.onMachines(ms);
    m.onMachines(ms);
    expect(heard).toBe(1);
    expect(m.get().history.pc).toHaveLength(1);
  });
});
