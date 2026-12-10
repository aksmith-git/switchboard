import type { TaskInfo } from '@switchboard/protocol';

// A thread's tabs (plan 6, D3 and D4). Router is pinned first; the thread's tasks follow in creation order. Closing a
// task tab only hides it (it never stops the task); the closed set is kept per thread. A closed tab still shows while
// its task needs the user, and while it is the active tab. Pure (tabs.test.ts); ui.ts keeps the sets in localStorage.

export type TabTask = Pick<TaskInfo, 'id' | 'threadId' | 'state' | 'createdAt' | 'updatedAt'>;

/** Closed task tabs, per thread. */
export type ClosedTabs = Readonly<Record<string, readonly string[]>>;

/** The router tab's id in routes and keys. */
export const ROUTER = 'router';

const byCreation = (a: TabTask, b: TabTask) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

/** The thread's tasks, oldest first. */
export function threadTasks<T extends TabTask>(tasks: Iterable<T>, threadId: string): T[] {
  const out: T[] = [];
  for (const t of tasks) if (t.threadId === threadId) out.push(t);
  return out.sort(byCreation);
}

/** The task tabs on show: not closed, or needing the user, or the active tab. */
export function visibleTabs<T extends TabTask>(tasks: readonly T[], closed: readonly string[], active: string | null): T[] {
  return tasks.filter(t => !closed.includes(t.id) || t.state === 'waiting' || t.id === active);
}

/**
 * The task the right group shows on Wide and Desktop (D3): the route's task; else the one last shown there (kept per
 * thread); else the thread's latest task; else none (the empty state). Only tabs on show count.
 */
export function rightGroupTask(o: { tab: string; visible: readonly TabTask[]; remembered: string | null }): string | null {
  const shown = (id: string | null) => (id && o.visible.some(t => t.id === id) ? id : null);
  if (o.tab !== ROUTER) return o.tab;
  const remembered = shown(o.remembered);
  if (remembered) return remembered;
  let latest: TabTask | null = null;
  for (const t of o.visible) if (!latest || t.updatedAt > latest.updatedAt) latest = t;
  return latest?.id ?? null;
}

/** The tab Ctrl/Cmd+n picks: 1 is Router, 2 the first task tab, and so on. Null when there is no such tab. */
export function tabForNumber(n: number, visible: readonly TabTask[]): string | null {
  if (n === 1) return ROUTER;
  return visible[n - 2]?.id ?? null;
}

/** The tab to show after closing one: the next tab to its right, else the one to its left, else Router. */
export function tabAfterClosing(visible: readonly TabTask[], closing: string): string {
  const i = visible.findIndex(t => t.id === closing);
  const rest = visible.filter(t => t.id !== closing);
  if (i < 0 || rest.length === 0) return ROUTER;
  return rest[Math.min(i, rest.length - 1)].id;
}

export function withClosed(c: ClosedTabs, threadId: string, taskId: string): ClosedTabs {
  const list = c[threadId] ?? [];
  return list.includes(taskId) ? c : { ...c, [threadId]: [...list, taskId] };
}

export function withReopened(c: ClosedTabs, threadId: string, taskId: string): ClosedTabs {
  const list = c[threadId];
  if (!list?.includes(taskId)) return c;
  const next = { ...c };
  const rest = list.filter(id => id !== taskId);
  if (rest.length) next[threadId] = rest;
  else delete next[threadId];
  return next;
}

/**
 * A closed tab whose task needs the user opens again for good (D4), so it is still there after they answer. main.tsx
 * applies this whenever the tasks change. The same object when nothing changes.
 */
export function withWaitingReopened(c: ClosedTabs, tasks: Iterable<TabTask>): ClosedTabs {
  let next = c;
  for (const t of tasks) if (t.state === 'waiting') next = withReopened(next, t.threadId, t.id);
  return next;
}

/** Reads a stored ClosedTabs, dropping anything malformed. */
export function parseClosed(raw: unknown): ClosedTabs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!Array.isArray(v)) continue;
    const ids = v.filter((x): x is string => typeof x === 'string');
    if (ids.length) out[k] = ids;
  }
  return out;
}
