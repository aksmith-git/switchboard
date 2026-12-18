import { describe, expect, it } from 'vitest';
import type { ApprovalInfo, StoredEvent, TaskEventBody, TaskInfo, ThreadEventBody, ThreadInfo } from '@switchboard/protocol';
import { ApiError, type Api } from '../src/api.ts';
import { initialState, Store } from '../src/store.ts';
import { Sync } from '../src/sync.ts';

const at = '2026-12-08T00:00:00.000Z';
const thread: ThreadInfo = { id: 'th1', title: 'T', createdAt: at, updatedAt: at, lastSeq: 0, routerState: 'none', routerDetail: null, routerQueued: 0, pinned: false, group: null, archivedAt: null, workStatus: 'active', nextStep: null, reviewOn: null, taskModel: null, taskEffort: null };
const task: TaskInfo = {
  id: 'k1', threadId: 'th1', machine: 'pc', project: 'demo', title: 't', mode: 'auto', model: null, effort: null, state: 'idle', detail: null,
  sessionId: null, procId: null, pausedUntil: null, lastAction: null, costUsd: 0, source: 'user', parentTaskId: null, commandsVersion: 0,
  createdAt: at, updatedAt: at, lastSeq: 0,
};
const notice = (seq: number) => ({ seq, at, body: { type: 'notice' as const, text: `n${seq}` } });

/** A fake API holding a thread log and a task log; it records every call. */
function fakeApi(threadEvents: StoredEvent<ThreadEventBody>[], taskEvents: StoredEvent<TaskEventBody>[], pageSize = 500) {
  const calls: string[] = [];
  const page = <T>(all: StoredEvent<T>[], after: number) => ({ events: all.filter(e => e.seq > after).slice(0, pageSize), lastSeq: all.length });
  const api = {
    machines: async () => { calls.push('machines'); return []; },
    threads: async () => { calls.push('threads'); return [thread]; },
    pendingApprovals: async () => { calls.push('approvals'); return []; },
    usage: async () => { calls.push('usage'); return { limits: [], readAt: null }; },
    groups: async () => { calls.push('groups'); return []; },
    settings: async () => { calls.push('settings'); return { usageAlerts: true, notifyTurnDone: false }; },
    thread: async (id: string) => { calls.push(`thread ${id}`); return { thread, tasks: [task] }; },
    task: async (id: string) => { calls.push(`task ${id}`); return task; },
    tasks: async () => { calls.push('tasks'); return [task]; },
    threadEvents: async (id: string, after: number) => { calls.push(`thread-events ${id} ${after}`); return page(threadEvents, after); },
    taskEvents: async (id: string, after: number) => { calls.push(`task-events ${id} ${after}`); return page(taskEvents, after); },
  } as unknown as Api;
  return { api, calls };
}

