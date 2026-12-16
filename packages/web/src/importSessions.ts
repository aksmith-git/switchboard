import type { ImportSessionsBody, MachineStatus, SessionInfo, ThreadInfo } from '@switchboard/protocol';

// The Import screen (ImportPage.tsx): a machine's and project's earlier chats from Claude Code (VS Code, the CLI) and
// Codex, newest first, searched and filtered by where they came from, picked and imported into a new or existing
// thread. Pure (importSessions.test.ts).

export type ImportSource = 'vscode' | 'cli' | 'codex' | 'other';

export const IMPORT_SOURCES: readonly { id: ImportSource | 'all'; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'vscode', label: 'VS Code' }, { id: 'cli', label: 'CLI' }, { id: 'codex', label: 'Codex' }, { id: 'other', label: 'Other' },
];

/** Where a session came from, as the screen groups them: Claude Code in VS Code or the CLI, Codex (any), or other. */
export function importSource(s: Pick<SessionInfo, 'agent' | 'origin'>): ImportSource {
  if (s.agent === 'codex') return 'codex';
  if (s.origin === 'vscode') return 'vscode';
  if (s.origin === 'cli') return 'cli';
  return 'other';
}

/** The row's badge: "VS Code", "CLI", "Codex", "Codex · VS Code", "Switchboard / SDK", "Claude Code". */
export function sourceBadge(s: Pick<SessionInfo, 'agent' | 'origin'>): string {
  const where = s.origin === 'vscode' ? 'VS Code' : s.origin === 'cli' ? 'CLI' : s.origin === 'app' ? 'app' : s.origin === 'sdk' ? (s.agent === 'codex' ? 'exec' : 'Switchboard / SDK') : null;
  if (s.agent === 'codex') return where && where !== 'CLI' ? `Codex · ${where}` : 'Codex';
  return where === 'app' ? 'Desktop' : where ?? 'Claude Code';
}

/** A session's key on the screen (a Claude and a Codex session could share an id). */
export const importKey = (s: Pick<SessionInfo, 'agent' | 'sessionId'>): string => `${s.agent ?? 'claude'}:${s.sessionId}`;

/** The row's title: the session's title, else its last prompt, else "Untitled chat", on one line. */
export function importTitle(s: Pick<SessionInfo, 'title' | 'lastPrompt'>): string {
  const t = (s.title && s.title !== '(untitled)' ? s.title : s.lastPrompt ?? '').replace(/\s+/g, ' ').trim();
  return t || 'Untitled chat';
}

/** Newest first; only the source asked for; every word of the query in the title or the last prompt (any case). */
export function filterSessions(list: readonly SessionInfo[], query: string, source: ImportSource | 'all'): SessionInfo[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return list
    .filter(s => source === 'all' || importSource(s) === source)
    .filter(s => {
      if (!words.length) return true;
      const hay = `${s.title} ${s.lastPrompt ?? ''}`.toLowerCase();
      return words.every(w => hay.includes(w));
    })
    .sort((a, b) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity));
}

/** How many there are of each source (for the filter's labels). */
export function sourceCounts(list: readonly SessionInfo[]): Record<ImportSource | 'all', number> {
  const out: Record<ImportSource | 'all', number> = { all: list.length, vscode: 0, cli: 0, codex: 0, other: 0 };
  for (const s of list) out[importSource(s)]++;
  return out;
}

/** The machines to import from: those with projects, online ones first (an offline one cannot be read). */
export function importMachines(machines: readonly MachineStatus[]): MachineStatus[] {
  return machines.filter(m => m.projects.length > 0).sort((a, b) => Number(b.state === 'online') - Number(a.state === 'online'));
}

/** The threads to import into: not archived, most recently active first. */
export function importThreads(threads: readonly ThreadInfo[]): ThreadInfo[] {
  return threads.filter(t => !t.archivedAt).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

/** NEW_THREAD: the target select's value for a new thread. */
export const NEW_THREAD = 'new';

/** The import request for the picked sessions, in the order they are listed. */
export function importBody(machine: string, project: string, picked: readonly SessionInfo[], target: string): ImportSessionsBody {
  return {
    machine, project, mode: 'auto',
    sessions: picked.map(s => ({ sessionId: s.sessionId, agent: s.agent ?? 'claude' })),
    ...(target !== NEW_THREAD ? { threadId: target } : {}),
  };
}

/** The Import button's text. */
export function importLabel(n: number): string {
  return n === 0 ? 'Import' : `Import ${n} chat${n === 1 ? '' : 's'}`;
}

/** Selection with a toggled key (a copy). At most `max` can be picked: past it the set is returned unchanged. */
export function toggled(picked: ReadonlySet<string>, key: string, max: number): Set<string> {
  const next = new Set(picked);
  if (next.has(key)) next.delete(key);
  else if (next.size < max) next.add(key);
  return next;
}
