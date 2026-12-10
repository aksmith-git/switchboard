import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApprovalInfo } from '@switchboard/protocol';
import { ApiError, type Api } from '../src/api.ts';
import { flushDecisions, pendingDecisions, RETRY_MS, sendDecision, stopDecisionRetries, watchDecisions } from '../src/decisions.ts';
import { draftKey, initialState, Store, withDraft } from '../src/store.ts';

// The offline queue (D11) with fake timers: a decision that cannot reach the coordinator while online is retried after
// 2 s, 5 s, 15 s, then every 30 s, and at once on the window's online event; a No with a note keeps the composer draft
// until it is really sent.

const approval = (id: string): ApprovalInfo => ({
  id, taskId: 'k1', threadId: 'th1', requestId: id, kind: 'permission', toolName: 'Bash', input: {}, summary: '', reason: null,
  state: 'denied', note: null, createdAt: '2026-12-08T00:00:00.000Z', decidedAt: null,
});
const DRAFT = draftKey('task', 'k1');

/** An API whose decide fails with `failures` in turn (then succeeds); it records the approval ids it was sent. */
function fakeApi(failures: unknown[] = []) {
  const sent: string[] = [];
  const api = {
    failures,
    decide: async (id: string) => {
      const f = failures.shift();
      if (f) throw f;
      sent.push(id);
      return approval(id);
    },
    pendingApprovals: async () => [],
  } as unknown as Api;
  return { api, sent };
}

/** How many of the fake API's failures are still to come (each try uses one, until it succeeds). */
const failuresLeft = (api: Api) => (api as unknown as { failures: unknown[] }).failures.length;
const online = () =>new Store({ ...initialState(), conn: 'online' });
const offline = () => new Error('Failed to fetch');

beforeEach(() => {
  vi.useFakeTimers();
  pendingDecisions.set(() => []);
});
afterEach(() => {
  stopDecisionRetries();
  vi.useRealTimers();
});

describe('sending a decision', () => {
  it('sends it, and clears the note from the draft once it is sent', async () => {
    const { api, sent } = fakeApi();
    const store = online();
    store.set(s => withDraft(s, DRAFT, 'not on main '));
    expect(await sendDecision(api, store, 'a1', { decision: 'deny', note: 'not on main' }, DRAFT)).toEqual({ result: 'sent' });
    expect(sent).toEqual(['a1']);
    expect(store.get().drafts[DRAFT]).toBeUndefined();
  });

  it('queues it while offline, keeps the draft, and sends it after the next hello', async () => {
    const { api, sent } = fakeApi();
    const store = new Store({ ...initialState(), conn: 'reconnecting' });
    store.set(s => withDraft(s, DRAFT, 'not on main'));
    expect(await sendDecision(api, store, 'a1', { decision: 'deny', note: 'not on main' }, DRAFT)).toEqual({ result: 'queued' });
    expect(sent).toEqual([]);
    expect(store.get().drafts[DRAFT]).toBe('not on main');
    // No timer while the connection is down: the hello flushes.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toEqual([]);
    store.set(s => ({ ...s, conn: 'online' }));
    await flushDecisions(api, store);
    expect(sent).toEqual(['a1']);
    expect(pendingDecisions.get()).toEqual([]);
    expect(store.get().drafts[DRAFT]).toBeUndefined();
  });

  it('reports a refusal and keeps the draft', async () => {
    const refusal = new ApiError(409, 'conflict', 'already decided');
    const { api } = fakeApi([refusal]);
    const store = online();
    store.set(s => withDraft(s, DRAFT, 'no'));
    expect(await sendDecision(api, store, 'a1', { decision: 'deny', note: 'no' }, DRAFT)).toEqual({ result: 'refused', error: refusal });
    expect(pendingDecisions.get()).toEqual([]);
    expect(store.get().drafts[DRAFT]).toBe('no');
  });
});

describe('retrying while online', () => {
  it('retries after 2 s, 5 s, 15 s, then every 30 s, until it goes out', async () => {
    const { api, sent } = fakeApi([offline(), offline(), offline(), offline(), offline()]);
    const store = online();
    expect(await sendDecision(api, store, 'a1', { decision: 'allow' })).toEqual({ result: 'queued' });
    expect(RETRY_MS).toEqual([2000, 5000, 15000, 30000]);
    // The first send failed. The retries at 2 s, 7 s, 22 s and 52 s fail too; the one at 82 s goes out.
    const t0 = Date.now();
    const tries = () => 5 - failuresLeft(api) + sent.length;
    for (const [at, n] of [[1999, 1], [2000, 2], [6999, 2], [7000, 3], [22000, 4], [52000, 5], [81999, 5], [82000, 6]] as const) {
      await vi.advanceTimersByTimeAsync(t0 + at - Date.now());
      expect([at, tries()]).toEqual([at, n]);
    }
    expect(sent).toEqual(['a1']);
    expect(pendingDecisions.get()).toEqual([]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sent).toEqual(['a1']);
  });

  it('keeps the note in the draft while it waits, and when the coordinator later refuses it', async () => {
    const { api, sent } = fakeApi([offline(), new ApiError(404, 'not_found', 'gone')]);
    const store = online();
    store.set(s => withDraft(s, DRAFT, 'use the staging db'));
    await sendDecision(api, store, 'a1', { decision: 'deny', note: 'use the staging db' }, DRAFT);
    expect(store.get().drafts[DRAFT]).toBe('use the staging db');
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual([]);
    expect(pendingDecisions.get()).toEqual([]);
    expect(store.get().drafts[DRAFT]).toBe('use the staging db');
  });

  it('leaves a draft alone that changed after the decision was queued', async () => {
    const { api, sent } = fakeApi([offline()]);
    const store = online();
    store.set(s => withDraft(s, DRAFT, 'first'));
    await sendDecision(api, store, 'a1', { decision: 'deny', note: 'first' }, DRAFT);
    store.set(s => withDraft(s, DRAFT, 'something new'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(sent).toEqual(['a1']);
    expect(store.get().drafts[DRAFT]).toBe('something new');
  });

  it('sends at once on the window\'s online event', async () => {
    const { api, sent } = fakeApi([offline()]);
    const store = online();
    const target = new EventTarget();
    const stop = watchDecisions(api, store, target);
    await sendDecision(api, store, 'a1', { decision: 'allow' });
    target.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(['a1']);
    stop();
  });
});
