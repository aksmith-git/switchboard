import type { ApprovalInfo, TaskInfo, TaskState, ThreadInfo } from '@switchboard/protocol';
import { threadTasks } from './tabs.ts';
import { nestTasks } from './taskOrigin.ts';

// The threads tree (HANDOFF-B §5 "Tree", plan 6 D6): each thread with its tasks, how many things in it need the user,
// and the glyph of its latest state; the rows on show for the expanded threads; and what the arrow keys do. Pure
// (tree.test.ts); ThreadTree draws it.

export interface TreeThread {
  thread: ThreadInfo;
  /** Oldest first, like the tabs, except that a task another task started comes right after it (nestTasks). */
  tasks: TaskInfo[];
  /** Open approvals in the thread. */
  needs: number;
  /** The state of the thread's most recently updated task, or null when it has none. */
  latest: TaskState | null;
}

/** Open approvals per thread. */
export function needsByThread(approvals: Readonly<Record<string, ApprovalInfo>>): Map<string, number> {
  const n = new Map<string, number>();
  for (const a of Object.values(approvals)) if (a.state === 'pending') n.set(a.threadId, (n.get(a.threadId) ?? 0) + 1);
  return n;
}

/** Every open approval: the status bar's bell count. */
export function needsTotal(approvals: Readonly<Record<string, ApprovalInfo>>): number {
  let n = 0;
  for (const a of Object.values(approvals)) if (a.state === 'pending') n++;
  return n;
}

/** threads in their order (most recently active first). */
export function buildTree(threads: readonly ThreadInfo[], tasks: Readonly<Record<string, TaskInfo>>,
  approvals: Readonly<Record<string, ApprovalInfo>>): TreeThread[] {
  const needs = needsByThread(approvals);
  const all = Object.values(tasks);
  return threads.map(thread => {
    const own = nestTasks(threadTasks(all, thread.id)).map(x => x.task);
    let latest: TaskInfo | null = null;
    for (const t of own) if (!latest || t.updatedAt > latest.updatedAt) latest = t;
    return { thread, tasks: own, needs: needs.get(thread.id) ?? 0, latest: latest?.state ?? null };
  });
}

/** "Router and 3 tasks", the workspace's subline. */
export function workspaceSubline(taskCount: number): string {
  if (taskCount === 0) return 'Router';
  return `Router and ${taskCount} task${taskCount === 1 ? '' : 's'}`;
}

/**
 * Whether a thread is expanded in the tree (D6, `png/01` and `png/05`): what the user chose by hand wins; otherwise a
 * thread with tasks that need them starts expanded. Opening a thread never expands it.
 */
export function threadExpanded(choice: boolean | undefined, needs: number): boolean {
  return choice ?? needs > 0;
}

export interface TreeRow {
  /** The thread id, the task id, or a section's row id (`section:<key>`, threadOrder.ts). */
  id: string;
  kind: 'section' | 'thread' | 'task';
  /** The row's thread; '' for a section. */
  threadId: string;
  level: 1 | 2 | 3;
  /** Section and thread rows: whether it is open. */
  expanded: boolean;
  /** Section and thread rows: whether it has rows to show under it. */
  hasChildren: boolean;
  /** The row Left steps out to: a task's thread, a grouped thread's section; null at the top level. */
  parentId: string | null;
}

/** The rows of one thread (and its tasks, when expanded) at a depth. */
function threadRows(rows: TreeRow[], n: TreeThread, isExpanded: (threadId: string) => boolean, parentId: string | null): void {
  const expanded = isExpanded(n.thread.id);
  const level = parentId ? 2 : 1;
  rows.push({ id: n.thread.id, kind: 'thread', threadId: n.thread.id, level, expanded, hasChildren: n.tasks.length > 0, parentId });
  if (expanded) {
    for (const t of n.tasks) {
      rows.push({ id: t.id, kind: 'task', threadId: n.thread.id, level: level === 1 ? 2 : 3, expanded: false, hasChildren: false, parentId: n.thread.id });
    }
  }
}

/** The rows on show, top to bottom. */
export function treeRows(nodes: readonly TreeThread[], isExpanded: (threadId: string) => boolean): TreeRow[] {
  const rows: TreeRow[] = [];
  for (const n of nodes) threadRows(rows, n, isExpanded, null);
  return rows;
}

/** A run of threads under a header row (or at the top level, without one). */
export interface RowSection { rowId: string; header: boolean; nodes: readonly TreeThread[] }

/** The rows on show for sectioned threads (threadOrder.ts): each header, then its threads when it is open. */
export function sectionRows(sections: readonly RowSection[], isExpanded: (threadId: string) => boolean,
  isOpen: (sectionRowId: string) => boolean): TreeRow[] {
  const rows: TreeRow[] = [];
  for (const s of sections) {
    if (!s.header) { for (const n of s.nodes) threadRows(rows, n, isExpanded, null); continue; }
    const open = isOpen(s.rowId);
    rows.push({ id: s.rowId, kind: 'section', threadId: '', level: 1, expanded: open, hasChildren: s.nodes.length > 0, parentId: null });
    if (open) for (const n of s.nodes) threadRows(rows, n, isExpanded, s.rowId);
  }
  return rows;
}

export type TreeAction =
  | { kind: 'focus'; id: string }
  | { kind: 'expand'; id: string }
  | { kind: 'collapse'; id: string }
  | { kind: 'open'; row: TreeRow };

/** The WAI-ARIA tree keys: Up / Down, Home / End, Right opens or steps in, Left closes or steps out, Enter opens. */
export function treeKey(rows: readonly TreeRow[], focusedId: string | null, key: string): TreeAction | null {
  if (rows.length === 0) return null;
  const i = Math.max(0, rows.findIndex(r => r.id === focusedId));
  const row = rows[i];
  switch (key) {
    case 'ArrowDown': return i < rows.length - 1 ? { kind: 'focus', id: rows[i + 1].id } : null;
    case 'ArrowUp': return i > 0 ? { kind: 'focus', id: rows[i - 1].id } : null;
    case 'Home': return { kind: 'focus', id: rows[0].id };
    case 'End': return { kind: 'focus', id: rows[rows.length - 1].id };
    case 'ArrowRight':
      if (row.kind === 'task' || !row.hasChildren) return null;
      return row.expanded ? { kind: 'focus', id: rows[i + 1].id } : { kind: 'expand', id: row.id };
    case 'ArrowLeft':
      if (row.kind !== 'task' && row.expanded && row.hasChildren) return { kind: 'collapse', id: row.id };
      return row.parentId ? { kind: 'focus', id: row.parentId } : null;
    case 'Enter':
    case ' ':
      return { kind: 'open', row };
    default:
      return null;
  }
}
