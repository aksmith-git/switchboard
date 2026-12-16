import { fuzzyScore } from './fuzzy.ts';

// The command palette (Ctrl/Cmd+K, plan 7 P10), grown from the thread switcher: one input over grouped results:
// threads, tasks, projects ("New task on pc in demo…") and commands. A leading ">" keeps only the commands, as in VS
// Code. Pure (palette.test.ts): which items match and in what order; CommandPalette builds the items and runs them.

export type PaletteGroup = 'thread' | 'task' | 'project' | 'command';

export const GROUP_ORDER: readonly PaletteGroup[] = ['thread', 'task', 'project', 'command'];

export const GROUP_LABEL: Record<PaletteGroup, string> = { thread: 'Threads', task: 'Tasks', project: 'Projects', command: 'Commands' };

export interface PaletteItem {
  /** Unique across the palette. */
  id: string;
  group: PaletteGroup;
  label: string;
  /** The muted text on the right (a thread's meta, a task's thread, a command's shortcut). */
  detail?: string;
  /** More text that matches the query but is not shown in the label (a project's name and machine, a command's aliases). */
  keywords?: string;
}

/** How many of each group show at most. With an empty query, tasks and projects stay hidden (there are hundreds). */
export const GROUP_LIMIT: Record<PaletteGroup, number> = { thread: 8, task: 6, project: 6, command: 20 };

export interface PaletteQuery { commandsOnly: boolean; text: string }

/** A leading ">" (after any spaces) asks for commands only; the rest is the query. */
export function parsePaletteQuery(raw: string): PaletteQuery {
  const t = raw.trimStart();
  if (t.startsWith('>')) return { commandsOnly: true, text: t.slice(1).trim() };
  return { commandsOnly: false, text: raw.trim() };
}

export interface PaletteSection { group: PaletteGroup; items: PaletteItem[] }

function itemScore(q: string, item: PaletteItem): number | null {
  const byLabel = fuzzyScore(q, item.label);
  const byKeywords = item.keywords ? fuzzyScore(q, item.keywords) : null;
  if (byLabel === null && byKeywords === null) return null;
  return Math.max(byLabel ?? -Infinity, byKeywords === null ? -Infinity : byKeywords - 1);
}

/**
 * The sections to show, in order. Empty query: the threads (as given, most recently active first) and every command.
 * ">": the commands only, filtered by what follows. Otherwise each group's matches best first (ties keep the given
 * order), and the groups ordered by their best match, ties in GROUP_ORDER.
 */
export function paletteSections(items: readonly PaletteItem[], raw: string, limits: Record<PaletteGroup, number> = GROUP_LIMIT): PaletteSection[] {
  const { commandsOnly, text } = parsePaletteQuery(raw);
  const pool = commandsOnly ? items.filter(i => i.group === 'command') : items;
  if (!text) {
    const shown = commandsOnly ? (['command'] as const) : (['thread', 'command'] as const);
    return shown
      .map(group => ({ group, items: pool.filter(i => i.group === group).slice(0, limits[group]) }))
      .filter(s => s.items.length > 0);
  }
  const sections: { group: PaletteGroup; items: PaletteItem[]; best: number }[] = [];
  for (const group of GROUP_ORDER) {
    const scored: { item: PaletteItem; score: number; i: number }[] = [];
    pool.forEach((item, i) => {
      if (item.group !== group) return;
      const score = itemScore(text, item);
      if (score !== null) scored.push({ item, score, i });
    });
    if (!scored.length) continue;
    scored.sort((a, b) => b.score - a.score || a.i - b.i);
    sections.push({ group, items: scored.slice(0, limits[group]).map(s => s.item), best: scored[0].score });
  }
  return sections
    .sort((a, b) => b.best - a.best || GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group))
    .map(({ group, items: list }) => ({ group, items: list }));
}

/** The sections' items in display order, for the arrow keys and aria-activedescendant. */
export const flatItems = (sections: readonly PaletteSection[]): PaletteItem[] => sections.flatMap(s => s.items);

/** The palette's commands, with the conditions under which each one is offered. */
export interface CommandContext {
  /** A thread is open (its workspace is on screen). */
  thread: boolean;
  /** The open tab: the Router tab or a task's. */
  tab: 'router' | 'task' | null;
}

export interface CommandSpec { id: string; label: string; detail?: string; keywords?: string; when?: (c: CommandContext) => boolean }

export const COMMANDS: readonly CommandSpec[] = [
  { id: 'new-thread', label: 'New thread', keywords: 'create add start' },
  { id: 'go-home', label: 'Go home', keywords: 'threads main start screen' },
  { id: 'open-settings', label: 'Open settings', keywords: 'preferences options' },
  { id: 'toggle-theme', label: 'Toggle theme', keywords: 'dark light mode appearance' },
  { id: 'archive-thread', label: 'Archive this thread', when: c => c.thread },
  { id: 'rename-thread', label: 'Rename this thread', when: c => c.thread },
  { id: 'export-thread', label: 'Export this thread as markdown', keywords: 'download save md transcript', when: c => c.thread },
  { id: 'model', label: 'Model ▸', keywords: 'fable opus sonnet haiku', when: c => c.tab !== null },
  { id: 'effort', label: 'Effort ▸', keywords: 'low medium high xhigh max thinking', when: c => c.tab !== null },
  { id: 'open-usage', label: 'Open usage', keywords: 'limits quota spend' },
  { id: 'open-sessions', label: 'Open sessions', keywords: 'recent history resume continue' },
  { id: 'open-import', label: 'Import chats', keywords: 'import codex vscode vs code cli claude sessions history' },
  // Plan 8, B2: the bulk actions (BulkActions.tsx asks first where B3 says so).
  { id: 'archive-finished', label: 'Archive all finished threads', keywords: 'bulk clean up tidy' },
  { id: 'archive-all', label: 'Archive all threads…', keywords: 'bulk clean up' },
  { id: 'unarchive-all', label: 'Unarchive all threads', keywords: 'bulk restore' },
  { id: 'delete-archived', label: 'Delete all archived threads…', keywords: 'bulk remove clear' },
  { id: 'delete-all', label: 'Delete all threads…', keywords: 'bulk remove clear' },
];

/** The palette's bulk commands and the action each asks BulkHost for. */
export const BULK_COMMANDS = {
  'archive-finished': 'archiveFinished', 'archive-all': 'archiveAll', 'unarchive-all': 'unarchiveAll',
  'delete-archived': 'deleteArchived', 'delete-all': 'deleteAll',
} as const;

/** The commands offered in this context, in their fixed order. Model ▸ and Effort ▸ name what they set. */
export function commandItems(c: CommandContext): PaletteItem[] {
  return COMMANDS.filter(cmd => !cmd.when || cmd.when(c)).map(cmd => ({
    id: `command:${cmd.id}`,
    group: 'command',
    label: cmd.label,
    detail: cmd.id === 'model' || cmd.id === 'effort' ? (c.tab === 'router' ? 'new tasks in this thread' : 'this task') : cmd.detail,
    keywords: cmd.keywords,
  }));
}
