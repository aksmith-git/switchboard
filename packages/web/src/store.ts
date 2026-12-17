import type {
  ApprovalInfo, GroupInfo, LiveMessage, MachineStatus, Settings, StoredEvent, TaskEventBody, TaskInfo, ThreadEventBody, ThreadInfo, UsageInfo,
} from '@switchboard/protocol';
import type { Chip } from './attachments.ts';
import { taskBusy } from './format.ts';
import { withUsage } from './usageBars.ts';
import {
  emptyLog, taskStreamEnd, threadStreamEnd, withDelta, withoutStream, withPage, withPushed, type EventLog,
} from './logs.ts';

// The web app's state: what the coordinator has sent, the event logs of the threads and tasks opened so far, and the
// drafts. The functions here are pure (store.test.ts); Store holds the current state for React.

export type Conn = 'connecting' | 'online' | 'reconnecting';

export interface AppState {
  conn: Conn;
  machines: MachineStatus[];
  /** Most recently active first. */
  threads: ThreadInfo[];
  /** The user's groups, in their order (empty ones too). */
  groups: GroupInfo[];
  tasks: Record<string, TaskInfo>;
  approvals: Record<string, ApprovalInfo>;
  /** The latest reading per machine (each machine can be on its own Claude account), by machine name. */
  usage: UsageInfo[];
  settings: Settings | null;
  threadLogs: Record<string, EventLog<ThreadEventBody>>;
  taskLogs: Record<string, EventLog<TaskEventBody>>;
  /**
   * Composer text per thread and per task (draftKey), and a question card's unsent picks (questionDraftKey, JSON),
   * kept across layout changes and reloads.
   */
  drafts: Record<string, string>;
  /** The composer's attachment chips per draft key (plan 9). Not kept across reloads. */
  chips: Record<string, Chip[]>;
  /**
   * Threads this device is deleting: gone from the state at once, and kept out of live messages and fetches until the
   * coordinator answers (withDeleting, withDeleted, withDeleteUndone).
   */
  deleting: string[];
  /**
   * Tasks deleted on their own (a thread's task_deleted event, or this device's Delete task while the coordinator
   * answers): kept out of task lists and live messages (withTaskDeleting, withoutTask, withTaskDeleteUndone).
   */
  deletedTasks: string[];
}

/** Something the live messages could not apply: fetch it. */
export type Gap = { kind: 'thread' | 'task'; id: string } | { kind: 'threads' };

export const initialState = (drafts: Record<string, string> = {}): AppState => ({
  conn: 'connecting', machines: [], threads: [], groups: [], tasks: {}, approvals: {}, usage: [], settings: null,
  threadLogs: {}, taskLogs: {}, drafts, chips: {}, deleting: [], deletedTasks: [],
});

export const draftKey = (kind: 'thread' | 'task', id: string): string => `${kind}:${id}`;

/** A question card's draft: its picks and typed answers, per task and approval, while the question is pending. */
export const questionDraftKey = (taskId: string, approvalId: string): string => `question:${taskId}:${approvalId}`;

/** Whether a draft key belongs to the task: its composer draft or one of its question drafts. */
const taskDraft = (k: string, taskId: string) => k === draftKey('task', taskId) || k.startsWith(`question:${taskId}:`);

/** The approval a question draft key is for, or null for a composer draft. */
const questionOf = (k: string): string | null => (k.startsWith('question:') ? k.slice(k.lastIndexOf(':') + 1) : null);

/** Drops the question drafts whose approval is no longer pending (`settled` says which). */
function withoutSettledQuestions(s: AppState, settled: (approvalId: string) => boolean): AppState {
  const gone = Object.keys(s.drafts).filter(k => { const id = questionOf(k); return id !== null && settled(id); });
  if (gone.length === 0) return s;
  const drafts = { ...s.drafts };
  for (const k of gone) delete drafts[k];
  return { ...s, drafts };
}

/** One approval, new or changed (a live message, or this device's decision): a decided question's draft goes. */
export function withApproval(s: AppState, a: ApprovalInfo): AppState {
  const next = { ...s, approvals: { ...s.approvals, [a.id]: a } };
  return a.state === 'pending' ? next : withoutSettledQuestions(next, id => id === a.id);
}

