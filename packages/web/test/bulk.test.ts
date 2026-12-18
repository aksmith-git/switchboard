import { describe, expect, it } from 'vitest';
import type { TaskInfo, TaskState, ThreadInfo } from '@switchboard/protocol';
import {
  asksFirst, bulkAction, bulkQuestion, bulkSummary, bulkTargets, chunks, isFinished, needsTypedCount, pinnedLive, typedCountOk, withBulkResult,
} from '../src/bulk.ts';
import { initialState, withTasks, withThreads } from '../src/store.ts';

const at = '2026-12-09T00:00:00.000Z';
const thread = (id: string, over: Partial<ThreadInfo> = {}): ThreadInfo => ({
  id, title: id, createdAt: at, updatedAt: at, lastSeq: 0, routerState: 'none', routerDetail: null, routerQueued: 0,
  pinned: false, group: null, archivedAt: null, workStatus: 'active', nextStep: null, reviewOn: null, taskModel: null, taskEffort: null, ...over,
});
const task = (id: string, threadId: string, state: TaskState): TaskInfo => ({
  id, threadId, machine: 'pc', project: 'demo', title: id, mode: 'auto', model: null, effort: null, state, detail: null,
  sessionId: null, procId: null, pausedUntil: null, lastAction: null, costUsd: 0, source: 'user', parentTaskId: null,
  createdAt: at, updatedAt: at, lastSeq: 0, commandsVersion: 0,
});

const threads = [
  thread('idle'),
  thread('working'),
  thread('pinned', { pinned: true }),
  thread('router', { routerState: 'working' }),
  thread('old', { archivedAt: at }),
  thread('old-pinned', { archivedAt: at, pinned: true }),
  thread('empty'),
];
const tasks = [
  task('t1', 'idle', 'idle'), task('t2', 'idle', 'failed'),
  task('t3', 'working', 'asleep'), task('t4', 'working', 'working'),
  task('t5', 'old', 'stopped'),
];

describe('isFinished', () => {
  it('is false while any task is starting, working, waiting or paused, or the router works', () => {
    for (const state of ['starting', 'working', 'waiting', 'paused'] as const) {
      expect(isFinished(thread('a'), [task('x', 'a', state)]), state).toBe(false);
    }
    for (const state of ['queued', 'held', 'idle', 'asleep', 'stopped', 'interrupted', 'failed', 'expired'] as const) {
      expect(isFinished(thread('a'), [task('x', 'a', state)]), state).toBe(true);
    }
    expect(isFinished(thread('a', { routerState: 'starting' }), [])).toBe(false);
    expect(isFinished(thread('a', { routerState: 'asleep' }), [])).toBe(true);
    // Another thread's task does not count.
    expect(isFinished(thread('a'), [task('x', 'b', 'working')])).toBe(true);
  });
});

describe('bulkTargets', () => {
  it('archive all finished: live threads with nothing running, pinned kept', () => {
    expect(bulkTargets({ kind: 'archiveFinished' }, threads, tasks)).toEqual(['idle', 'empty']);
  });

  it('archive all: every live thread, pinned only when ticked', () => {
    expect(bulkTargets({ kind: 'archiveAll' }, threads, tasks)).toEqual(['idle', 'working', 'router', 'empty']);
    expect(bulkTargets({ kind: 'archiveAll' }, threads, tasks, true)).toEqual(['idle', 'working', 'pinned', 'router', 'empty']);
  });

  it('unarchive all and delete all archived: the Archived section, pinned or not', () => {
    expect(bulkTargets({ kind: 'unarchiveAll' }, threads, tasks)).toEqual(['old', 'old-pinned']);
    expect(bulkTargets({ kind: 'deleteArchived' }, threads, tasks)).toEqual(['old', 'old-pinned']);
  });

  it('delete all: every thread', () => {
    expect(bulkTargets({ kind: 'deleteAll' }, threads, tasks)).toHaveLength(threads.length);
  });

  it("a section: its live threads to archive, all of them to delete, and only threads that still exist", () => {
    const ids = ['idle', 'old', 'gone'];
    expect(bulkTargets({ kind: 'archiveSection', ids }, threads, tasks)).toEqual(['idle']);
    expect(bulkTargets({ kind: 'deleteSection', ids }, threads, tasks)).toEqual(['idle', 'old']);
  });

  it('counts the pinned live threads', () => {
    expect(pinnedLive(threads)).toBe(1);
  });
});

