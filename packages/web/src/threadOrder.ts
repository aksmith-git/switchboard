import type { GroupInfo, TaskInfo, ThreadInfo } from '@switchboard/protocol';
import type { TreeThread } from './tree.ts';

// How the threads tree is ordered and grouped (plan 7, P3 and P4), all on the client and kept in prefs:
// - sort: recent activity (default), name, created, needs-you first, or manual (the user's own order, kept on the
//   coordinator: threads never placed come first, newest first); pinned threads always come first;
// - group by: the user's groups (default; their order and the empty ones come from the coordinator), the machine or project of each thread's latest task, or none;
// - a PINNED section on top, the groups, the threads in no group, "Started by a script" (threads a REST call made
//   without the app's client header: kept apart from the user's own until they keep one), and a collapsed
//   "Archived (N)" section at the bottom;
// - the breadcrumb's filter: one machine, or one machine's project.
// Pure (threadOrder.test.ts); ThreadTree draws the sections.

export type ThreadSort = 'activity' | 'name' | 'created' | 'needs' | 'manual';
export type ThreadGroupBy = 'group' | 'machine' | 'project' | 'none';

export const SORTS: readonly (readonly [ThreadSort, string])[] = [
  ['activity', 'Recent activity'], ['name', 'Name'], ['created', 'Created'], ['needs', 'Needs you first'],
  ['manual', 'Manual'],
];
export const GROUPINGS: readonly (readonly [ThreadGroupBy, string])[] = [
  ['group', 'Your groups'], ['machine', 'Machine'], ['project', 'Project'], ['none', 'None'],
];

export const parseSort = (raw: unknown): ThreadSort => (SORTS.some(([k]) => k === raw) ? raw as ThreadSort : 'activity');
export const parseGroupBy = (raw: unknown): ThreadGroupBy => (GROUPINGS.some(([k]) => k === raw) ? raw as ThreadGroupBy : 'group');

/** The thread's most recently updated task, or null. */
export function latestTask(n: Pick<TreeThread, 'tasks'>): TaskInfo | null {
  let latest: TaskInfo | null = null;
  for (const t of n.tasks) if (!latest || t.updatedAt > latest.updatedAt) latest = t;
  return latest;
}

/**
 * When the thread was last used: its updatedAt, which the coordinator moves on the user's messages (to the Router or a
 * task) and on each thread event (router replies, new tasks, task results and other thread-worthy states). Not a task's
 * updatedAt: that moves on every output line without a live message, so opening the thread (which fetches its tasks
 * again) would move the thread.
 */
export function lastActivity(n: Pick<TreeThread, 'thread'>): string {
  return n.thread.updatedAt;
}

const byName = (a: ThreadInfo, b: ThreadInfo) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true });

/** Pinned first, then by the sort; ties go to the most recently active, then the id, so the order never flickers. */
export function compareThreads(sort: ThreadSort): (a: TreeThread, b: TreeThread) => number {
  return (a, b) => {
    const pin = Number(b.thread.pinned) - Number(a.thread.pinned);
    if (pin) return pin;
    let c = 0;
    if (sort === 'manual') {
      // Never placed (a new thread, or one that changed list) first; the rest by position.
      const pa = a.thread.position ?? null;
      const pb = b.thread.position ?? null;
      if (pa !== pb) c = pa === null ? -1 : pb === null ? 1 : pa - pb;
    } else if (sort === 'name') c = byName(a.thread, b.thread);
    else if (sort === 'created') c = b.thread.createdAt.localeCompare(a.thread.createdAt);
    else if (sort === 'needs') c = Number(b.needs > 0) - Number(a.needs > 0);
    return c || lastActivity(b).localeCompare(lastActivity(a)) || a.thread.id.localeCompare(b.thread.id);
  };
}

export const sortThreads = (nodes: readonly TreeThread[], sort: ThreadSort): TreeThread[] => [...nodes].sort(compareThreads(sort));

/** The breadcrumb's filter: threads with a task on this machine (and in this project, when given). */
export interface TreeFilter { machine: string; project: string | null }

/** The threads with a matching task, each showing only its matching tasks. Null keeps everything. */
export function filterThreads(nodes: readonly TreeThread[], filter: TreeFilter | null): TreeThread[] {
  if (!filter) return [...nodes];
  const match = (t: TaskInfo) => t.machine === filter.machine && (filter.project === null || t.project === filter.project);
  return nodes.flatMap(n => {
    const tasks = n.tasks.filter(match);
    return tasks.length ? [{ ...n, tasks }] : [];
  });
}

