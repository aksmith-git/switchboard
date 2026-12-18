import { describe, expect, it } from 'vitest';
import type { ApprovalInfo, TaskInfo, ThreadInfo } from '@switchboard/protocol';
import {
  applyLive, draftKey, initialState, Store, withChips, withDraft, withPendingApprovals, withTaskPage, withTasks, withPositions, withThreadPage, withThreads,
} from '../src/store.ts';
import type { Chip } from '../src/attachments.ts';

const at = (s: number) => `2026-12-08T00:00:${String(s).padStart(2, '0')}.000Z`;
const thread = (id: string, s: number, extra: Partial<ThreadInfo> = {}): ThreadInfo => ({
  id, title: id, createdAt: at(0), updatedAt: at(s), lastSeq: 0, routerState: 'none', routerDetail: null, routerQueued: 0, pinned: false, group: null, archivedAt: null, workStatus: 'active', nextStep: null, reviewOn: null, taskModel: null, taskEffort: null, ...extra,
});
const task = (id: string, extra: Partial<TaskInfo> = {}): TaskInfo => ({
  id, threadId: 'th1', machine: 'pc', project: 'demo', title: 't', mode: 'auto', model: null, effort: null, state: 'working', detail: null,
  sessionId: null, procId: null, pausedUntil: null, lastAction: null, costUsd: 0, source: 'user', parentTaskId: null, commandsVersion: 0,
  createdAt: at(0), updatedAt: at(0), lastSeq: 0, ...extra,
});
const approval = (id: string, state: ApprovalInfo['state'] = 'pending'): ApprovalInfo => ({
  id, taskId: 'k1', threadId: 'th1', requestId: id, kind: 'permission', toolName: 'Bash', input: {}, summary: '', reason: null,
  state, note: null, createdAt: at(0), decidedAt: null,
});

