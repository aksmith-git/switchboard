import { describe, expect, it } from 'vitest';
import type { MachineStatus, SessionInfo, ThreadInfo } from '@switchboard/protocol';
import {
  filterSessions, importBody, importKey, importLabel, importMachines, importSource, importThreads, importTitle, NEW_THREAD, sourceBadge, sourceCounts,
  toggled,
} from '../src/importSessions.ts';

const session = (id: string, minute: number, extra: Partial<SessionInfo> = {}): SessionInfo => ({
  sessionId: id, title: id, lastPrompt: null, lastActivity: `2026-12-08T10:${String(minute).padStart(2, '0')}:00.000Z`, sizeBytes: 1,
  machine: 'pc', project: 'demo', openElsewhere: false, ...extra,
});

const list = [
  session('vs', 1, { agent: 'claude', origin: 'vscode', title: 'Fix the invoice total' }),
  session('cli', 9, { agent: 'claude', origin: 'cli', title: 'Write release notes', lastPrompt: 'mention the invoice fix' }),
  session('cx', 5, { agent: 'codex', origin: 'app', title: 'Dark mode' }),
  session('sb', 3, { agent: 'claude', origin: 'sdk', title: 'From a task' }),
  session('old', 2, { title: 'From an older runner' }),
];

describe('import sources', () => {
  it('groups sessions by where they came from and labels them', () => {
    expect(list.map(importSource)).toEqual(['vscode', 'cli', 'codex', 'other', 'other']);
    expect(list.map(sourceBadge)).toEqual(['VS Code', 'CLI', 'Codex · app', 'Switchboard / SDK', 'Claude Code']);
    expect(sourceBadge({ agent: 'codex', origin: 'cli' })).toBe('Codex');
    expect(sourceBadge({ agent: 'codex', origin: 'vscode' })).toBe('Codex · VS Code');
    expect(sourceBadge({ agent: 'codex', origin: null })).toBe('Codex');
    expect(sourceCounts(list)).toEqual({ all: 5, vscode: 1, cli: 1, codex: 1, other: 2 });
  });
});

describe('filterSessions', () => {
  it('lists newest first, by source, and by every word of the search in the title or last prompt', () => {
    expect(filterSessions(list, '', 'all').map(s => s.sessionId)).toEqual(['cli', 'cx', 'sb', 'old', 'vs']);
    expect(filterSessions(list, '', 'codex').map(s => s.sessionId)).toEqual(['cx']);
    expect(filterSessions(list, 'INVOICE', 'all').map(s => s.sessionId)).toEqual(['cli', 'vs']);
    expect(filterSessions(list, 'invoice notes', 'all').map(s => s.sessionId)).toEqual(['cli']);
    expect(filterSessions(list, 'invoice', 'vscode').map(s => s.sessionId)).toEqual(['vs']);
    expect(filterSessions(list, 'nothing like it', 'all')).toEqual([]);
  });
});

describe('the rest of the screen', () => {
  it('keys, titles and labels', () => {
    expect(importKey(list[2])).toBe('codex:cx');
    expect(importKey(list[4])).toBe('claude:old');
    expect(importTitle({ title: '(untitled)', lastPrompt: ' carry\n on ' })).toBe('carry on');
    expect(importTitle({ title: '', lastPrompt: null })).toBe('Untitled chat');
    expect([0, 1, 3].map(importLabel)).toEqual(['Import', 'Import 1 chat', 'Import 3 chats']);
  });

  it('builds the request for a new or an existing thread', () => {
    expect(importBody('pc', 'demo', [list[2], list[4]], NEW_THREAD)).toEqual({
      machine: 'pc', project: 'demo', mode: 'auto', sessions: [{ sessionId: 'cx', agent: 'codex' }, { sessionId: 'old', agent: 'claude' }],
    });
    expect(importBody('pc', 'demo', [list[0]], 'th-1').threadId).toBe('th-1');
  });

  it('toggles a pick, up to a limit', () => {
    let s = toggled(new Set(), 'a', 2);
    s = toggled(s, 'b', 2);
    expect([...toggled(s, 'c', 2)]).toEqual(['a', 'b']);
    expect([...toggled(s, 'a', 2)]).toEqual(['b']);
  });

  it('offers machines with projects, online first, and threads not archived, newest first', () => {
    const m = (name: string, state: MachineStatus['state'], projects: string[]) => ({ name, state, projects }) as MachineStatus;
    expect(importMachines([m('a', 'offline', ['x']), m('b', 'online', []), m('c', 'online', ['y'])]).map(x => x.name)).toEqual(['c', 'a']);
    const t = (id: string, updatedAt: string, archivedAt: string | null = null) => ({ id, updatedAt, archivedAt }) as ThreadInfo;
    expect(importThreads([t('1', '2026-12-01'), t('2', '2026-12-03'), t('3', '2026-12-04', '2026-12-05')]).map(x => x.id)).toEqual(['2', '1']);
  });
});
