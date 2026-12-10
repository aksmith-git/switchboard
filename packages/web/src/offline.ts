// Offline (plan 6, D11): approval decisions made while the connection is down wait in localStorage
// (switchboard.pendingDecisions) and are sent after the next hello; the offline banner names the time of the last
// successful sync (switchboard.lastSync). Pure (offline.test.ts); decisions.ts keeps them and sends them.

export interface DecisionBody { decision: 'allow' | 'deny' | 'always'; note?: string; answers?: Record<string, string> }

/** draft: the composer draft that holds the note; it is cleared once the decision is sent, if it still holds it. */
export interface PendingDecision { approvalId: string; body: DecisionBody; at: string; draft?: string }

export type PendingDecisions = readonly PendingDecision[];

const isRecordOfStrings = (v: unknown): v is Record<string, string> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(x => typeof x === 'string');

/** Reads the stored queue, dropping anything malformed. */
export function parsePending(raw: unknown): PendingDecisions {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((p): PendingDecision[] => {
    const b = (p as { body?: Record<string, unknown> } | null)?.body;
    const id = (p as { approvalId?: unknown } | null)?.approvalId;
    if (typeof id !== 'string' || !b || !['allow', 'deny', 'always'].includes(b.decision as string)) return [];
    const body: DecisionBody = { decision: b.decision as DecisionBody['decision'] };
    if (typeof b.note === 'string') body.note = b.note;
    if (isRecordOfStrings(b.answers)) body.answers = b.answers;
    const draft = (p as { draft?: unknown }).draft;
    const at = (p as { at?: unknown }).at;
    return [{ approvalId: id, body, at: typeof at === 'string' ? at : '', ...(typeof draft === 'string' ? { draft } : {}) }];
  });
}

/** One decision per approval: a later one replaces it. */
export function withPending(list: PendingDecisions, d: PendingDecision): PendingDecisions {
  return [...list.filter(p => p.approvalId !== d.approvalId), d];
}

export function withoutPending(list: PendingDecisions, approvalIds: readonly string[]): PendingDecisions {
  return list.some(p => approvalIds.includes(p.approvalId)) ? list.filter(p => !approvalIds.includes(p.approvalId)) : list;
}

/**
 * Sends the queue in order. A decision that is sent, or that the coordinator refuses (the approval was decided
 * elsewhere, cancelled or is unknown), is done; one that fails to reach it stays queued, and so do the ones after it.
 */
export async function flushPending(list: PendingDecisions, send: (d: PendingDecision) => Promise<void>,
  refused: (e: unknown) => boolean): Promise<{ done: string[]; error: unknown }> {
  const done: string[] = [];
  for (const d of list) {
    try {
      await send(d);
      done.push(d.approvalId);
    } catch (e) {
      if (refused(e)) { done.push(d.approvalId); continue; }
      return { done, error: e };
    }
  }
  return { done, error: null };
}

/** "6:02 pm" today, "Tue 6:02 pm" within the week, else "8 Dec, 6:02 pm". */
export function syncTimeText(iso: string, now: number): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) return time;
  if (now - d.getTime() < 6 * 86_400_000) return `${d.toLocaleDateString('en-AU', { weekday: 'short' })} ${time}`;
  return `${d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}, ${time}`;
}

/** The banner (HANDOFF-B §5 "Offline"), in two parts so each half of the open Duo can carry one. */
export function offlineText(lastSync: string | null, now: number): { data: string; approvals: string } {
  return {
    data: lastSync && !Number.isNaN(Date.parse(lastSync)) ? `Offline. Showing what was here at ${syncTimeText(lastSync, now)}.` : 'Offline. Showing the last known data.',
    approvals: 'Approvals send when you’re back.',
  };
}

/** While online, a decision that could not be sent is tried again after these delays, then every 30 s. */
export const RETRY_MS: readonly number[] = [2000, 5000, 15000, 30000];

/** The last sync is written at most this often while live messages stream in. */
export const SYNC_WRITE_MS = 5000;
