import { useCallback, useState } from 'react';
import type { ApprovalInfo } from '@switchboard/protocol';
import { ApiError, errorText, type Api } from './api.ts';
import { useServices } from './app.ts';
import { flushPending, parsePending, RETRY_MS, SYNC_WRITE_MS, withoutPending, withPending, type DecisionBody, type PendingDecisions } from './offline.ts';
import { Pref } from './prefs.ts';
import { withApproval, withDraft, withPendingApprovals, type Store } from './store.ts';
import { safeStorage } from './theme.ts';
import { usePref } from './ui.ts';

// Approval decisions and the offline queue (D11). A decision made while the connection is down (or that cannot reach
// the coordinator) waits in switchboard.pendingDecisions and goes out after the next hello (main.tsx calls
// flushDecisions), on the window's online event, and while online on a retry timer. The last successful sync is kept
// in switchboard.lastSync for the offline banner. Tested in decisions.test.ts.

export { RETRY_MS };

const storage = safeStorage();
export const pendingDecisions = new Pref<PendingDecisions>(storage, 'switchboard.pendingDecisions', parsePending);
export const lastSync = new Pref<string | null>(storage, 'switchboard.lastSync', raw => (typeof raw === 'string' ? raw : null));

let lastWrite = 0;
/** Notes that the app is in step with the coordinator now (at most every few seconds, unless forced). */
export function markSynced(force = false): void {
  const now = Date.now();
  if (!force && now - lastWrite < SYNC_WRITE_MS) return;
  lastWrite = now;
  lastSync.set(() => new Date(now).toISOString());
}

/** A decision went through: the approval as the coordinator has it now (a decided question's draft goes with it). */
const decided = (store: Store, a: ApprovalInfo) => store.set(s => withApproval(s, a));

/** The coordinator answered, so the decision will not reach it by trying again (decided elsewhere, cancelled, gone). */
const refused = (e: unknown) => e instanceof ApiError && e.status >= 400 && e.status < 500;

/** Once a decision with a note is sent, the note leaves the composer, unless the user has typed something else since. */
const sentNote = (store: Store, body: DecisionBody, draft: string | undefined) => {
  if (!draft || body.note === undefined) return;
  store.set(s => (s.drafts[draft]?.trim() === body.note ? withDraft(s, draft, '') : s));
};

let flushing: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retries = 0;

/**
 * Sends the queued decisions: after a hello, on the window's online event, and on the retry timer. One flush at a
 * time. While the connection is up, what still cannot go out is tried again after 2 s, 5 s, 15 s, then every 30 s.
 */
export function flushDecisions(api: Api, store: Store): Promise<void> {
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  flushing ??= (async () => {
    try {
      const { done, error } = await flushPending(pendingDecisions.get(), async d => {
        decided(store, await api.decide(d.approvalId, d.body));
        sentNote(store, d.body, d.draft);
      }, refused);
      pendingDecisions.set(l => withoutPending(l, done));
      if (!error) retries = 0;
      else if (store.get().conn === 'online') retryDecisions(api, store);
    } finally {
      flushing = null;
    }
  })();
  return flushing;
}

/** Schedules the next try of the queue (2 s, 5 s, 15 s, then every 30 s), unless one is already waiting. */
export function retryDecisions(api: Api, store: Store): void {
  if (retryTimer) return;
  const ms = RETRY_MS[Math.min(retries++, RETRY_MS.length - 1)];
  retryTimer = setTimeout(() => { retryTimer = null; flushDecisions(api, store).catch(() => {}); }, ms);
}

/** Stops the retry timer (tests, and a page going away). */
export function stopDecisionRetries(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  retries = 0;
}

/** Sends the queue when the browser says the network is back (main.tsx). Returns the unsubscribe. */
export function watchDecisions(api: Api, store: Store, target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> = window): () => void {
  const onOnline = () => { flushDecisions(api, store).catch(() => {}); };
  target.addEventListener('online', onOnline);
  return () => target.removeEventListener('online', onOnline);
}

export type SendResult = { result: 'sent' } | { result: 'queued' } | { result: 'refused'; error: unknown };

/**
 * Decides one approval: sends it, or queues it when offline or when it cannot reach the coordinator (then, while
 * online, the retry timer starts). `draft` is the composer draft holding the note: it is cleared only once the
 * decision is sent, so a decision the coordinator later refuses leaves the note where it was.
 */
export async function sendDecision(api: Api, store: Store, approvalId: string, body: DecisionBody, draft?: string): Promise<SendResult> {
  const enqueue = (): SendResult => {
    pendingDecisions.set(l => withPending(l, { approvalId, body, at: new Date().toISOString(), ...(draft ? { draft } : {}) }));
    return { result: 'queued' };
  };
  if (store.get().conn !== 'online') return enqueue();
  try {
    decided(store, await api.decide(approvalId, body));
    sentNote(store, body, draft);
    return { result: 'sent' };
  } catch (e) {
    if (e instanceof ApiError) return { result: 'refused', error: e };
    const r = enqueue();
    retryDecisions(api, store);
    return r;
  }
}

/**
 * Deciding one approval from its card: sendDecision, with the card's busy and error state. decide resolves true when
 * the decision was sent or queued, false when the coordinator refused it. `queued` is the decision waiting to go out
 * (its card shows "Will send when back online" with that button pressed).
 */
export function useDecide(approval: ApprovalInfo) {
  const { api, store } = useServices();
  const queue = usePref(pendingDecisions);
  const queued = queue.find(p => p.approvalId === approval.id)?.body ?? null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const decide = useCallback(async (body: DecisionBody, draft?: string): Promise<boolean> => {
    setError(null);
    setBusy(true);
    try {
      const r = await sendDecision(api, store, approval.id, body, draft);
      if (r.result !== 'refused') return true;
      setError(errorText(r.error));
      // The approval may have been decided elsewhere or cancelled: refresh the pending list.
      api.pendingApprovals().then(p => store.set(s => withPendingApprovals(s, p))).catch(() => {});
      return false;
    } finally {
      setBusy(false);
    }
  }, [api, store, approval.id]);
  return { busy: busy || queued !== null, error, decide, queued };
}