const byActivity = (a: ThreadInfo, b: ThreadInfo) => b.updatedAt.localeCompare(a.updatedAt);

/**
 * The coordinator's whole thread list (a refresh). A thread no longer in it was deleted, maybe while this device was
 * away and missed thread_deleted: it goes with its tasks, approvals, logs and drafts, as on thread_deleted.
 */
export function withThreads(s: AppState, all: readonly ThreadInfo[]): AppState {
  // A thread this device is deleting stays out until the coordinator answers.
  const threads = all.filter(t => !s.deleting.includes(t.id));
  const listed = new Set(threads.map(t => t.id));
  const gone = new Set([...s.threads.map(t => t.id), ...Object.values(s.tasks).map(t => t.threadId)].filter(id => !listed.has(id)));
  let next = s;
  for (const id of gone) next = withoutThread(next, id);
  return { ...next, threads: threads.sort(byActivity) };
}

/** A machine's new status (the answer to a sign-in or sign-out), in place of the old one. */
export function withMachine(s: AppState, machine: MachineStatus): AppState {
  return { ...s, machines: [...s.machines.filter(x => x.name !== machine.name), machine].sort((a, b) => a.name.localeCompare(b.name)) };
}

export function withThread(s: AppState, thread: ThreadInfo): AppState {
  if (s.deleting.includes(thread.id)) return s;
  const threads = [thread, ...s.threads.filter(t => t.id !== thread.id)].sort(byActivity);
  const log = s.threadLogs[thread.id];
  const quiet = thread.routerState !== 'working' && thread.routerState !== 'starting';
  const threadLogs = log && quiet && log.stream ? { ...s.threadLogs, [thread.id]: withoutStream(log) } : s.threadLogs;
  return { ...s, threads, threadLogs };
}

/** The threads in this order at once (positions 1, 2, 3…), before the coordinator's answer comes. */
export function withPositions(s: AppState, ids: readonly string[]): AppState {
  let next = s;
  ids.forEach((id, i) => {
    const t = next.threads.find(x => x.id === id);
    if (t && t.position !== i + 1) next = withThread(next, { ...t, position: i + 1 });
  });
  return next;
}

/** A deleted thread: drops it, its tasks, their approvals and logs, and their drafts and chips. */
export function withoutThread(s: AppState, threadId: string): AppState {
  const gone = new Set(Object.values(s.tasks).filter(t => t.threadId === threadId).map(t => t.id));
  if (!s.threads.some(t => t.id === threadId) && gone.size === 0 && !s.threadLogs[threadId]) return s;
  const keep = <T>(r: Record<string, T>, drop: (k: string, v: T) => boolean) =>
    Object.fromEntries(Object.entries(r).filter(([k, v]) => !drop(k, v)));
  const ownDraft = (k: string) => k === draftKey('thread', threadId) || [...gone].some(id => taskDraft(k, id));
  return {
    ...s,
    threads: s.threads.filter(t => t.id !== threadId),
    tasks: keep(s.tasks, k => gone.has(k)),
    approvals: keep(s.approvals, (_k, a) => a.threadId === threadId || gone.has(a.taskId)),
    threadLogs: keep(s.threadLogs, k => k === threadId),
    taskLogs: keep(s.taskLogs, k => gone.has(k)),
    drafts: keep(s.drafts, ownDraft),
    chips: keep(s.chips, ownDraft),
  };
}

/** Delete pressed: the thread goes at once, with what withoutThread drops, and stays out until the coordinator answers. */
export function withDeleting(s: AppState, threadId: string): AppState {
  const next = withoutThread(s, threadId);
  return next.deleting.includes(threadId) ? next : { ...next, deleting: [...next.deleting, threadId] };
}

/** The delete went through (its thread_deleted may have come first). */
export function withDeleted(s: AppState, threadId: string): AppState {
  const next = withoutThread(s, threadId);
  return next.deleting.includes(threadId) ? { ...next, deleting: next.deleting.filter(id => id !== threadId) } : next;
}

