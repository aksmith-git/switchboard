import type { MachineStatus, SessionInfo } from '@switchboard/protocol';

// Recent sessions as a tree (plan 6 WP4, HANDOFF-B §9): machine → project → sessions, newest first. A session row
// opens in place to its preview with Continue as a copy and Resume here. Pure (sessionTree.test.ts); SessionsTree draws it.
// The protocol does not say where a session came from (CLI, VS Code or Switchboard), so rows carry no VS Code marker.

export type SessionRowKind = 'machine' | 'project' | 'session';

export interface SessionTreeRow {
  /** m:<machine>, p:<machine>/<project> or s:<machine>/<project>/<session id>. */
  id: string;
  kind: SessionRowKind;
  level: 1 | 2 | 3;
  parentId: string | null;
  machine: string;
  project: string | null;
  session: SessionInfo | null;
  expandable: boolean;
  expanded: boolean;
}

export const machineKey = (machine: string): string => `m:${machine}`;
export const projectKey = (machine: string, project: string): string => `p:${machine}/${project}`;
export const sessionKey = (s: Pick<SessionInfo, 'machine' | 'project' | 'sessionId'>): string => `s:${s.machine}/${s.project}/${s.sessionId}`;

/** Whether a row is open when the user has not chosen: machines are, projects and sessions are not. */
export const openByDefault = (id: string): boolean => id.startsWith('m:');

/** Newest first, by last activity (a copy). */
export function newestFirst(sessions: readonly SessionInfo[]): SessionInfo[] {
  return [...sessions].sort((a, b) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity));
}

/**
 * The rows on show, top to bottom. `sessions` gives a project's loaded sessions (null until loaded); `isOpen` says
 * whether a row is expanded. A machine with no projects cannot open.
 */
export function sessionTreeRows(machines: readonly MachineStatus[], sessions: (machine: string, project: string) => readonly SessionInfo[] | null,
  isOpen: (id: string) => boolean): SessionTreeRow[] {
  const rows: SessionTreeRow[] = [];
  for (const m of machines) {
    const mId = machineKey(m.name);
    const mOpen = m.projects.length > 0 && isOpen(mId);
    rows.push({ id: mId, kind: 'machine', level: 1, parentId: null, machine: m.name, project: null, session: null, expandable: m.projects.length > 0, expanded: mOpen });
    if (!mOpen) continue;
    for (const p of m.projects) {
      const pId = projectKey(m.name, p);
      const pOpen = isOpen(pId);
      rows.push({ id: pId, kind: 'project', level: 2, parentId: mId, machine: m.name, project: p, session: null, expandable: true, expanded: pOpen });
      if (!pOpen) continue;
      for (const s of newestFirst(sessions(m.name, p) ?? [])) {
        const sId = sessionKey(s);
        rows.push({ id: sId, kind: 'session', level: 3, parentId: pId, machine: m.name, project: p, session: s, expandable: true, expanded: isOpen(sId) });
      }
    }
  }
  return rows;
}

export type SessionTreeAction =
  | { kind: 'focus'; id: string }
  | { kind: 'expand'; id: string }
  | { kind: 'collapse'; id: string }
  | { kind: 'toggle'; id: string };

/**
 * The WAI-ARIA tree keys: Up / Down, Home / End; Right opens a row or steps into its first child; Left closes it or
 * steps out to its parent; Enter and Space open or close it.
 */
export function sessionTreeKey(rows: readonly SessionTreeRow[], focusedId: string | null, key: string): SessionTreeAction | null {
  if (rows.length === 0) return null;
  const i = Math.max(0, rows.findIndex(r => r.id === focusedId));
  const row = rows[i];
  switch (key) {
    case 'ArrowDown': return i < rows.length - 1 ? { kind: 'focus', id: rows[i + 1].id } : null;
    case 'ArrowUp': return i > 0 ? { kind: 'focus', id: rows[i - 1].id } : null;
    case 'Home': return { kind: 'focus', id: rows[0].id };
    case 'End': return { kind: 'focus', id: rows[rows.length - 1].id };
    case 'ArrowRight': {
      if (!row.expandable) return null;
      if (!row.expanded) return { kind: 'expand', id: row.id };
      const next = rows[i + 1];
      return next && next.parentId === row.id ? { kind: 'focus', id: next.id } : null;
    }
    case 'ArrowLeft':
      if (row.expandable && row.expanded) return { kind: 'collapse', id: row.id };
      return row.parentId ? { kind: 'focus', id: row.parentId } : null;
    case 'Enter':
    case ' ':
      return row.expandable ? { kind: 'toggle', id: row.id } : null;
    default:
      return null;
  }
}

/** Why Resume here is off, or null when it is on. */
export function resumeBlocked(s: Pick<SessionInfo, 'openElsewhere'>): string | null {
  return s.openElsewhere ? 'It changed in the last 2 minutes, so it is probably open somewhere else. Use Continue as a copy instead.' : null;
}

/** The row's title: the session's title, else its last prompt, else "Untitled session", on one line. */
export function sessionTitle(s: Pick<SessionInfo, 'title' | 'lastPrompt'>): string {
  const t = (s.title || s.lastPrompt || '').replace(/\s+/g, ' ').trim();
  return t || 'Untitled session';
}
