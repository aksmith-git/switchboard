import { describe, expect, it } from 'vitest';
import type { MachineStatus, SessionInfo } from '@switchboard/protocol';
import {
  machineKey, newestFirst, openByDefault, projectKey, resumeBlocked, sessionKey, sessionTitle, sessionTreeKey, sessionTreeRows,
} from '../src/sessionTree.ts';

const machine = (name: string, projects: string[]): MachineStatus => ({
  name, state: 'online', detail: null, hostname: null, os: null, runnerVersion: null, claudeVersion: null, projects, busy: 0,
  routerCapable: false, lastSeen: null, projectDetails: [], stats: null,
});
const session = (id: string, machineName: string, project: string, minute: number, extra: Partial<SessionInfo> = {}): SessionInfo => ({
  sessionId: id, title: id, lastPrompt: null, lastActivity: `2026-12-08T10:${String(minute).padStart(2, '0')}:00.000Z`, sizeBytes: 1,
  machine: machineName, project, openElsewhere: false, ...extra,
});

const machines = [machine('pc', ['demo', 'web']), machine('mac', ['ios']), machine('off', [])];
const lists: Record<string, SessionInfo[]> = {
  'pc/demo': [session('old', 'pc', 'demo', 1), session('new', 'pc', 'demo', 9), session('mid', 'pc', 'demo', 5)],
};
const sessionsOf = (m: string, p: string) => lists[`${m}/${p}`] ?? null;

describe('sessionTreeRows', () => {
  it('lists machines, open ones with their projects, and open projects with their sessions newest first', () => {
    const open = new Set([machineKey('pc'), projectKey('pc', 'demo')]);
    const rows = sessionTreeRows(machines, sessionsOf, id => open.has(id));
    expect(rows.map(r => r.id)).toEqual([
      'm:pc', 'p:pc/demo', 's:pc/demo/new', 's:pc/demo/mid', 's:pc/demo/old', 'p:pc/web', 'm:mac', 'm:off',
    ]);
    expect(rows.map(r => r.level)).toEqual([1, 2, 3, 3, 3, 2, 1, 1]);
    expect(rows[2]).toMatchObject({ kind: 'session', parentId: 'p:pc/demo', machine: 'pc', project: 'demo', expanded: false });
    expect(rows[1]).toMatchObject({ kind: 'project', parentId: 'm:pc', expanded: true, expandable: true });
  });

  it('a machine with no projects cannot open, even when asked to', () => {
    const rows = sessionTreeRows(machines, sessionsOf, () => true);
    const off = rows.find(r => r.id === 'm:off')!;
    expect(off).toMatchObject({ expandable: false, expanded: false });
  });

  it('an open project whose sessions are not loaded shows no session rows', () => {
    const rows = sessionTreeRows([machine('mac', ['ios'])], sessionsOf, () => true);
    expect(rows.map(r => r.id)).toEqual(['m:mac', 'p:mac/ios']);
  });
});

describe('keys', () => {
  const open = new Set(['m:pc', 'p:pc/demo']);
  const rows = sessionTreeRows(machines, sessionsOf, id => open.has(id));

  it('Up and Down step; Home and End jump', () => {
    expect(sessionTreeKey(rows, 'm:pc', 'ArrowDown')).toEqual({ kind: 'focus', id: 'p:pc/demo' });
    expect(sessionTreeKey(rows, 'm:pc', 'ArrowUp')).toBeNull();
    expect(sessionTreeKey(rows, 'm:off', 'ArrowDown')).toBeNull();
    expect(sessionTreeKey(rows, 's:pc/demo/mid', 'Home')).toEqual({ kind: 'focus', id: 'm:pc' });
    expect(sessionTreeKey(rows, 'm:pc', 'End')).toEqual({ kind: 'focus', id: 'm:off' });
  });

  it('Right opens a closed row, then steps into its first child', () => {
    expect(sessionTreeKey(rows, 'p:pc/web', 'ArrowRight')).toEqual({ kind: 'expand', id: 'p:pc/web' });
    expect(sessionTreeKey(rows, 'p:pc/demo', 'ArrowRight')).toEqual({ kind: 'focus', id: 's:pc/demo/new' });
    expect(sessionTreeKey(rows, 's:pc/demo/new', 'ArrowRight')).toEqual({ kind: 'expand', id: 's:pc/demo/new' });
    expect(sessionTreeKey(rows, 'm:off', 'ArrowRight')).toBeNull();
  });

  it('Right on an open row with nothing loaded under it does nothing', () => {
    const r = sessionTreeRows([machine('mac', ['ios'])], sessionsOf, () => true);
    expect(sessionTreeKey(r, 'p:mac/ios', 'ArrowRight')).toBeNull();
  });

  it('Left closes an open row, else steps out to the parent', () => {
    expect(sessionTreeKey(rows, 'p:pc/demo', 'ArrowLeft')).toEqual({ kind: 'collapse', id: 'p:pc/demo' });
    expect(sessionTreeKey(rows, 's:pc/demo/mid', 'ArrowLeft')).toEqual({ kind: 'focus', id: 'p:pc/demo' });
    expect(sessionTreeKey(rows, 'p:pc/web', 'ArrowLeft')).toEqual({ kind: 'focus', id: 'm:pc' });
    expect(sessionTreeKey(rows, 'm:mac', 'ArrowLeft')).toBeNull();
  });

  it('Enter and Space toggle an expandable row', () => {
    expect(sessionTreeKey(rows, 's:pc/demo/old', 'Enter')).toEqual({ kind: 'toggle', id: 's:pc/demo/old' });
    expect(sessionTreeKey(rows, 'm:pc', ' ')).toEqual({ kind: 'toggle', id: 'm:pc' });
    expect(sessionTreeKey(rows, 'm:off', 'Enter')).toBeNull();
    expect(sessionTreeKey(rows, 'm:pc', 'a')).toBeNull();
    expect(sessionTreeKey([], null, 'ArrowDown')).toBeNull();
  });
});

describe('helpers', () => {
  it('newestFirst sorts a copy', () => {
    const list = lists['pc/demo'];
    expect(newestFirst(list).map(s => s.sessionId)).toEqual(['new', 'mid', 'old']);
    expect(list[0].sessionId).toBe('old');
  });

  it('machines open by default; projects and sessions do not', () => {
    expect(openByDefault('m:pc')).toBe(true);
    expect(openByDefault('p:pc/demo')).toBe(false);
    expect(openByDefault(sessionKey({ machine: 'pc', project: 'demo', sessionId: 'x' }))).toBe(false);
  });

  it('Resume here is blocked, with a reason, only when the session is open elsewhere', () => {
    expect(resumeBlocked({ openElsewhere: false })).toBeNull();
    expect(resumeBlocked({ openElsewhere: true })).toMatch(/open somewhere else\. Use Continue as a copy instead\.$/);
  });

  it('a title falls back to the last prompt, then to "Untitled session", on one line', () => {
    expect(sessionTitle({ title: 'Fix the build', lastPrompt: 'x' })).toBe('Fix the build');
    expect(sessionTitle({ title: '', lastPrompt: 'run\n  the tests' })).toBe('run the tests');
    expect(sessionTitle({ title: ' ', lastPrompt: null })).toBe('Untitled session');
  });
});