/**
 * The delete failed: the thread comes back with what withDeleting took, from before (the state when Delete was
 * pressed). Nothing of the thread could arrive meanwhile, so nothing newer is overwritten. A thread whose
 * thread_deleted came meanwhile (another device's delete went through) stays gone.
 */
export function withDeleteUndone(s: AppState, before: AppState, threadId: string): AppState {
  if (!s.deleting.includes(threadId)) return s;
  const without = withoutThread(before, threadId);
  const back = <T>(now: Record<string, T>, was: Record<string, T>, kept: Record<string, T>): Record<string, T> => {
    const out = { ...now };
    for (const [k, v] of Object.entries(was)) if (!(k in kept) && !(k in out)) out[k] = v;
    return out;
  };
  const thread = before.threads.find(t => t.id === threadId);
  return {
    ...s,
    deleting: s.deleting.filter(id => id !== threadId),
    threads: thread && !s.threads.some(t => t.id === threadId) ? [...s.threads, thread].sort(byActivity) : s.threads,
    tasks: back(s.tasks, before.tasks, without.tasks),
    approvals: back(s.approvals, before.approvals, without.approvals),
    threadLogs: back(s.threadLogs, before.threadLogs, without.threadLogs),
    taskLogs: back(s.taskLogs, before.taskLogs, without.taskLogs),
    drafts: back(s.drafts, before.drafts, without.drafts),
    chips: back(s.chips, before.chips, without.chips),
  };
}

/**
 * A task that is gone (deleted on its own, or a 404): drops it, its approvals and log, and its draft and chips, and keeps
 * it out of later lists and live messages.
 */
export function withoutTask(s: AppState, taskId: string): AppState {
  const deletedTasks = s.deletedTasks.includes(taskId) ? s.deletedTasks : [...s.deletedTasks, taskId];
  const draft = draftKey('task', taskId);
  const held = taskId in s.tasks || taskId in s.taskLogs || Object.keys(s.drafts).some(k => taskDraft(k, taskId)) || draft in s.chips
    || Object.values(s.approvals).some(a => a.taskId === taskId);
  if (!held) return deletedTasks === s.deletedTasks ? s : { ...s, deletedTasks };
  const keep = <T>(r: Record<string, T>, drop: (k: string, v: T) => boolean) =>
    Object.fromEntries(Object.entries(r).filter(([k, v]) => !drop(k, v)));
  return {
    ...s,
    deletedTasks,
    tasks: keep(s.tasks, k => k === taskId),
    approvals: keep(s.approvals, (_k, a) => a.taskId === taskId),
    taskLogs: keep(s.taskLogs, k => k === taskId),
    drafts: keep(s.drafts, k => taskDraft(k, taskId)),
    chips: keep(s.chips, k => k === draft),
  };
}

/**
 * Delete task failed: the task comes back with what withoutTask took, from before (the state when Delete was pressed),
 * and its live messages count again. Anything of it that arrived meanwhile is kept.
 */
export function withTaskDeleteUndone(s: AppState, before: AppState, taskId: string): AppState {
  if (!s.deletedTasks.includes(taskId)) return s;
  const draft = draftKey('task', taskId);
  const back = <T>(now: Record<string, T>, was: Record<string, T>, mine: (k: string, v: T) => boolean): Record<string, T> => {
    const out = { ...now };
    for (const [k, v] of Object.entries(was)) if (mine(k, v) && !(k in out)) out[k] = v;
    return out;
  };
  // Its thread was deleted meanwhile: it stays gone.
  const thread = before.tasks[taskId]?.threadId;
  const tasks = thread && s.deleting.includes(thread) ? s.tasks : back(s.tasks, before.tasks, k => k === taskId);
  return {
    ...s,
    deletedTasks: s.deletedTasks.filter(id => id !== taskId),
    tasks,
    approvals: back(s.approvals, before.approvals, (_k, a) => a.taskId === taskId),
    taskLogs: back(s.taskLogs, before.taskLogs, k => k === taskId),
    drafts: back(s.drafts, before.drafts, k => taskDraft(k, taskId)),
    chips: back(s.chips, before.chips, k => k === draft),
  };
}

