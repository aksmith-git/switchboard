import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { CoordinatorStats } from '@switchboard/protocol';
import { buildApi } from '../src/api/server.ts';
import { localDayStart, localWeekStart } from '../src/stats.ts';
import { openDb } from '../src/store/db.ts';
import { Store, taskStream } from '../src/store/store.ts';
import { startCoordinator, stateOf, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

describe('local day and week', () => {
  it('starts the day at local midnight', () => {
    const d = localDayStart(new Date(2026, 11, 9, 15, 30, 12));
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 11, 9, 0, 0]);
  });

  it('starts the week on Monday at local midnight', () => {
    // 2026-12-09 is a Wednesday; 2026-12-13 a Sunday; 2026-12-07 a Monday.
    for (const day of [7, 9, 13]) {
      const w = localWeekStart(new Date(2026, 11, day, 23, 59));
      expect([w.getMonth(), w.getDate(), w.getHours(), w.getDay()], String(day)).toEqual([11, 7, 0, 1]);
    }
    const w = localWeekStart(new Date(2026, 11, 14, 0, 0, 1));
    expect([w.getDate(), w.getDay()]).toEqual([14, 1]);
    // Across a month and a year.
    const jan = localWeekStart(new Date(2027, 0, 2, 12));
    expect([jan.getFullYear(), jan.getMonth(), jan.getDate()]).toEqual([2026, 11, 28]);
  });
});

describe('Store.stats', () => {
  it('sums task turn costs since the day and week starts from the cost ledger, and counts the tasks by state', () => {
    let now = Date.parse('2026-12-01T10:00:00.000Z');
    const store = new Store(openDb(':memory:'), () => now);
    const thread = store.createThread('t');
    const add = (state: Parameters<Store['insertTask']>[0]['state']) =>
      store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: state, mode: 'auto', model: null, state, source: 'user' });
    const task = add('working');
    for (const s of ['starting', 'queued', 'held', 'held', 'waiting', 'idle', 'stopped'] as const) add(s);
    const turn = (at: string, costUsd: number) => { now = Date.parse(at); store.recordTurnCost(task.id, costUsd); };
    turn('2026-12-01T10:00:00.000Z', 1);      // last week
    turn('2026-12-08T10:00:00.000Z', 0.25);   // this week
    turn('2026-12-09T01:00:00.000Z', 0.125);  // today
    turn('2026-12-09T02:00:00.000Z', 0.0625);
    // Events are not the ledger: a turn_done event alone counts for nothing.
    store.db.prepare('insert into events (stream, seq, at, body) values (?, 99, ?, ?)')
      .run(taskStream(task.id), '2026-12-09T03:00:00.000Z', JSON.stringify({ type: 'turn_done', costUsd: 5 }));
    expect(store.stats('2026-12-09T00:00:00.000Z', '2026-12-07T00:00:00.000Z')).toEqual({
      costToday: 0.1875, costWeek: 0.4375, turnsToday: 2, running: 2, queued: 3, waiting: 1,
    });
    // Deleting the thread (its tasks and events) keeps what was spent.
    store.deleteThread(thread.id);
    expect(store.stats('2026-12-09T00:00:00.000Z', '2026-12-07T00:00:00.000Z')).toEqual({
      costToday: 0.1875, costWeek: 0.4375, turnsToday: 2, running: 0, queued: 0, waiting: 0,
    });
    expect(new Store(openDb(':memory:')).stats('2026-12-09T00:00:00.000Z', '2026-12-07T00:00:00.000Z')).toEqual({
      costToday: 0, costWeek: 0, turnsToday: 0, running: 0, queued: 0, waiting: 0,
    });
  });
});

describe('GET /api/ping and /api/stats', () => {
  let runner: TestRunner | null = null;
  let c: TestCoordinator | null = null;
  let app: FastifyInstance | null = null;
  afterEach(async () => {
    await app?.close();
    await c?.close();
    await runner?.stop();
  });

  const get = async (url: string) => {
    const res = await app!.inject({ method: 'GET', url, headers: { 'tailscale-user-login': 'user@example.com' } });
    return { status: res.statusCode, body: JSON.parse(res.body) as Record<string, unknown> };
  };

  it('answers the server time, and the stats with today\'s turns', async () => {
    runner = await startTestRunner('pc');
    c = await startCoordinator([runner]);
    app = await buildApi(c, { allowedLogins: ['user@example.com'], vapidPublicKey: null });
    const before = Date.now();
    const ping = await get('/api/ping');
    expect(ping.status).toBe(200);
    expect(Object.keys(ping.body)).toEqual(['serverTime']);
    expect(Date.parse(ping.body.serverTime as string)).toBeGreaterThanOrEqual(before - 1000);
    expect((await get('/api/stats')).body).toEqual({ costToday: 0, costWeek: 0, turnsToday: 0, running: 0, queued: 0, waiting: 0 });
    const thread = c.store.createThread('t');
    const task = await c.tasks.create({ threadId: thread.id, machine: 'pc', project: 'demo', prompt: 'hi', mode: 'auto', ifOffline: 'refuse', source: 'user' });
    await waitUntil(() => stateOf(c!, task.id) === 'idle');
    const stats = (await get('/api/stats')).body as unknown as CoordinatorStats;
    expect(stats).toEqual({ costToday: 0.01, costWeek: 0.01, turnsToday: 1, running: 0, queued: 0, waiting: 0 });
    expect((await app.inject({ method: 'GET', url: '/api/stats' })).statusCode).toBe(401);
    // Deleting the thread keeps today's spend.
    await c.threads.delete(thread.id, false);
    expect((await get('/api/stats')).body).toEqual(stats);
  });
});
