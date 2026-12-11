import type {
  BulkSkipReason as SkipReason, BulkThreadAction as BulkAction, BulkThreadsResult as BulkResult, TaskInfo, TaskState, ThreadInfo,
} from '@switchboard/protocol';
import { withoutThread, withThread, type AppState } from './store.ts';

// Bulk thread actions (plan 8, B2 and B3): which threads each action covers, whether it asks first, and what the toast
// says afterwards. Pure (bulk.test.ts); BulkActions.tsx draws the menus, the confirmations and the toast.

/**
 * archiveFinished: every live thread with nothing running (pinned kept) · archiveAll: every live thread (pinned only
 * when "Include pinned" is ticked) · unarchiveAll and deleteArchived: the Archived section · deleteAll: every thread ·
 * archiveSection and deleteSection: the threads under one group header (given as ids).
 */
export type BulkKind = 'archiveFinished' | 'archiveAll' | 'unarchiveAll' | 'deleteArchived' | 'deleteAll' | 'archiveSection' | 'deleteSection';

export interface BulkRequest {
  kind: BulkKind;
  /** The section's threads (archiveSection, deleteSection), and its name for the dialog. */
  ids?: readonly string[];
  section?: string;
}

/** A task in one of these states keeps its thread from counting as finished. */
const RUNNING: readonly TaskState[] = ['starting', 'working', 'waiting', 'paused'];

/** Finished: no task starting, working, waiting or paused, and the router not at work. */
export function isFinished(thread: ThreadInfo, tasks: readonly TaskInfo[]): boolean {
  if (thread.routerState === 'starting' || thread.routerState === 'working') return false;
  return !tasks.some(t => t.threadId === thread.id && RUNNING.includes(t.state));
}

export const bulkAction = (kind: BulkKind): BulkAction =>
  kind === 'unarchiveAll' ? 'unarchive' : kind === 'deleteArchived' || kind === 'deleteAll' || kind === 'deleteSection' ? 'delete' : 'archive';

/** The ids an action covers, in the threads' order. includePinned: Archive all's tick box. */
export function bulkTargets(req: BulkRequest, threads: readonly ThreadInfo[], tasks: readonly TaskInfo[], includePinned = false): string[] {
  const live = threads.filter(t => !t.archivedAt);
  const archived = threads.filter(t => !!t.archivedAt);
  const ids = (list: readonly ThreadInfo[]) => list.map(t => t.id);
  switch (req.kind) {
    case 'archiveFinished': return ids(live.filter(t => !t.pinned && isFinished(t, tasks)));
    case 'archiveAll': return ids(live.filter(t => includePinned || !t.pinned));
    case 'unarchiveAll':
    case 'deleteArchived': return ids(archived);
    case 'deleteAll': return ids(threads);
    case 'archiveSection': {
      const wanted = new Set(req.ids ?? []);
      return ids(live.filter(t => wanted.has(t.id)));
    }
    case 'deleteSection': {
      const wanted = new Set(req.ids ?? []);
      return ids(threads.filter(t => wanted.has(t.id)));
    }
  }
}

/** How many pinned threads Archive all leaves alone (for its tick box). */
export const pinnedLive = (threads: readonly ThreadInfo[]): number => threads.filter(t => t.pinned && !t.archivedAt).length;

/** Every delete asks; Archive all asks (it has "Include pinned"); other archives ask over 10 threads; unarchive never. */
export function asksFirst(kind: BulkKind, count: number): boolean {
  if (bulkAction(kind) === 'delete' || kind === 'archiveAll') return true;
  if (kind === 'unarchiveAll') return false;
  return count > 10;
}

/** "Delete all threads" needs the count typed in as well. */
export const needsTypedCount = (kind: BulkKind): boolean => kind === 'deleteAll';

/** The typed count matches (spaces around it ignored). */
export const typedCountOk = (typed: string, count: number): boolean => typed.trim() === String(count);

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** The menu labels and dialog titles. */
export const BULK_LABEL: Record<BulkKind, string> = {
  archiveFinished: 'Archive all finished threads',
  archiveAll: 'Archive all threads…',
  unarchiveAll: 'Unarchive all',
  deleteArchived: 'Delete all archived…',
  deleteAll: 'Delete all threads…',
  archiveSection: 'Archive group',
  deleteSection: 'Delete threads in group…',
};