describe('asking first', () => {
  it('every delete asks; Archive all asks; other archives over 10; unarchive never', () => {
    expect(asksFirst('deleteSection', 1)).toBe(true);
    expect(asksFirst('deleteArchived', 1)).toBe(true);
    expect(asksFirst('deleteAll', 1)).toBe(true);
    expect(asksFirst('archiveAll', 1)).toBe(true);
    expect(asksFirst('archiveFinished', 10)).toBe(false);
    expect(asksFirst('archiveFinished', 11)).toBe(true);
    expect(asksFirst('archiveSection', 11)).toBe(true);
    expect(asksFirst('unarchiveAll', 500)).toBe(false);
  });

  it('Delete all threads needs the count typed', () => {
    expect(needsTypedCount('deleteAll')).toBe(true);
    expect(needsTypedCount('deleteArchived')).toBe(false);
    expect(typedCountOk(' 12 ', 12)).toBe(true);
    expect(typedCountOk('12', 13)).toBe(false);
    expect(typedCountOk('', 0)).toBe(false);
  });

  it('maps each kind to its action', () => {
    expect(bulkAction('archiveFinished')).toBe('archive');
    expect(bulkAction('archiveSection')).toBe('archive');
    expect(bulkAction('unarchiveAll')).toBe('unarchive');
    expect(bulkAction('deleteSection')).toBe('delete');
    expect(bulkAction('deleteAll')).toBe('delete');
  });

  it('names the count and the section in the question', () => {
    expect(bulkQuestion({ kind: 'deleteAll' }, 12).title).toBe('Delete all 12 threads?');
    expect(bulkQuestion({ kind: 'deleteSection', section: 'Clients' }, 1).title).toBe('Delete 1 thread in “Clients”?');
    expect(bulkQuestion({ kind: 'archiveAll' }, 3).confirm).toBe('Archive');
  });
});

describe('bulkSummary', () => {
  it('says what was done', () => {
    expect(bulkSummary('archive', { done: ['a', 'b'], skipped: [] })).toBe('Archived 2 threads.');
    expect(bulkSummary('unarchive', { done: ['a'], skipped: [] })).toBe('Unarchived 1 thread.');
  });

  it('lists the skips by reason, busy first', () => {
    const r = { done: ['a'], skipped: [{ id: 'b', reason: 'offline' as const }, { id: 'c', reason: 'busy' as const }, { id: 'd', reason: 'busy' as const }] };
    expect(bulkSummary('archive', r)).toBe('Archived 1 thread. Skipped 3: 2 still running, 1 on an offline machine.');
  });

  it('hints at Stop running tasks when a delete skipped busy threads', () => {
    const r = { done: [], skipped: [{ id: 'b', reason: 'busy' as const }] };
    expect(bulkSummary('delete', r)).toBe('Nothing deleted. Skipped 1: 1 still running. Tick “Stop running tasks too” to delete those.');
    expect(bulkSummary('delete', r, true)).toBe('Nothing deleted. Skipped 1: 1 still running.');
    expect(bulkSummary('delete', { done: [], skipped: [{ id: 'x', reason: 'not_found' }, { id: 'y', reason: 'deleting' }] }))
      .toBe('Nothing deleted. Skipped 2: 1 already being deleted, 1 already gone.');
  });
});

describe('withBulkResult', () => {
  const base = withTasks(withThreads(initialState(), threads), tasks);
  const now = '2026-12-09T05:00:00.000Z';

  it('drops deleted threads with their tasks', () => {
    const s = withBulkResult(base, 'delete', ['idle', 'old'], now);
    expect(s.threads.map(t => t.id)).not.toContain('idle');
    expect(s.threads.map(t => t.id)).not.toContain('old');
    expect(Object.keys(s.tasks)).toEqual(['t3', 't4']);
  });

  it('archives (keeping an earlier time) and unarchives', () => {
    const s = withBulkResult(base, 'archive', ['idle', 'old'], now);
    expect(s.threads.find(t => t.id === 'idle')?.archivedAt).toBe(now);
    expect(s.threads.find(t => t.id === 'old')?.archivedAt).toBe(at);
    const u = withBulkResult(s, 'unarchive', ['idle', 'missing'], now);
    expect(u.threads.find(t => t.id === 'idle')?.archivedAt).toBeNull();
  });

  it('changes nothing when nothing was done', () => {
    expect(withBulkResult(base, 'archive', [], now)).toBe(base);
  });
});

describe('chunks', () => {
  it('splits into requests of at most max', () => {
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunks([], 500)).toEqual([]);
  });
});