/**
 * GET /api/tasks: every task, newest first, at most limit. A task held here but not in it was deleted while this device
 * was away (it missed the thread's task_deleted), when the list surely covers it: it is older than the newest task
 * listed (so it existed when the list was made), and the list is complete or it is no older than the oldest listed.
 */
export function withTaskList(s: AppState, list: readonly TaskInfo[], limit: number): AppState {
  const next = withTasks(s, list);
  if (list.length === 0) return next;
  const listed = new Set(list.map(t => t.id));
  let newest = list[0].createdAt;
  let oldest = list[0].createdAt;
  for (const t of list) {
    if (t.createdAt > newest) newest = t.createdAt;
    if (t.createdAt < oldest) oldest = t.createdAt;
  }
  const complete = list.length < limit;
  const gone = Object.values(next.tasks)
    .filter(t => !listed.has(t.id) && t.createdAt < newest && (complete || t.createdAt >= oldest))
    .map(t => t.id);
  return gone.reduce(withoutTask, next);
}

/** The thread events that delete tasks: each drops its task (a page fetched, or a live event). */
function withTaskDeletions(s: AppState, events: readonly StoredEvent<ThreadEventBody>[]): AppState {
  let next = s;
  for (const e of events) if (e.body.type === 'task_deleted') next = withoutTask(next, e.body.taskId);
  return next;
}

export function withTasks(s: AppState, tasks: readonly TaskInfo[]): AppState {
  let taskLogs = s.taskLogs;
  const next = { ...s.tasks };
  for (const t of tasks) {
    if (s.deleting.includes(t.threadId) || s.deletedTasks.includes(t.id)) continue;
    // A list fetched before a live update can arrive after it (GET /api/tasks on a hello); the coordinator stamps
    // updatedAt on every change, so an older copy never replaces a newer one.
    const held = next[t.id];
    if (held && t.updatedAt < held.updatedAt) continue;
    next[t.id] = t;
    const log = taskLogs[t.id];
    if (log?.stream && !taskBusy(t.state)) taskLogs = { ...taskLogs, [t.id]: withoutStream(log) };
  }
  return { ...s, tasks: next, taskLogs };
}

/**
 * The coordinator's list of pending approvals replaces the ones held as pending (others were decided meanwhile). An
 * approval known to be decided stays decided: a list fetched just before the decision can arrive after it (a hello's
 * refresh racing the offline decisions it sends). An approval that arrived live while the list was on its way
 * (`arrived`, which Sync keeps per refresh) is newer than the list, so it stays as it is.
 */
export function withPendingApprovals(s: AppState, pending: readonly ApprovalInfo[], arrived: ReadonlySet<string> = new Set()): AppState {
  const approvals: Record<string, ApprovalInfo> = {};
  for (const a of Object.values(s.approvals)) if (a.state !== 'pending' || arrived.has(a.id)) approvals[a.id] = a;
  for (const a of pending) if (!approvals[a.id] && !s.deleting.includes(a.threadId) && !s.deletedTasks.includes(a.taskId)) approvals[a.id] = a;
  // The list is every pending approval: a question draft for anything else is for a question decided or gone.
  return withoutSettledQuestions({ ...s, approvals }, id => approvals[id]?.state !== 'pending');
}

export function withThreadPage(s: AppState, threadId: string, page: { events: StoredEvent<ThreadEventBody>[]; lastSeq: number }): AppState {
  const log = withPage(s.threadLogs[threadId] ?? emptyLog<ThreadEventBody>(), page, threadStreamEnd);
  return withTaskDeletions({ ...s, threadLogs: { ...s.threadLogs, [threadId]: log } }, page.events);
}

export function withTaskPage(s: AppState, taskId: string, page: { events: StoredEvent<TaskEventBody>[]; lastSeq: number }): AppState {
  const log = withPage(s.taskLogs[taskId] ?? emptyLog<TaskEventBody>(), page, taskStreamEnd);
  return { ...s, taskLogs: { ...s.taskLogs, [taskId]: log } };
}

