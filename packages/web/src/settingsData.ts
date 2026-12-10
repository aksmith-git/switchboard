import type { MachineStatus } from '@switchboard/protocol';

// The plain logic behind the Settings sections (plan 7 P9): the status bar's item toggles (WP4's status bar reads
// them), what "Clear the offline cache" removes, the build version in the service worker, and the machine facts.
// Pure (settingsData.test.ts).

/** The status bar's items, in the bar's order, each with its Settings label. */
export const STATUS_ITEMS = [
  { id: 'connection', label: 'Connection and ping' },
  { id: 'machines', label: 'Machines' },
  { id: 'machineStats', label: 'CPU and memory' },
  { id: 'counts', label: 'Task counts' },
  { id: 'spend', label: "Today's spend" },
  { id: 'bell', label: 'Needs you bell' },
  { id: 'fiveHour', label: '5-hour usage' },
  { id: 'weekly', label: 'Weekly usage' },
  { id: 'fable', label: 'Fable usage' },
] as const;

export type StatusItemId = (typeof STATUS_ITEMS)[number]['id'];

/** switchboard.statusItems: an item set to false is hidden; every other item shows. */
export type StatusItems = Readonly<Partial<Record<StatusItemId, boolean>>>;

export function parseStatusItems(raw: unknown): StatusItems {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Partial<Record<StatusItemId, boolean>> = {};
  for (const { id } of STATUS_ITEMS) {
    const v = (raw as Record<string, unknown>)[id];
    if (typeof v === 'boolean') out[id] = v;
  }
  return out;
}

export const statusItemOn = (items: StatusItems, id: StatusItemId): boolean => items[id] !== false;

/** The toggles after switching one item: on is the default, so it is stored only when off. */
export function withStatusItem(items: StatusItems, id: StatusItemId, on: boolean): StatusItems {
  if (statusItemOn(items, id) === on) return items;
  const next = { ...items };
  if (on) delete next[id];
  else next[id] = false;
  return next;
}

/**
 * Kept by "Clear the offline cache": the theme (the one preference it promises to keep), the drafts (text the user is
 * still writing) and approval decisions queued offline (they still have to reach the coordinator).
 */
export const KEPT_KEYS: readonly string[] = ['switchboard.theme', 'switchboard.drafts', 'switchboard.pendingDecisions'];

/** The service worker's cache of API answers (public/sw.js DATA). */
export const DATA_CACHE = 'switchboard-data';

/** Which localStorage keys "Clear the offline cache" removes: this app's own, but the kept ones. */
export function keysToClear(keys: readonly string[]): string[] {
  return keys.filter(k => k.startsWith('switchboard.') && !KEPT_KEYS.includes(k));
}

/** The build version the build writes into sw.js (`const VERSION = '…'`), or null. "dev" outside a build. */
export function swVersion(source: string): string | null {
  return /const VERSION = '([^']*)'/.exec(source)?.[1] ?? null;
}

/** "3 d 4 h", "5 h 12 min", "8 min", "40 s". */
export function uptimeText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d} d ${h} h`;
  if (h > 0) return `${h} h ${m} min`;
  if (m > 0) return `${m} min`;
  return `${s} s`;
}

/** "8.0 of 16.0 GB (50%)". */
export function memoryText(used: number, total: number): string {
  const gb = (b: number) => (b / 1024 ** 3).toFixed(1);
  const pct = total > 0 ? Math.round((used / total) * 100) : 0;
  return `${gb(used)} of ${gb(total)} GB (${pct}%)`;
}

/** The machine's project roots: each root tag with how many projects were found under it, then the listed ones. */
export function rootCounts(m: Pick<MachineStatus, 'projectDetails'>): { root: string | null; count: number }[] {
  const counts = new Map<string | null, number>();
  for (const p of m.projectDetails ?? []) counts.set(p.root, (counts.get(p.root) ?? 0) + 1);
  return [...counts.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
    .map(([root, count]) => ({ root, count }));
}

/**
 * The keyboard shortcuts Settings lists. The @ rows name the configured machines (`@laptop, @server`) and use the first
 * one in their examples; with no machines yet they say `@machine`.
 */
export function shortcuts(machines: readonly string[]): { keys: string; does: string }[] {
  const at = machines.length > 0 ? machines.map(m => `@${m}`).join(', ') : '@machine';
  const one = machines[0] ?? 'machine';
  return [
    { keys: 'Ctrl/Cmd+K', does: 'Command palette: threads, tasks, projects and commands' },
    { keys: '>', does: 'In the palette, first: commands only' },
    { keys: 'Ctrl/Cmd+1…9', does: 'Switch to a tab in the open thread' },
    { keys: 'Enter', does: 'Send (with a keyboard); Shift+Enter makes a new line' },
    { keys: 'Ctrl/Cmd+Enter', does: 'Send, on any device' },
    { keys: '1 / 2 / 3', does: 'Answer the focused (or only) permission card: No, Yes, Always' },
    { keys: at, does: 'At the start of a message: send straight to that machine' },
    { keys: `@${one}/<project>`, does: 'Send to a project on that machine' },
    { keys: '!', does: `After the machine (@${one}!): Bypass mode, asked first` },
    { keys: 'Esc', does: 'Close a menu, the palette, a sheet or the drawer' },
  ];
}
