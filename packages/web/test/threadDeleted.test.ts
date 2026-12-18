import { describe, expect, it } from 'vitest';
import type { ApprovalInfo, TaskInfo, ThreadInfo } from '@switchboard/protocol';
import {
  applyLive, draftKey, initialState, withDeleted, withDeleteUndone, withDeleting, withDraft, withPendingApprovals, withTasks, withThread, withThreads,
  type AppState,
} from '../src/store.ts';
import { emptyLog } from '../src/logs.ts';

const at = '2026-12-09T00:00:00.000Z';
const thread = (id: string): ThreadInfo => ({
  id, title: id, createdAt: at, updatedAt: at, lastSeq: 0, routerState: 'none', routerDetail: null, routerQueued: 0,
  pinned: false, group: null, archivedAt: null, workStatus: 'active', nextStep: null, reviewOn: null, taskModel: null, taskEffort: null,
});
const task = (id: string, threadId: string): TaskInfo => ({
  id, threadId, machine: 'pc', project: 'demo', title: id, mode: 'auto', model: null, effort: null, state: 'idle', detail: null,
  sessionId: null, procId: null, pausedUntil: null, lastAction: null, costUsd: 0, source: 'user', parentTaskId: null, commandsVersion: 0,
  createdAt: at, updatedAt: at, lastSeq: 0,
});
const approval = (id: string, taskId: string, threadId: string): ApprovalInfo => ({
  id, taskId, threadId, requestId: id, kind: 'permission', toolName: 'Bash', input: {}, summary: '', reason: null,
  state: 'pending', note: null, createdAt: at, decidedAt: null,
});

describe('thread_deleted', () => {
  it('drops the thread, its tasks, their approvals, logs and drafts, and keeps the rest', () => {
    let s: AppState = withTasks(withThreads(initialState(), [thread('a'), thread('b')]), [task('k1', 'a'), task('k2', 'a'), task('k3', 'b')]);
    s = { ...s, approvals: { p1: approval('p1', 'k1', 'a'), p2: approval('p2', 'k3', 'b') } };
    s = { ...s, threadLogs: { a: emptyLog(), b: emptyLog() } };
    s = { ...s, taskLogs: { k1: emptyLog(), k3: emptyLog() } };
    s = withDraft(withDraft(withDraft(s, draftKey('thread', 'a'), 'x'), draftKey('task', 'k2'), 'y'), draftKey('thread', 'b'), 'z');
    const r = applyLive(s, { kind: 'thread_deleted', threadId: 'a' });
    expect(r.gaps).toEqual([]);
    expect(r.state.threads.map(t => t.id)).toEqual(['b']);
    expect(Object.keys(r.state.tasks)).toEqual(['k3']);
    expect(Object.keys(r.state.approvals)).toEqual(['p2']);
    expect(Object.keys(r.state.threadLogs)).toEqual(['b']);
    expect(Object.keys(r.state.taskLogs)).toEqual(['k3']);
    expect(r.state.drafts).toEqual({ [draftKey('thread', 'b')]: 'z' });
  });

  it('changes nothing for a thread it does not know', () => {
    const s = withThreads(initialState(), [thread('a')]);
    expect(applyLive(s, { kind: 'thread_deleted', threadId: 'zz' }).state).toBe(s);
  });
});

describe('a thread list without a thread (a device that missed thread_deleted)', () => {
  it('drops each thread no longer listed with its tasks, approvals, logs and drafts', () => {
    let s: AppState = withTasks(withThreads(initialState(), [thread('a'), thread('b')]), [task('k1', 'a'), task('k3', 'b')]);
    s = { ...s, approvals: { p1: approval('p1', 'k1', 'a'), p2: approval('p2', 'k3', 'b') } };
    s = { ...s, threadLogs: { a: emptyLog(), b: emptyLog() }, taskLogs: { k1: emptyLog(), k3: emptyLog() } };
    s = withDraft(withDraft(s, draftKey('thread', 'a'), 'x'), draftKey('task', 'k3'), 'z');
    const next = withThreads(s, [thread('b'), thread('c')]);
    expect(next.threads.map(t => t.id).sort()).toEqual(['b', 'c']);
    expect(Object.keys(next.tasks)).toEqual(['k3']);
    expect(Object.keys(next.approvals)).toEqual(['p2']);
    expect(Object.keys(next.threadLogs)).toEqual(['b']);
    expect(Object.keys(next.taskLogs)).toEqual(['k3']);
    expect(next.drafts).toEqual({ [draftKey('task', 'k3')]: 'z' });
  });

  it('also drops tasks whose thread it never had in its list', () => {
    const s = withTasks(withThreads(initialState(), [thread('b')]), [task('k1', 'gone'), task('k3', 'b')]);
    expect(Object.keys(withThreads(s, [thread('b')]).tasks)).toEqual(['k3']);
  });
});