export const filterLabel = (f: TreeFilter): string => (f.project ? `${f.machine} › ${f.project}` : f.machine);

/**
 * pinned: the PINNED section. group / machine / project: a header per name. loose: the threads in no group (or with no
 * task, grouping by machine or project, or every thread with no grouping), without a header. archived: at the bottom.
 */
export type SectionKind = 'pinned' | 'group' | 'machine' | 'project' | 'loose' | 'script' | 'archived';

/** A thread a script made (ThreadInfo.startedBy), until the user keeps it as their own. */
export const isScriptThread = (t: Pick<ThreadInfo, 'startedBy'>): boolean => t.startedBy === 'script';

export const SCRIPT_SECTION_LABEL = 'Started by a script';
export const SCRIPT_SECTION_NOTE = 'Made through the API without the app; check them before trusting them.';

export interface TreeSection {
  /** Unique in the tree: `pinned`, `group:<name>`, `machine:<m>`, `project:<m>/<p>`, `loose`, `script` or `archived`. */
  key: string;
  kind: SectionKind;
  label: string;
  /** Faint text after the label: the thread count, or the project's machine. */
  meta: string | null;
  /** Drawn as a header row (every kind but loose). */
  header: boolean;
  /** The group's name, for a `group` section (Rename group, Delete group). */
  group: string | null;
  /** A line explaining the section, under its header (Started by a script). */
  note?: string;
  nodes: TreeThread[];
}

/** The tree row id of a section's header. Thread and task ids are UUIDs, so these never collide. */
export const sectionRowId = (key: string): string => `section:${key}`;

/** Sections start open, except Archived; what the user chose by hand wins. */
export const sectionOpen = (choice: boolean | undefined, kind: SectionKind): boolean => choice ?? kind !== 'archived';

/** Group names are 1 to 60 characters once trimmed (P3). */
export const GROUP_MAX = 60;
export function cleanGroupName(name: string): string | null {
  const g = name.trim();
  return g && g.length <= GROUP_MAX ? g : null;
}

const byText = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });

/** The groups: the user's, in their order, then any a thread is in that the list has not heard of yet, by name. */
export function existingGroups(threads: readonly ThreadInfo[], groups: readonly GroupInfo[] = []): string[] {
  const names = groups.map(g => g.name);
  const extra = new Set<string>();
  for (const t of threads) { if (t.group && !names.includes(t.group)) extra.add(t.group); }
  return [...names, ...[...extra].sort(byText)];
}

/** `ids` with `id` moved by `delta` places, stopping at either end; the same array when it cannot move. */
export function moveBy<T>(ids: readonly T[], id: T, delta: number): readonly T[] {
  const from = ids.indexOf(id);
  const to = Math.max(0, Math.min(ids.length - 1, from + delta));
  return from < 0 || to === from ? ids : moveTo(ids, id, to);
}

/** `ids` with `id` at index `to` (an index in the result). */
export function moveTo<T>(ids: readonly T[], id: T, to: number): readonly T[] {
  const rest = ids.filter(x => x !== id);
  rest.splice(Math.max(0, Math.min(rest.length, to)), 0, id);
  return rest;
}

const byLabel = (a: TreeSection, b: TreeSection) =>
  a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true }) || (a.meta ?? '').localeCompare(b.meta ?? '');