describe('app state', () => {
  it('takes the groups from a live message, and shows a new order of threads at once without moving them in the list', () => {
    let s = applyLive(initialState(), { kind: 'groups', groups: [{ name: 'Work', position: 0 }, { name: 'Home', position: 1 }] }).state;
    expect(s.groups.map(g => g.name)).toEqual(['Work', 'Home']);
    s = withThreads(s, [thread('a', 3), thread('b', 2), thread('c', 1)]);
    s = withPositions(s, ['c', 'a', 'nope']);
    expect(s.threads.map(t => [t.id, t.position ?? null])).toEqual([['a', 2], ['b', null], ['c', 1]]);
  });

  it('keeps threads in order of activity, and moves a thread up when an event arrives', () => {
    let s = withThreads(initialState(), [thread('a', 1), thread('b', 2)]);
    expect(s.threads.map(t => t.id)).toEqual(['b', 'a']);
    s = applyLive(s, { kind: 'thread_event', threadId: 'a', event: { seq: 1, at: at(5), body: { type: 'notice', text: 'x' } } }).state;
    expect(s.threads.map(t => [t.id, t.lastSeq])).toEqual([['a', 1], ['b', 0]]);
  });

  it('asks for the thread list when an event comes for a thread it does not know', () => {
    const r = applyLive(initialState(), { kind: 'thread_event', threadId: 'new', event: { seq: 1, at: at(1), body: { type: 'notice', text: 'x' } } });
    expect(r.gaps).toEqual([{ kind: 'threads' }]);
  });

  it('applies events to opened logs only, and reports gaps', () => {
    let s = withTaskPage(initialState(), 'k1', { events: [], lastSeq: 0 });
    const ev = (seq: number) => ({ kind: 'task_event' as const, taskId: 'k1', threadId: 'th1', event: { seq, at: at(seq), body: { type: 'notice' as const, text: `${seq}` } } });
    s = applyLive(s, ev(1)).state;
    expect(s.taskLogs.k1.lastSeq).toBe(1);
    expect(applyLive(s, ev(3)).gaps).toEqual([{ kind: 'task', id: 'k1' }]);
    expect(applyLive(s, { ...ev(1), taskId: 'other' }).state).toBe(s);
  });

  it('streams deltas into opened logs and drops the stream when the task or router goes quiet', () => {
    let s = withThreadPage(withTaskPage(withThreads(initialState(), [thread('th1', 1)]), 'k1', { events: [], lastSeq: 0 }), 'th1', { events: [], lastSeq: 0 });
    s = applyLive(s, { kind: 'task_delta', taskId: 'k1', threadId: 'th1', text: 'Hi' }).state;
    s = applyLive(s, { kind: 'thread_delta', threadId: 'th1', text: 'Ok' }).state;
    expect([s.taskLogs.k1.stream, s.threadLogs.th1.stream]).toEqual(['Hi', 'Ok']);
    s = applyLive(s, { kind: 'task', task: task('k1', { state: 'stopped' }) }).state;
    s = applyLive(s, { kind: 'thread', thread: thread('th1', 2, { routerState: 'idle' }) }).state;
    expect([s.taskLogs.k1.stream, s.threadLogs.th1.stream]).toEqual(['', '']);
    expect(s.tasks.k1.state).toBe('stopped');
  });

  it('replaces the pending approvals with the coordinator\'s list, keeping decided ones', () => {
    let s = applyLive(initialState(), { kind: 'approval', approval: approval('old') }).state;
    s = applyLive(s, { kind: 'approval', approval: approval('done', 'allowed') }).state;
    s = withPendingApprovals(s, [approval('new')]);
    expect(Object.keys(s.approvals).sort()).toEqual(['done', 'new']);
    // A list fetched before a decision arrives late: a decided approval never goes back to pending.
    s = withPendingApprovals(s, [approval('new'), approval('done')]);
    expect(s.approvals.done.state).toBe('allowed');
  });

  it('keeps an approval that arrived live while the list was on its way', () => {
    let s = applyLive(initialState(), { kind: 'approval', approval: approval('gone') }).state;
    s = applyLive(s, { kind: 'approval', approval: approval('fresh') }).state;
    s = withPendingApprovals(s, [], new Set(['fresh']));
    expect(Object.keys(s.approvals)).toEqual(['fresh']);
  });

  it('keeps machines sorted and updates usage and tasks', () => {
    const m = (name: string) => ({ name, state: 'online' as const, detail: null, hostname: null, os: null, runnerVersion: null, claudeVersion: null, projects: [], busy: 0, routerCapable: false, lastSeen: null, projectDetails: [], stats: null });
    let s = applyLive(initialState(), { kind: 'machine', machine: m('pc') }).state;
    s = applyLive(s, { kind: 'machine', machine: m('mac') }).state;
    expect(s.machines.map(x => x.name)).toEqual(['mac', 'pc']);
    s = applyLive(s, { kind: 'usage', usage: { limits: [], readAt: at(1), machine: 'pc' } }).state;
    s = applyLive(s, { kind: 'usage', usage: { limits: [], readAt: at(2), machine: 'mac' } }).state;
    s = applyLive(s, { kind: 'usage', usage: { limits: [], readAt: at(3), machine: 'pc' } }).state;
    expect(s.usage.map(u => [u.machine, u.readAt])).toEqual([['mac', at(2)], ['pc', at(3)]]);
    expect(withTasks(s, [task('k2')]).tasks.k2.id).toBe('k2');
  });

  it('never lets an older copy of a task replace a newer one (a list that raced a live update)', () => {
    let s = applyLive(initialState(), { kind: 'task', task: task('k1', { state: 'waiting', updatedAt: at(5) }) }).state;
    s = withTasks(s, [task('k1', { state: 'starting', updatedAt: at(3) }), task('k2', { updatedAt: at(1) })]);
    expect(s.tasks.k1.state).toBe('waiting');
    expect(s.tasks.k2.id).toBe('k2');
    s = withTasks(s, [task('k1', { state: 'idle', updatedAt: at(5) })]);
    expect(s.tasks.k1.state).toBe('idle');
    s = withTasks(s, [task('k1', { state: 'working', updatedAt: at(6) })]);
    expect(s.tasks.k1.state).toBe('working');
  });

  it('keeps drafts per thread and task and forgets empty ones', () => {
    let s = withDraft(initialState(), draftKey('task', 'k1'), 'half');
    expect(s.drafts).toEqual({ 'task:k1': 'half' });
    expect(withDraft(s, 'task:k1', 'half')).toBe(s);
    s = withDraft(s, 'task:k1', '');
    expect(s.drafts).toEqual({});
  });

  it('keeps attachment chips per draft key, and forgets empty lists', () => {
    const chip = (key: string): Chip => ({ key, name: key, size: 1, mime: 'text/plain', state: 'uploading', progress: 0 });
    let s = withChips(initialState(), 'task:k1', c => [...c, chip('a')]);
    s = withChips(s, 'task:k1', c => [...c, chip('b')]);
    s = withChips(s, 'thread:th1', c => [...c, chip('c')]);
    expect(Object.fromEntries(Object.entries(s.chips).map(([k, l]) => [k, l.map(c => c.key)]))).toEqual({ 'task:k1': ['a', 'b'], 'thread:th1': ['c'] });
    s = withChips(s, 'task:k1', c => c.map(x => (x.key === 'a' ? { ...x, state: 'done', progress: 1, id: 'up_aaaaaaaaaaaaaaaa' } : x)));
    expect(s.chips['task:k1'][0]).toMatchObject({ state: 'done', id: 'up_aaaaaaaaaaaaaaaa' });
    s = withChips(s, 'task:k1', c => c.filter(x => x.key !== 'a'));
    expect(s.chips['task:k1'].map(c => c.key)).toEqual(['b']);
    s = withChips(s, 'task:k1', () => []);
    expect(Object.keys(s.chips)).toEqual(['thread:th1']);
    expect(withChips(s, 'task:none', () => [])).toBe(s);
  });

  it('drops a deleted thread\'s chips with its drafts, and keeps the rest', () => {
    const chip = (key: string): Chip => ({ key, name: key, size: 1, mime: 'text/plain', state: 'done', progress: 1 });
    let s = withTasks(withThreads(initialState(), [thread('th1', 1), thread('th2', 2)]), [task('k1'), task('k2', { threadId: 'th2' })]);
    for (const key of [draftKey('thread', 'th1'), draftKey('task', 'k1'), draftKey('thread', 'th2'), draftKey('task', 'k2')]) {
      s = withChips(withDraft(s, key, 'x'), key, () => [chip(key)]);
    }
    s = applyLive(s, { kind: 'thread_deleted', threadId: 'th1' }).state;
    expect(Object.keys(s.chips)).toEqual(['thread:th2', 'task:k2']);
    expect(Object.keys(s.drafts)).toEqual(['thread:th2', 'task:k2']);
  });

  it('tells subscribers about changes, not about no-ops', () => {
    const store = new Store(initialState());
    let calls = 0;
    const stop = store.subscribe(() => { calls++; });
    store.set(s => s);
    store.set(s => ({ ...s, conn: 'online' }));
    stop();
    store.set(s => ({ ...s, conn: 'reconnecting' }));
    expect(calls).toBe(1);
    expect(store.get().conn).toBe('reconnecting');
  });
});
