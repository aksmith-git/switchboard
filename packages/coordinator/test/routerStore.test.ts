import { describe, expect, it } from 'vitest';
import { openDb } from '../src/store/db.ts';
import { Store, type QueuedMessage } from '../src/store/store.ts';

const msg = (text: string): QueuedMessage => ({ text, kind: 'user', allowBypass: false, forcedMachine: null });

describe('Store: routers', () => {
  it('reports no router for a new thread', () => {
    const store = new Store(openDb(':memory:'));
    const t = store.createThread('A');
    expect(store.getRouter(t.id)).toBeNull();
    expect(store.getThread(t.id)).toMatchObject({ routerState: 'none', routerDetail: null, routerQueued: 0 });
  });

  it('creates the row on first update and keeps the queue as JSON', () => {
    const store = new Store(openDb(':memory:'));
    const t = store.createThread('A');
    const r = store.updateRouter(t.id, { state: 'working', machine: 'mac', queue: [msg('one'), msg('two')] });
    expect(r).toMatchObject({ threadId: t.id, state: 'working', machine: 'mac', sessionId: null, procLastSeq: 0, costUsd: 0 });
    expect(r.queue.map(q => q.text)).toEqual(['one', 'two']);
    expect(store.getThread(t.id)).toMatchObject({ routerState: 'working', routerQueued: 2 });
    store.updateRouter(t.id, { queue: [], detail: 'resting' });
    expect(store.getThread(t.id)).toMatchObject({ routerState: 'working', routerDetail: 'resting', routerQueued: 0 });
  });

  it('does not count held notices as queued, nor let them keep a thread from auto-archiving', () => {
    const store = new Store(openDb(':memory:'));
    const t = store.createThread('A');
    const held: QueuedMessage = { ...msg('note'), kind: 'notice', hold: true };
    store.updateRouter(t.id, { state: 'asleep', queue: [held, held] });
    expect(store.getThread(t.id)).toMatchObject({ routerQueued: 0 });
    const later = new Date(Date.now() + 60_000).toISOString();
    expect(store.archivableThreads(later)).toEqual([t.id]);
    store.updateRouter(t.id, { queue: [held, msg('real')] });
    expect(store.getThread(t.id)).toMatchObject({ routerQueued: 1 });
    expect(store.archivableThreads(later)).toEqual([]);
  });

  it('finds a router by its token hash and lists routers by state', () => {
    const store = new Store(openDb(':memory:'));
    const a = store.createThread('A');
    const b = store.createThread('B');
    store.updateRouter(a.id, { state: 'idle', tokenHash: 'h1' });
    store.updateRouter(b.id, { state: 'asleep', tokenHash: 'h2' });
    expect(store.routerByTokenHash('h2')?.threadId).toBe(b.id);
    expect(store.routerByTokenHash('nope')).toBeNull();
    expect(store.listRouters(['idle', 'working']).map(r => r.threadId)).toEqual([a.id]);
    expect(() => store.updateRouter(a.id, { threadId: 'x' } as never)).toThrow('not a router column');
  });

  it('renames a thread', () => {
    const store = new Store(openDb(':memory:'));
    const t = store.createThread('New thread');
    store.renameThread(t.id, 'Fix the order total');
    expect(store.getThread(t.id)!.title).toBe('Fix the order total');
    store.db.prepare('update threads set updated_at = ? where id = ?').run('2020-01-01T00:00:00.000Z', t.id);
    store.renameThread(t.id, 'Without touching', false);
    expect(store.getThread(t.id)).toMatchObject({ title: 'Without touching', updatedAt: '2020-01-01T00:00:00.000Z' });
  });
});