describe('sync', () => {
  it('opens a thread: its info and tasks, then every page of its events', async () => {
    const { api, calls } = fakeApi([notice(1), notice(2), notice(3)], [], 2);
    const store = new Store(initialState());
    await new Sync({ api, store }).openThread('th1');
    expect(calls).toEqual(['thread th1', 'thread-events th1 0', 'thread-events th1 2']);
    expect(store.get().threadLogs.th1).toMatchObject({ lastSeq: 3, loaded: true });
    expect(store.get().tasks.k1.id).toBe('k1');
  });

  it('drops a thread and its tasks on thread_deleted (plan 7)', async () => {
    const { api } = fakeApi([notice(1)], []);
    const store = new Store(initialState());
    const sync = new Sync({ api, store });
    await sync.openThread('th1');
    sync.onLive({ kind: 'thread_deleted', threadId: 'th1' });
    expect(store.get().threads).toEqual([]);
    expect(store.get().tasks).toEqual({});
    expect(store.get().threadLogs).toEqual({});
  });

  it('on hello refreshes everything and catches each opened log up from its last seq', async () => {
    const threadEvents = [notice(1)];
    const taskEvents = [notice(1), notice(2)];
    const { api, calls } = fakeApi(threadEvents, taskEvents);
    const store = new Store(initialState());
    const sync = new Sync({ api, store });
    await sync.openThread('th1');
    await sync.openTask('k1');
    threadEvents.push(notice(2));
    taskEvents.push(notice(3));
    calls.length = 0;
    await sync.refresh();
    expect(calls).toEqual(expect.arrayContaining(['machines', 'threads', 'approvals', 'usage', 'settings', 'groups', 'thread-events th1 1', 'task k1', 'task-events k1 2']));
    expect([store.get().threadLogs.th1.lastSeq, store.get().taskLogs.k1.lastSeq]).toEqual([2, 3]);
  });

  it('when the live connection drops before any hello, loads what the API has once (offline: the saved copy)', async () => {
    const { api, calls } = fakeApi([], []);
    const store = new Store(initialState());
    const sync = new Sync({ api, store });
    await sync.onDisconnected();
    await sync.onDisconnected();
    expect(calls.filter(c => c === 'machines')).toHaveLength(1);
    expect(store.get().threads.map(t => t.id)).toEqual(['th1']);
  });

  it('does not refresh on a drop after a hello: the next hello does', async () => {
    const { api, calls } = fakeApi([], []);
    const sync = new Sync({ api, store: new Store(initialState()) });
    sync.onLive({ kind: 'hello', serverTime: at });
    await new Promise(r => setTimeout(r, 0));
    calls.length = 0;
    await sync.onDisconnected();
    expect(calls).toEqual([]);
  });

  it('fetches after a gap, and fetches once more when a gap arrives during a fetch', async () => {
    const taskEvents = [notice(1)];
    const { api, calls } = fakeApi([], taskEvents);
    const store = new Store(initialState());
    const sync = new Sync({ api, store });
    await sync.openTask('k1');
    calls.length = 0;
    taskEvents.push(notice(2), notice(3));
    sync.onLive({ kind: 'task_event', taskId: 'k1', threadId: 'th1', event: notice(3) });
    taskEvents.push(notice(4));
    sync.onLive({ kind: 'task_event', taskId: 'k1', threadId: 'th1', event: notice(4) });
    await new Promise(r => setTimeout(r, 10));
    expect(calls.filter(c => c.startsWith('task-events'))).toEqual(['task-events k1 1', 'task-events k1 3']);
    expect(store.get().taskLogs.k1.lastSeq).toBe(4);
  });

  it('fetches once more when a live event arrives while a log\'s first page is on its way', async () => {
    // The page was read before the event happened, and the log is not in the store yet, so the event alone is lost:
    // a task that then waits for an approval would show neither the tool call nor the card.
    for (const kind of ['task', 'thread'] as const) {
      const events = [notice(1)];
      const { api, calls } = fakeApi(kind === 'thread' ? events : [], kind === 'task' ? events : []);
      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      const key = kind === 'task' ? 'taskEvents' : 'threadEvents';
      const pageOf = api[key] as (id: string, after: number) => Promise<unknown>;
      (api as unknown as Record<string, typeof pageOf>)[key] = async (id: string, after: number) => {
        const page = await pageOf(id, after);
        if (after === 0) await gate;
        return page;
      };
      const store = new Store(initialState());
      const sync = new Sync({ api, store });
      const opening = kind === 'task' ? sync.openTask('k1') : sync.openThread('th1');
      await new Promise(r => setTimeout(r, 0));
      events.push(notice(2));
      sync.onLive(kind === 'task' ? { kind: 'task_event', taskId: 'k1', threadId: 'th1', event: notice(2) } : { kind: 'thread_event', threadId: 'th1', event: notice(2) });
      release();
      await opening;
      await new Promise(r => setTimeout(r, 10));
      const log = kind === 'task' ? store.get().taskLogs.k1 : store.get().threadLogs.th1;
      expect(log.lastSeq, kind).toBe(2);
      expect(calls.filter(c => c.startsWith(`${kind}-events`)), kind).toEqual([`${kind}-events ${kind === 'task' ? 'k1' : 'th1'} 0`, `${kind}-events ${kind === 'task' ? 'k1' : 'th1'} 1`]);
    }
  });

  it('applies a live event that is next without fetching', async () => {
    const { api, calls } = fakeApi([], [notice(1)]);
    const store = new Store(initialState());
    const sync = new Sync({ api, store });
    await sync.openTask('k1');
    calls.length = 0;
    sync.onLive({ kind: 'task_event', taskId: 'k1', threadId: 'th1', event: notice(2) });
    expect(calls).toEqual([]);
    expect(store.get().taskLogs.k1.lastSeq).toBe(2);
  });
});

describe('sync: a log whose thread or task was deleted while this device was away', () => {
  it('drops a thread log and a task log that answer 404 on refresh, without failing it', async () => {
    const { api } = fakeApi([notice(1)], [notice(1)]);
    const store = new Store(initialState());
    const sync = new Sync({ api, store });
    await sync.openThread('th1');
    await sync.openTask('k1');
    // The thread was deleted elsewhere; this device missed thread_deleted, and the list is fetched before the catch-up.
    const missing = () => Promise.reject(new ApiError(404, 'not_found', 'there is no such thread'));
    Object.assign(api, { threads: async () => [], tasks: async () => [], threadEvents: missing, task: missing, taskEvents: missing });
    await expect(sync.refresh()).resolves.toBeUndefined();
    expect(store.get().threadLogs).toEqual({});
    expect(store.get().taskLogs).toEqual({});
    expect(store.get().tasks).toEqual({});
  });

  it('drops a log that 404s even while the thread list still has it', async () => {
    const { api } = fakeApi([notice(1)], [notice(1)]);
    const store = new Store(initialState());
    const sync = new Sync({ api, store });
    await sync.openThread('th1');
    await sync.openTask('k1');
    const missing = () => Promise.reject(new ApiError(404, 'not_found', 'gone'));
    Object.assign(api, { threadEvents: missing, task: missing });
    await expect(sync.refresh()).resolves.toBeUndefined();
    expect(store.get().threads).toEqual([]);
    expect(store.get().threadLogs).toEqual({});
    expect(store.get().taskLogs).toEqual({});
    expect(store.get().tasks).toEqual({});
  });

  it('still fails the refresh on other errors', async () => {
    const { api } = fakeApi([notice(1)], []);
    const store = new Store(initialState());
    const sync = new Sync({ api, store });
    await sync.openThread('th1');
    Object.assign(api, { threadEvents: () => Promise.reject(new ApiError(500, 'internal', 'boom')) });
    await expect(sync.refresh()).rejects.toMatchObject({ status: 500 });
  });
});