/** The confirmation's title and body for a count. */
export function bulkQuestion(req: BulkRequest, count: number): { title: string; body: string; confirm: string } {
  const n = plural(count, 'thread');
  const where = req.section ? ` in “${req.section}”` : '';
  const keep = 'Claude’s session files stay on the machines, so VS Code keeps their history.';
  switch (req.kind) {
    case 'archiveFinished': return { title: `Archive ${n}?`, body: `Every thread with nothing running moves to Archived. Pinned threads stay.`, confirm: 'Archive' };
    case 'archiveAll': return { title: `Archive ${n}?`, body: 'They move to Archived. Archiving doesn’t stop running tasks.', confirm: 'Archive' };
    case 'archiveSection': return { title: `Archive ${n}${where}?`, body: 'They move to Archived. Archiving doesn’t stop running tasks.', confirm: 'Archive' };
    case 'unarchiveAll': return { title: `Unarchive ${n}?`, body: 'They move back into the tree.', confirm: 'Unarchive' };
    case 'deleteArchived': return { title: `Delete ${n} archived?`, body: `The archived threads and their tasks leave Switchboard. ${keep}`, confirm: 'Delete' };
    case 'deleteSection': return { title: `Delete ${n}${where}?`, body: `They and their tasks leave Switchboard. ${keep}`, confirm: 'Delete' };
    case 'deleteAll': return { title: `Delete all ${n}?`, body: `Every thread and task leaves Switchboard, archived ones too. ${keep}`, confirm: 'Delete all' };
  }
}

const REASON: Record<SkipReason, string> = {
  busy: 'still running', offline: 'on an offline machine', not_found: 'already gone', deleting: 'already being deleted',
};

const DONE: Record<BulkAction, string> = { archive: 'Archived', unarchive: 'Unarchived', delete: 'Deleted' };

/**
 * The toast: what was done, then what was skipped and why ("Archived 8 threads. Skipped 2: 1 still running, 1 on an
 * offline machine."). Busy threads get a hint when the delete did not stop them.
 */
export function bulkSummary(action: BulkAction, result: BulkResult, stopped = false): string {
  const done = result.done.length
    ? `${DONE[action]} ${plural(result.done.length, 'thread')}.`
    : `Nothing ${DONE[action].toLowerCase()}.`;
  if (!result.skipped.length) return done;
  const counts = new Map<SkipReason, number>();
  for (const s of result.skipped) counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
  const order: SkipReason[] = ['busy', 'offline', 'deleting', 'not_found'];
  const parts = order.filter(r => counts.has(r)).map(r => `${counts.get(r)} ${REASON[r]}`);
  const hint = action === 'delete' && !stopped && counts.has('busy') ? ' Tick “Stop running tasks too” to delete those.' : '';
  return `${done} Skipped ${result.skipped.length}: ${parts.join(', ')}.${hint}`;
}

/**
 * The result in the store at once (the live `thread` and `thread_deleted` messages follow and agree): deleted threads
 * go, archived ones get an archive time (now, unless they had one), unarchived ones lose it.
 */
export function withBulkResult(s: AppState, action: BulkAction, done: readonly string[], now: string): AppState {
  let next = s;
  for (const id of done) {
    if (action === 'delete') { next = withoutThread(next, id); continue; }
    const t = next.threads.find(x => x.id === id);
    if (!t) continue;
    const archivedAt = action === 'archive' ? t.archivedAt ?? now : null;
    if (archivedAt !== t.archivedAt) next = withThread(next, { ...t, archivedAt });
  }
  return next;
}

/**
 * POST /api/threads/bulk takes at most this many ids (the protocol's MAX_BULK_THREADS; a copy, so the web bundle needs
 * no zod).
 */
export const BULK_MAX = 500;

/** Splits ids into requests of at most `max` (B1 takes 500 at a time). */
export function chunks<T>(ids: readonly T[], max: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += max) out.push(ids.slice(i, i + max));
  return out;
}
