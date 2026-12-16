import type { Source, TaskInfo } from '@switchboard/protocol';

// Who started a task, and how the views say so. A task's source is the user, the router, another task (its start_task
// tool: parentTaskId names the starting task) or a script (a REST call without the app's client header). parentTaskId
// is also set on a router handoff (source router): that is "handed off from", not "started by", and is left out here.
// Pure (taskOrigin.test.ts); TaskPane, TaskList and ThreadTree draw it.

export type TaskOrigin =
  /** Started by another task, still here. */
  | { kind: 'task'; parent: TaskInfo }
  /** Started by a task that was deleted since (or is not known here). */
  | { kind: 'deletedTask' }
  | { kind: 'script' };

/** Where a task came from, when that is worth saying: another task or a script; null for the user's and the router's. */
export function taskOrigin(task: Pick<TaskInfo, 'source' | 'parentTaskId'>, tasks: Readonly<Record<string, TaskInfo>>): TaskOrigin | null {
  if (task.source === 'script') return { kind: 'script' };
  if (task.source !== 'task') return null;
  const parent = task.parentTaskId ? tasks[task.parentTaskId] : undefined;
  return parent ? { kind: 'task', parent } : { kind: 'deletedTask' };
}

/** "Started by Fix the login", "Started by a task that was deleted", "Started by a script". */
export function originText(o: TaskOrigin): string {
  if (o.kind === 'task') return `Started by ${o.parent.title}`;
  if (o.kind === 'deletedTask') return 'Started by a task that was deleted';
  return 'Started by a script';
}

/** The short form for a list row: "↳ from <task>", "↳ from a deleted task", "started by a script"; null for the rest. */
export function originShort(task: Pick<TaskInfo, 'source' | 'parentTaskId'> | undefined, tasks: Readonly<Record<string, TaskInfo>>): string | null {
  const o = task ? taskOrigin(task, tasks) : null;
  if (!o) return null;
  if (o.kind === 'task') return `↳ from ${o.parent.title}`;
  if (o.kind === 'deletedTask') return '↳ from a deleted task';
  return 'started by a script';
}

/** Who did something, in a sentence: "Switched to Auto by you / the router / another task / a script". */
export function sourceName(source: Source): string {
  switch (source) {
    case 'user': return 'you';
    case 'router': return 'the router';
    case 'task': return 'another task';
    case 'script': return 'a script';
  }
}

/** Who sent a message, as a heading: You, The router, A task, A script. */
export function speakerName(source: Source): string {
  const s = sourceName(source);
  return source === 'task' ? 'A task' : s[0].toUpperCase() + s.slice(1);
}

/** The chip on a message to a task that the user did not send, or null for the user's own. */
export function messageChip(source: Source): string | null {
  return source === 'user' ? null : `from ${sourceName(source)}`;
}

/**
 * A thread's tasks (oldest first) with each task another task started placed right after its starting task (and that
 * one's earlier children), one level deeper. Tasks whose starter is not in the list keep their place at depth 0.
 */
export function nestTasks<T extends Pick<TaskInfo, 'id' | 'source' | 'parentTaskId'>>(tasks: readonly T[]): Array<{ task: T; depth: number }> {
  const ids = new Set(tasks.map(t => t.id));
  const parentOf = (t: T) => (t.source === 'task' && t.parentTaskId && t.parentTaskId !== t.id && ids.has(t.parentTaskId) ? t.parentTaskId : null);
  const children = new Map<string, T[]>();
  for (const t of tasks) {
    const p = parentOf(t);
    if (p) children.set(p, [...(children.get(p) ?? []), t]);
  }
  const out: Array<{ task: T; depth: number }> = [];
  const placed = new Set<string>();
  const place = (t: T, depth: number) => {
    if (placed.has(t.id)) return;
    placed.add(t.id);
    out.push({ task: t, depth });
    for (const c of children.get(t.id) ?? []) place(c, depth + 1);
  };
  for (const t of tasks) if (!parentOf(t)) place(t, 0);
  // A loop of parents (never expected) still shows every task.
  for (const t of tasks) place(t, 0);
  return out;
}
