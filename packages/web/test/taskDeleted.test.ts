import { describe, expect, it } from 'vitest';
import type { ApprovalInfo, StoredEvent, TaskInfo, ThreadEventBody, ThreadInfo } from '@switchboard/protocol';
import { ApiError, type Api } from '../src/api.ts';
import { routerMarkdown } from '../src/exportThread.ts';
import { emptyLog } from '../src/logs.ts';
import {
  applyLive, draftKey, initialState, Store, withDraft, withoutTask, withPendingApprovals, withTaskDeleteUndone, withTaskList, withTasks, withThreadPage,
  withThreads, type AppState,
} from '../src/store.ts';
import { Sync } from '../src/sync.ts';
import { taskDeleteQuestion, TASK_DELETING_TEXT } from '../src/taskMenu.ts';
import { threadEntries, threadRows } from '../src/transcript.ts';

// Deleting one task from a thread (DELETE /api/tasks/:id): the thread records task_deleted, which every client applies.

const at = (s: number) => `2026-12-10T00:00:${String(s).padStart(2, '0')}.000Z`;
const thread = (id: string): ThreadInfo => ({
  id, title: id, createdAt: at(0), updatedAt: at(0), lastSeq: 0, routerState: 'none', routerDetail: null, routerQueued: 0,
  pinned: false, group: null, archivedAt: null, workStatus: 'active', nextStep: null, reviewOn: null, taskModel: null, taskEffort: null,
});
const task = (id: string, threadId = 'a', created = 0, extra: Partial<TaskInfo> = {}): TaskInfo => ({
  id, threadId, machine: 'pc', project: 'demo', title: id, mode: 'auto', model: null, effort: null, state: 'idle', detail: null,
  sessionId: null, procId: null, pausedUntil: null, lastAction: null, costUsd: 0, source: 'user', parentTaskId: null, commandsVersion: 0,
  createdAt: at(created), updatedAt: at(created), lastSeq: 0, ...extra,
});
const approval = (id: string, taskId: string, threadId = 'a'): ApprovalInfo => ({
  id, taskId, threadId, requestId: id, kind: 'permission', toolName: 'Bash', input: {}, summary: '', reason: null,
  state: 'pending', note: null, createdAt: at(0), decidedAt: null,
});
const created = (taskId: string): ThreadEventBody => ({ type: 'task_created', taskId, machine: 'pc', project: 'demo', title: taskId, source: 'router' });
const deleted = (taskId: string): ThreadEventBody => ({ type: 'task_deleted', taskId, title: taskId });
const ev = (bodies: ThreadEventBody[]): StoredEvent<ThreadEventBody>[] => bodies.map((body, i) => ({ seq: i + 1, at: at(i + 1), body }));

/** Thread a with tasks k1 and k2 (k1 with an approval, a log, a draft and chips), and thread b with k3. */
function loaded(): AppState {
  let s: AppState = withTasks(withThreads(initialState(), [thread('a'), thread('b')]), [task('k1'), task('k2'), task('k3', 'b')]);
  s = { ...s, approvals: { p1: approval('p1', 'k1'), p3: approval('p3', 'k3', 'b') }, taskLogs: { k1: emptyLog(), k3: emptyLog() } };
  s = withDraft(withDraft(s, draftKey('task', 'k1'), 'half a thought'), draftKey('task', 'k2'), 'kept');
  return { ...s, chips: { [draftKey('task', 'k1')]: [] } };
}