describe('a delete from this device (optimistic)', () => {
  const full = (): AppState => {
    let s: AppState = withTasks(withThreads(initialState(), [thread('a'), thread('b')]), [task('k1', 'a'), task('k3', 'b')]);
    s = { ...s, approvals: { p1: approval('p1', 'k1', 'a'), p2: approval('p2', 'k3', 'b') } };
    s = { ...s, threadLogs: { a: emptyLog(), b: emptyLog() }, taskLogs: { k1: emptyLog(), k3: emptyLog() } };
    return withDraft(withDraft(s, draftKey('thread', 'a'), 'x'), draftKey('task', 'k1'), 'y');
  };

  it('drops the thread at once and keeps it out of live messages and fetches until the coordinator answers', () => {
    let s = withDeleting(full(), 'a');
    expect(s.threads.map(t => t.id)).toEqual(['b']);
    expect(Object.keys(s.tasks)).toEqual(['k3']);
    expect(Object.keys(s.approvals)).toEqual(['p2']);
    expect(s.deleting).toEqual(['a']);
    // While its processes end, the coordinator still sends the thread and its tasks, and a refresh still lists them.
    s = applyLive(s, { kind: 'thread', thread: { ...thread('a'), routerState: 'asleep' } }).state;
    s = applyLive(s, { kind: 'task', task: { ...task('k1', 'a'), state: 'stopped' } }).state;
    s = applyLive(s, { kind: 'approval', approval: { ...approval('p1', 'k1', 'a'), state: 'cancelled' } }).state;
    const ev = applyLive(s, { kind: 'thread_event', threadId: 'a', event: { seq: 1, at, body: { type: 'notice', text: 'x' } } });
    expect(ev.gaps).toEqual([]);
    s = withThreads(withTasks(ev.state, [task('k1', 'a'), task('k4', 'b')]), [thread('a'), thread('b')]);
    s = withPendingApprovals(s, [approval('p1', 'k1', 'a'), approval('p2', 'k3', 'b')]);
    expect(s.threads.map(t => t.id)).toEqual(['b']);
    expect(Object.keys(s.tasks).sort()).toEqual(['k3', 'k4']);
    expect(Object.keys(s.approvals)).toEqual(['p2']);

    const done = withDeleted(s, 'a');
    expect(done.deleting).toEqual([]);
    expect(done.threads.map(t => t.id)).toEqual(['b']);
  });

  it('ends on thread_deleted as well, whichever comes first', () => {
    const s = applyLive(withDeleting(full(), 'a'), { kind: 'thread_deleted', threadId: 'a' }).state;
    expect(s.deleting).toEqual([]);
    expect(withDeleted(s, 'a')).toBe(s);
  });

  it('brings everything back when the delete fails, and lets the thread take live messages again', () => {
    const before = full();
    let s = withDeleting(before, 'a');
    s = applyLive(s, { kind: 'thread', thread: { ...thread('b'), title: 'B renamed' } }).state;
    s = withDeleteUndone(s, before, 'a');
    expect(s.deleting).toEqual([]);
    expect(s.threads.map(t => [t.id, t.title]).sort()).toEqual([['a', 'a'], ['b', 'B renamed']]);
    expect(Object.keys(s.tasks).sort()).toEqual(['k1', 'k3']);
    expect(Object.keys(s.approvals).sort()).toEqual(['p1', 'p2']);
    expect(Object.keys(s.threadLogs).sort()).toEqual(['a', 'b']);
    expect(Object.keys(s.taskLogs).sort()).toEqual(['k1', 'k3']);
    expect(s.drafts).toEqual({ [draftKey('thread', 'a')]: 'x', [draftKey('task', 'k1')]: 'y' });
    expect(withThread(s, { ...thread('a'), title: 'A2' }).threads.find(t => t.id === 'a')!.title).toBe('A2');
  });

  it('does not bring back a thread that was deleted meanwhile (another device)', () => {
    const before = full();
    const s = applyLive(withDeleting(before, 'a'), { kind: 'thread_deleted', threadId: 'a' }).state;
    expect(withDeleteUndone(s, before, 'a')).toBe(s);
  });
});
