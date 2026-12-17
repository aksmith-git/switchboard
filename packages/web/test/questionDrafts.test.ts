import { describe, expect, it } from 'vitest';
import type { ApprovalInfo, TaskInfo } from '@switchboard/protocol';
import { isAnswerKey, onReturn, readPicks, writePicks, type Question, type ReturnKey } from '../src/approvals.ts';
import {
  applyLive, draftKey, initialState, questionDraftKey, withApproval, withoutTask, withoutThread, withPendingApprovals, withTaskDeleteUndone, withTasks,
} from '../src/store.ts';

// A question card's unsent picks and typed answers (a draft kept in the store, so they survive the card going away
// with another thread or tab, and a reload), and Return in its own-answer box.

const at = '2026-12-08T00:00:00.000Z';
const task = (id: string, threadId = 'th1'): TaskInfo => ({
  id, threadId, machine: 'pc', project: 'demo', title: 't', mode: 'auto', model: null, effort: null, state: 'waiting', detail: null,
  sessionId: null, procId: null, pausedUntil: null, lastAction: null, costUsd: 0, source: 'user', parentTaskId: null, commandsVersion: 0,
  createdAt: at, updatedAt: at, lastSeq: 0,
});
const question = (id: string, state: ApprovalInfo['state'] = 'pending', taskId = 'k1'): ApprovalInfo => ({
  id, taskId, threadId: 'th1', requestId: id, kind: 'question', toolName: 'AskUserQuestion', input: {}, summary: '', reason: null,
  state, note: null, createdAt: at, decidedAt: null,
});
const typed = writePicks({ 'Which database?': { selected: [], other: 'DuckDB' } });

/** State with question q1 pending on task k1, a typed answer for it, and the task's composer draft. */
function held() {
  let s = withTasks(initialState(), [task('k1'), task('k2', 'th2')]);
  s = withApproval(s, question('q1'));
  return {
    ...s,
    drafts: { [questionDraftKey('k1', 'q1')]: typed, [questionDraftKey('k2', 'q9')]: typed, [draftKey('task', 'k1')]: 'note' },
  };
}

describe('question drafts', () => {
  it('reads back what it writes, drops empty picks, and reads anything malformed as nothing picked', () => {
    const picks = { a: { selected: ['Red', 'Blue'], other: '' }, b: { selected: [], other: 'mine' }, c: { selected: [], other: '' } };
    const raw = writePicks(picks);
    expect(readPicks(raw)).toEqual({ a: picks.a, b: picks.b });
    expect(writePicks({ c: picks.c })).toBe('');
    expect(readPicks(undefined)).toEqual({});
    expect(readPicks('not json')).toEqual({});
    expect(readPicks('[1]')).toEqual({});
    expect(readPicks(JSON.stringify({ a: { selected: 'x', other: '' }, b: { selected: [1, 'ok'], other: 'y' } }))).toEqual({ b: { selected: ['ok'], other: 'y' } });
  });

  it('keys a draft to its task and question, so it never shows on another', () => {
    expect(questionDraftKey('k1', 'q1')).not.toBe(questionDraftKey('k1', 'q2'));
    expect(questionDraftKey('k1', 'q1')).not.toBe(questionDraftKey('k2', 'q1'));
    expect(questionDraftKey('k1', 'q1')).not.toBe(draftKey('task', 'k1'));
  });

  it('keeps the draft while the question is pending, and drops only that one once it is answered, skipped or cancelled', () => {
    for (const state of ['allowed', 'denied', 'cancelled'] as const) {
      expect(withApproval(held(), question('q1')).drafts[questionDraftKey('k1', 'q1')]).toBe(typed);
      const s = withApproval(held(), question('q1', state));
      expect(Object.keys(s.drafts).sort()).toEqual([questionDraftKey('k2', 'q9'), draftKey('task', 'k1')].sort());
      // The same through a live message (decided on another device, or the task stopped).
      const live = applyLive(held(), { kind: 'approval', approval: question('q1', state) }).state;
      expect(live.drafts[questionDraftKey('k1', 'q1')]).toBeUndefined();
    }
  });

  it('drops drafts for questions no longer pending when the whole pending list comes, and keeps the pending ones', () => {
    const s = withPendingApprovals(held(), [question('q1')]);
    expect(s.drafts[questionDraftKey('k1', 'q1')]).toBe(typed);
    expect(s.drafts[questionDraftKey('k2', 'q9')]).toBeUndefined();
    expect(s.drafts[draftKey('task', 'k1')]).toBe('note');
    expect(withPendingApprovals(held(), []).drafts[questionDraftKey('k1', 'q1')]).toBeUndefined();
  });

  it('goes with its task or thread when they are deleted, and comes back when the delete fails', () => {
    const before = held();
    const gone = withoutTask(before, 'k1');
    expect(Object.keys(gone.drafts)).toEqual([questionDraftKey('k2', 'q9')]);
    expect(withTaskDeleteUndone(gone, before, 'k1').drafts[questionDraftKey('k1', 'q1')]).toBe(typed);
    expect(Object.keys(withoutThread(before, 'th1').drafts)).toEqual([questionDraftKey('k2', 'q9')]);
  });
});

describe('Return in a question\'s own-answer box', () => {
  const key = (extra: Partial<ReturnKey> = {}): ReturnKey =>
    ({ key: 'Enter', isComposing: false, keyCode: 13, repeat: false, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...extra });

  it('is a plain Return, not one that ends an input method\'s composition, a held key, or with a modifier', () => {
    expect(isAnswerKey(key())).toBe(true);
    expect(isAnswerKey(key({ isComposing: true }))).toBe(false);
    expect(isAnswerKey(key({ keyCode: 229 }))).toBe(false);
    expect(isAnswerKey(key({ repeat: true }))).toBe(false);
    expect(isAnswerKey(key({ shiftKey: true }))).toBe(false);
    expect(isAnswerKey(key({ key: 'a', keyCode: 65 }))).toBe(false);
  });

  const q = (question: string, multiSelect = false): Question => ({ question, header: null, options: [{ label: 'A', description: null }], multiSelect });

  it('does nothing while the question is unanswered, answers when all are, and otherwise moves on to the next unanswered', () => {
    const one = [q('one')];
    expect(onReturn(one, {}, 'one')).toEqual({ kind: 'none' });
    expect(onReturn(one, { one: { selected: [], other: '   ' } }, 'one')).toEqual({ kind: 'none' });
    expect(onReturn(one, { one: { selected: [], other: 'mine' } }, 'one')).toEqual({ kind: 'answer' });
    const three = [q('a'), q('b', true), q('c')];
    const typedIn = { selected: [], other: 'x' };
    expect(onReturn(three, { a: typedIn }, 'a')).toEqual({ kind: 'next', question: 'b' });
    expect(onReturn(three, { b: typedIn }, 'b')).toEqual({ kind: 'next', question: 'c' });
    expect(onReturn(three, { b: typedIn, c: typedIn }, 'c')).toEqual({ kind: 'next', question: 'a' });
    expect(onReturn(three, { a: typedIn, b: typedIn, c: typedIn }, 'b')).toEqual({ kind: 'answer' });
  });
});