describe('a deleted task in the app state', () => {
  it('drops the task, its approvals, log, draft and chips on the thread\'s task_deleted, and keeps the rest', () => {
    const r = applyLive(loaded(), { kind: 'thread_event', threadId: 'a', event: { seq: 1, at: at(1), body: deleted('k1') } });
    expect(Object.keys(r.state.tasks).sort()).toEqual(['k2', 'k3']);
    expect(Object.keys(r.state.approvals)).toEqual(['p3']);
    expect(Object.keys(r.state.taskLogs)).toEqual(['k3']);
    expect(r.state.drafts).toEqual({ [draftKey('task', 'k2')]: 'kept' });
    expect(r.state.chips).toEqual({});
    expect(r.state.threads.map(t => t.id)).toContain('a');
    expect(r.state.deletedTasks).toEqual(['k1']);
  });

  it('keeps a deleted task out of later lists, live messages and approvals', () => {
    let s = withoutTask(loaded(), 'k1');
    s = withTasks(s, [task('k1', 'a', 0, { updatedAt: at(9) })]);
    s = applyLive(s, { kind: 'task', task: task('k1', 'a', 0, { updatedAt: at(9) }) }).state;
    s = applyLive(s, { kind: 'approval', approval: approval('p9', 'k1') }).state;
    s = withPendingApprovals(s, [approval('p1', 'k1')]);
    expect(s.tasks.k1).toBeUndefined();
    expect(Object.values(s.approvals).filter(a => a.taskId === 'k1')).toEqual([]);
  });

  it('drops the tasks a fetched thread page deletes, opened or not', () => {
    const s = withThreadPage(loaded(), 'a', { events: ev([created('k1'), created('k2'), deleted('k2')]), lastSeq: 3 });
    expect(Object.keys(s.tasks).sort()).toEqual(['k1', 'k3']);
    expect(s.threadLogs.a.lastSeq).toBe(3);
  });

  it('brings the task back as it was when the delete fails, keeping what arrived meanwhile', () => {
    const before = loaded();
    let s = withoutTask(before, 'k1');
    s = withDraft(s, draftKey('task', 'k2'), 'typed meanwhile');
    s = withTaskDeleteUndone(s, before, 'k1');
    expect(s.tasks.k1).toEqual(before.tasks.k1);
    expect(s.approvals.p1).toEqual(before.approvals.p1);
    expect(s.taskLogs.k1).toBe(before.taskLogs.k1);
    expect(s.drafts).toEqual({ [draftKey('task', 'k1')]: 'half a thought', [draftKey('task', 'k2')]: 'typed meanwhile' });
    expect(s.deletedTasks).toEqual([]);
    // Its live messages count again.
    expect(withTasks(s, [task('k1', 'a', 0, { state: 'working', updatedAt: at(5) })]).tasks.k1.state).toBe('working');
    // Nothing to undo when it was not being deleted.
    expect(withTaskDeleteUndone(s, before, 'k1')).toBe(s);
  });

  it('drops a task the full task list no longer has, but never one newer than the list or older than a cut-off list', () => {
    let s: AppState = withTasks(initialState(), [task('old', 'a', 1), task('gone', 'a', 3), task('new', 'a', 9)]);
    // The list was made before "new" was created: only "gone" (older than the newest listed) is known to be deleted.
    s = withTaskList(s, [task('keep', 'a', 5), task('old', 'a', 1)], 1000);
    expect(Object.keys(s.tasks).sort()).toEqual(['keep', 'new', 'old']);
    expect(s.deletedTasks).toEqual(['gone']);
    // A list cut at its limit says nothing about tasks older than its oldest.
    let cut: AppState = withTasks(initialState(), [task('ancient', 'a', 1), task('gone', 'a', 4)]);
    cut = withTaskList(cut, [task('x', 'a', 6), task('y', 'a', 3)], 2);
    expect(Object.keys(cut.tasks).sort()).toEqual(['ancient', 'x', 'y']);
    // An empty list proves nothing.
    expect(withTaskList(s, [], 1000).tasks).toEqual(s.tasks);
  });
});

describe('a deleted task in the router tab', () => {
  it('keeps its row where it was started, marked deleted, and notes the delete where it happened', () => {
    const entries = threadEntries(ev([created('k1'), created('k2'), { type: 'router_text', text: 'Both started.' }, deleted('k1')]));
    expect(entries.map(e => e.kind)).toEqual(['task', 'task', 'router', 'status']);
    expect(entries.filter(e => e.kind === 'task').map(e => [e.taskId, e.deleted])).toEqual([['k1', true], ['k2', false]]);
    expect(entries[3]).toMatchObject({ text: 'Deleted the task “k1”', tone: 'muted' });
    expect(threadRows(entries)[0]).toMatchObject({ kind: 'tasks', tasks: [{ taskId: 'k1' }, { taskId: 'k2' }] });
  });

  it('says so in the exported markdown', () => {
    expect(routerMarkdown(ev([created('k1'), deleted('k1')]))).toBe('*Started task "k1" on pc · demo*\n\n*Deleted task "k1"*');
  });
});

describe('Delete task question', () => {
  it('asks to delete a resting task, and to stop and delete a running one in one step', () => {
    expect(taskDeleteQuestion({ title: 'Fix login', machine: 'mac', state: 'idle' })).toEqual({
      title: 'Delete this task?', confirm: 'Delete', stop: false,
      body: '“Fix login” and its tab and transcript leave this thread. Claude’s session file stays on the mac, so VS Code keeps its history.',
    });
    for (const state of ['starting', 'working', 'waiting'] as const) {
      expect(taskDeleteQuestion({ title: 'Fix login', machine: 'pc', state })).toMatchObject({ title: 'Stop and delete this task?', confirm: 'Stop and delete', stop: true });
    }
    expect(taskDeleteQuestion({ title: 'Fix login', machine: 'pc', state: 'working' }).body).toContain('is still running on the pc. It stops, then its tab');
    // The coordinator said it is running before this device heard so.
    expect(taskDeleteQuestion({ title: 'x', machine: 'pc', state: 'idle' }, true).stop).toBe(true);
    expect(TASK_DELETING_TEXT).toBe('This task is already being deleted');
  });
});

describe('sync: a task deleted while this device was away', () => {
  it('drops only the task when its log answers 404 on refresh, keeping its thread', async () => {
    const t = task('k1');
    const missing = () => Promise.reject(new ApiError(404, 'not_found', 'there is no such task'));
    const api = {
      machines: async () => [], threads: async () => [thread('a')], pendingApprovals: async () => [], usage: async () => ({ limits: [], readAt: null }), groups: async () => [],
      settings: async () => ({}), tasks: async () => [t], task: async () => t,
      taskEvents: async () => ({ events: [], lastSeq: 0 }),
    } as unknown as Api;
    const store = new Store(initialState());
    const sync = new Sync({ api, store });
    await sync.openTask('k1');
    Object.assign(api, { tasks: async () => [], task: missing, taskEvents: missing });
    await expect(sync.refresh()).resolves.toBeUndefined();
    expect(store.get().threads.map(th => th.id)).toEqual(['a']);
    expect(store.get().tasks).toEqual({});
    expect(store.get().taskLogs).toEqual({});
    expect(store.get().deletedTasks).toEqual(['k1']);
  });
});