export function withDraft(s: AppState, key: string, text: string): AppState {
  if ((s.drafts[key] ?? '') === text) return s;
  const drafts = { ...s.drafts };
  if (text) drafts[key] = text;
  else delete drafts[key];
  return { ...s, drafts };
}

/** Changes a draft's chips; an empty list drops the key. */
export function withChips(s: AppState, key: string, fn: (chips: Chip[]) => Chip[]): AppState {
  const before = s.chips[key] ?? [];
  const after = fn(before);
  if (after === before || (after.length === 0 && before.length === 0)) return s;
  const chips = { ...s.chips };
  if (after.length) chips[key] = after;
  else delete chips[key];
  return { ...s, chips };
}

/** Applies one live message. Logs are only kept for threads and tasks that were opened; others just update cards. */
export function applyLive(s: AppState, m: LiveMessage): { state: AppState; gaps: Gap[] } {
  switch (m.kind) {
    case 'hello':
      return { state: s, gaps: [] };
    case 'thread_event': {
      if (s.deleting.includes(m.threadId)) return { state: s, gaps: [] };
      const gaps: Gap[] = [];
      let next = s;
      const thread = s.threads.find(t => t.id === m.threadId);
      if (thread) next = withThread(next, { ...thread, lastSeq: Math.max(thread.lastSeq, m.event.seq), updatedAt: m.event.at });
      else gaps.push({ kind: 'threads' });
      const log = next.threadLogs[m.threadId];
      if (log) {
        const r = withPushed(log, m.event, threadStreamEnd);
        if (r.gap) gaps.push({ kind: 'thread', id: m.threadId });
        next = { ...next, threadLogs: { ...next.threadLogs, [m.threadId]: r.log } };
      }
      return { state: withTaskDeletions(next, [m.event]), gaps };
    }
    case 'task_event': {
      const log = s.taskLogs[m.taskId];
      if (!log) return { state: s, gaps: [] };
      const r = withPushed(log, m.event, taskStreamEnd);
      return { state: { ...s, taskLogs: { ...s.taskLogs, [m.taskId]: r.log } }, gaps: r.gap ? [{ kind: 'task', id: m.taskId }] : [] };
    }
    case 'task_delta': {
      const log = s.taskLogs[m.taskId];
      return { state: log ? { ...s, taskLogs: { ...s.taskLogs, [m.taskId]: withDelta(log, m.text) } } : s, gaps: [] };
    }
    case 'thread_delta': {
      const log = s.threadLogs[m.threadId];
      return { state: log ? { ...s, threadLogs: { ...s.threadLogs, [m.threadId]: withDelta(log, m.text) } } : s, gaps: [] };
    }
    case 'thread':
      return { state: withThread(s, m.thread), gaps: [] };
    case 'groups':
      return { state: { ...s, groups: m.groups }, gaps: [] };
    case 'thread_deleted':
      return { state: withDeleted(s, m.threadId), gaps: [] };
    case 'task':
      return { state: withTasks(s, [m.task]), gaps: [] };
    case 'machine':
      return { state: { ...s, machines: [...s.machines.filter(x => x.name !== m.machine.name), m.machine].sort((a, b) => a.name.localeCompare(b.name)) }, gaps: [] };
    case 'approval':
      if (s.deleting.includes(m.approval.threadId) || s.deletedTasks.includes(m.approval.taskId)) return { state: s, gaps: [] };
      return { state: withApproval(s, m.approval), gaps: [] };
    case 'usage':
      return { state: { ...s, usage: withUsage(s.usage, m.usage) }, gaps: [] };
    case 'cat':
      return { state: s, gaps: [] };
  }
}

/** The current state for React (useSyncExternalStore). */
export class Store {
  #state: AppState;
  readonly #listeners = new Set<() => void>();

  constructor(state: AppState) { this.#state = state; }

  get = (): AppState => this.#state;

  set(update: (s: AppState) => AppState): void {
    const next = update(this.#state);
    if (next === this.#state) return;
    this.#state = next;
    for (const l of this.#listeners) l();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };
}