describe('sync: a hello while a log is opening', () => {
  it('fetches that log again after its first page, so events from before the hello are not missed', async () => {
    const taskEvents = [notice(1)];
    const { api, calls } = fakeApi([], taskEvents);
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const pageOf = api.taskEvents;
    (api as { taskEvents: typeof pageOf }).taskEvents = async (id, after) => {
      const page = await pageOf(id, after);
      if (after === 0) await gate;
      return page;
    };
    const store = new Store(initialState());
    const sync = new Sync({ api, store });
    const opening = sync.openTask('k1');
    await new Promise(r => setTimeout(r, 0));
    // The turn finishes, then the live connection says hello: nothing more will come live for this task.
    taskEvents.push(notice(2), notice(3));
    const refreshing = sync.refresh();
    // The first page lands only after the refresh has looked at which logs are open.
    await new Promise(r => setTimeout(r, 0));
    release();
    await Promise.all([opening, refreshing]);
    expect(store.get().taskLogs.k1.lastSeq).toBe(3);
    expect(calls.filter(c => c.startsWith('task-events'))).toEqual(['task-events k1 0', 'task-events k1 1']);
  });
});

describe('sync: every task, for the tree', () => {
  it('loads every task on refresh', async () => {
    const { api, calls } = fakeApi([], []);
    const store = new Store(initialState());
    await new Sync({ api, store }).refresh();
    expect(calls).toContain('tasks');
    expect(Object.keys(store.get().tasks)).toEqual(['k1']);
  });

  it('carries on without them when the coordinator has no /api/tasks yet (404)', async () => {
    const { api } = fakeApi([], []);
    (api as { tasks: () => Promise<TaskInfo[]> }).tasks = async () => { throw new ApiError(404, 'not_found', 'Not found'); };
    const store = new Store(initialState());
    await new Sync({ api, store }).refresh();
    expect(store.get().threads.map(t => t.id)).toEqual(['th1']);
    expect(store.get().settings).not.toBeNull();
  });

  it('applies the rest before it reports another failure', async () => {
    const { api } = fakeApi([], []);
    (api as { tasks: () => Promise<TaskInfo[]> }).tasks = async () => { throw new TypeError('Failed to fetch'); };
    const store = new Store(initialState());
    await expect(new Sync({ api, store }).refresh()).rejects.toThrow('Failed to fetch');
    expect(store.get().settings).not.toBeNull();
  });

  it('keeps an approval that arrives live while the pending list is on its way', async () => {
    const { api } = fakeApi([], []);
    let answer!: (list: ApprovalInfo[]) => void;
    (api as { pendingApprovals: () => Promise<ApprovalInfo[]> }).pendingApprovals = () => new Promise(r => { answer = r; });
    const store = new Store(initialState());
    const sync = new Sync({ api, store });
    const refreshed = sync.refresh();
    await new Promise(r => setTimeout(r, 0));
    const fresh: ApprovalInfo = {
      id: 'a1', taskId: 'k1', threadId: 'th1', requestId: 'r1', kind: 'permission', toolName: 'Bash', input: {}, summary: '', reason: null,
      state: 'pending', note: null, createdAt: at, decidedAt: null,
    };
    sync.onLive({ kind: 'approval', approval: fresh });
    answer([]);
    await refreshed;
    expect(store.get().approvals.a1?.state).toBe('pending');
    // The next refresh starts afresh: a list without it then means it was decided or cancelled elsewhere.
    (api as { pendingApprovals: () => Promise<ApprovalInfo[]> }).pendingApprovals = async () => [];
    await sync.refresh();
    expect(store.get().approvals.a1).toBeUndefined();
  });

  it('still catches the opened logs up when /api/tasks fails, then reports the failure', async () => {
    const threadEvents = [notice(1)];
    const taskEvents = [notice(1)];
    const { api, calls } = fakeApi(threadEvents, taskEvents);
    const store = new Store(initialState());
    const sync = new Sync({ api, store });
    await sync.openThread('th1');
    await sync.openTask('k1');
    threadEvents.push(notice(2));
    taskEvents.push(notice(2));
    (api as { tasks: () => Promise<TaskInfo[]> }).tasks = async () => { throw new TypeError('Failed to fetch'); };
    calls.length = 0;
    await expect(sync.refresh()).rejects.toThrow('Failed to fetch');
    expect(calls).toEqual(expect.arrayContaining(['thread-events th1 1', 'task k1', 'task-events k1 1']));
    expect([store.get().threadLogs.th1.lastSeq, store.get().taskLogs.k1.lastSeq]).toEqual([2, 2]);
  });
});