/** The tree's sections, top to bottom; empty sections are left out, and Archived when showArchived is false (Settings). */
export function treeSections(nodes: readonly TreeThread[], o: {
  sort: ThreadSort; groupBy: ThreadGroupBy; showArchived?: boolean;
  /** The user's groups in order: the order of the group sections, and (with emptyGroups) a header for each, even with no thread. */
  groups?: readonly GroupInfo[]; emptyGroups?: boolean;
}): TreeSection[] {
  const sorted = sortThreads(nodes, o.sort);
  // A script's threads stay out of Pinned and the groups (whatever they say) until the user keeps them; archived, they
  // are archived like any other.
  const archived = sorted.filter(n => !!n.thread.archivedAt);
  const script = sorted.filter(n => !n.thread.archivedAt && isScriptThread(n.thread));
  const live = sorted.filter(n => !n.thread.archivedAt && !isScriptThread(n.thread));
  const pinned = live.filter(n => n.thread.pinned);
  const rest = live.filter(n => !n.thread.pinned);

  const named = new Map<string, TreeSection>();
  const loose: TreeThread[] = [];
  for (const n of rest) {
    const key = sectionFor(n, o.groupBy);
    if (!key) { loose.push(n); continue; }
    let s = named.get(key.key);
    if (!s) { s = { ...key, header: true, nodes: [] }; named.set(key.key, s); }
    s.nodes.push(n);
  }
  if (o.groupBy === 'group' && o.emptyGroups) {
    for (const g of o.groups ?? []) if (!named.has(`group:${g.name}`)) named.set(`group:${g.name}`, { key: `group:${g.name}`, kind: 'group', label: g.name, meta: null, group: g.name, header: true, nodes: [] });
  }
  const place = new Map((o.groups ?? []).map((g, i) => [g.name, i]));
  const rank = (s: TreeSection) => (s.group === null ? Infinity : place.get(s.group) ?? Infinity);
  const groups = [...named.values()].sort((a, b) => rank(a) - rank(b) || byLabel(a, b));
  for (const g of groups) if (g.kind === 'group') g.meta = String(g.nodes.length);

  const out: TreeSection[] = [];
  if (pinned.length) out.push({ key: 'pinned', kind: 'pinned', label: 'Pinned', meta: null, header: true, group: null, nodes: pinned });
  out.push(...groups);
  if (loose.length) out.push({ key: 'loose', kind: 'loose', label: '', meta: null, header: false, group: null, nodes: loose });
  if (script.length) {
    out.push({ key: 'script', kind: 'script', label: SCRIPT_SECTION_LABEL, meta: String(script.length), header: true, group: null, note: SCRIPT_SECTION_NOTE, nodes: script });
  }
  if (archived.length && o.showArchived !== false) out.push({ key: 'archived', kind: 'archived', label: `Archived (${archived.length})`, meta: null, header: true, group: null, nodes: archived });
  return out;
}

function sectionFor(n: TreeThread, by: ThreadGroupBy): Omit<TreeSection, 'header' | 'nodes'> | null {
  if (by === 'group') {
    const g = n.thread.group;
    return g ? { key: `group:${g}`, kind: 'group', label: g, meta: null, group: g } : null;
  }
  if (by === 'none') return null;
  const t = latestTask(n);
  if (!t) return null;
  return by === 'machine'
    ? { key: `machine:${t.machine}`, kind: 'machine', label: t.machine, meta: null, group: null }
    : { key: `project:${t.machine}/${t.project}`, kind: 'project', label: t.project, meta: t.machine, group: null };
}

/** Sections a thread can be dropped into by dragging: Pinned, a group, or the threads in no group. */
export const isDropSection = (key: string): boolean => key === 'pinned' || key === 'loose' || key.startsWith('group:');

/**
 * The labelled places at the bottom of the list while a thread is dragged out of the list `from`: Pin while there is no
 * PINNED section to drop on, and the threads in no group ("Unpin" when not grouping by group) whenever the thread is not
 * already one of them. That list never has a heading, so without this place there would be nothing saying "No group".
 */
export function dropPlaces(sections: readonly Pick<TreeSection, 'kind'>[], groupBy: ThreadGroupBy, from: string): { key: string; label: string }[] {
  const places: { key: string; label: string }[] = [];
  if (from !== 'pinned' && !sections.some(s => s.kind === 'pinned')) places.push({ key: 'pinned', label: 'Pin' });
  if (from !== 'loose') places.push({ key: 'loose', label: groupBy === 'group' ? 'No group' : 'Unpin' });
  return places;
}

/**
 * What dragging a thread into the section `key` changes, or null when it is already there. The two ideas are separate
 * on a thread (pinned, group) but the tree shows a pinned thread only under PINNED, so a drop into a group or the
 * ungrouped threads also unpins, and a drop into PINNED keeps the group (Unpin puts it back).
 */
export function dropChanges(thread: Pick<ThreadInfo, 'pinned' | 'group' | 'archivedAt' | 'startedBy'>, key: string, groupBy: ThreadGroupBy): { pinned?: boolean; group?: string | null } | null {
  // A script's thread moves only through Keep as my thread.
  if (thread.archivedAt || isScriptThread(thread) || !isDropSection(key)) return null;
  if (key === 'pinned') return thread.pinned ? null : { pinned: true };
  if (key === 'loose') {
    // With no grouping, "loose" is every unpinned thread, whatever group it keeps.
    const group = groupBy === 'group' ? null : undefined;
    if (!thread.pinned && (group === undefined || (thread.group ?? null) === null)) return null;
    return { pinned: false, ...(group === undefined ? {} : { group }) };
  }
  const name = key.slice('group:'.length);
  if (!thread.pinned && thread.group === name) return null;
  return { pinned: false, group: name };
}
