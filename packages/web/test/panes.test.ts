import { describe, expect, it } from 'vitest';
import { chooseLayout } from '../src/layout.ts';
import { frameFor, viewFor } from '../src/panes.ts';
import type { Route } from '../src/route.ts';

const thread: Route = { name: 'thread', threadId: '0b6f3f9e-2a4c-4f1e-9b7d-3c2a1e0f9d8c', tab: 'router' };
const task: Route = { name: 'task', taskId: '7a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d' };
const compact = chooseLayout(375, 812);
const medium = chooseLayout(669, 902);
const wide = chooseLayout(951, 620);
const desktop = chooseLayout(1440, 900);

describe('views', () => {
  it('maps routes to the tree, a workspace or a page', () => {
    expect([{ name: 'threads' }, thread, task, { name: 'usage' }, { name: 'settings' }, { name: 'needs' }].map(r => viewFor(r as Route, 'compact')))
      .toEqual(['threads', 'workspace', 'workspace', 'page', 'page', 'threads']);
  });
  it('shows Recent sessions in the Desktop sidebar, beside an empty main area (D13)', () => {
    expect(viewFor({ name: 'sessions' }, 'desktop')).toBe('threads');
    expect(viewFor({ name: 'sessions' }, 'wide')).toBe('page');
  });
});

describe('the frame per layout (HANDOFF-B §4)', () => {
  it('Compact: the tree, or the workspace head over the active tab, or a page; the status bar under each', () => {
    expect(frameFor(compact, 'threads', 'router').panes).toEqual(['side', 'status']);
    expect(frameFor(compact, 'workspace', 'router')).toMatchObject({ panes: ['head', 'router', 'status'], back: true, split: false, drawer: false });
    expect(frameFor(compact, 'workspace', 'task').panes).toEqual(['head', 'task', 'status']);
    expect(frameFor(compact, 'workspace', 'task').areas).toBe('"head" "task" "status"');
    expect(frameFor(compact, 'page', 'router')).toMatchObject({ panes: ['page', 'status'], back: true });
  });

  it('Medium: the tree in a 260 px sidebar beside the same workspace, no Back except on pages', () => {
    const f = frameFor(medium, 'workspace', 'task');
    expect(f).toMatchObject({ panes: ['side', 'head', 'task', 'status'], columns: '260px minmax(0, 1fr)', back: false });
    expect(f.areas).toBe('"side head" "side task" "status status"');
    expect(frameFor(medium, 'page', 'router')).toMatchObject({ panes: ['side', 'page', 'status'], back: true });
  });

  it('Wide: Router and the task group 50 / 50, each half with its own status bar, the tree in a drawer', () => {
    const f = frameFor(wide, 'workspace', 'router');
    expect(f).toMatchObject({
      panes: ['router', 'task', 'status-left', 'status-right'], columns: 'minmax(0, 1fr) minmax(0, 1fr)', drawer: true, split: true,
      areas: '"router task" "status-left status-right"',
    });
    // The task group does not depend on which tab is active, so a tab switch never moves it.
    expect(frameFor(wide, 'workspace', 'task').panes).toEqual(f.panes);
    expect(frameFor(wide, 'threads', 'router')).toMatchObject({ panes: ['side', 'empty', 'status-left', 'status-right'], drawer: false });
    expect(frameFor(wide, 'page', 'router')).toMatchObject({ panes: ['side', 'page', 'status-left', 'status-right'], back: true });
  });

  it('Wide: nothing crosses the fold; a reported fold sets the split and the gap', () => {
    for (const view of ['workspace', 'threads', 'page'] as const) {
      const rows = frameFor(wide, view, 'router').areas.split('" "').map(r => r.replace(/"/g, '').split(' '));
      for (const r of rows) expect(r).toHaveLength(2);
      expect(new Set(rows.map(r => r[0])).has(rows[0][1])).toBe(false);
    }
    const folded = chooseLayout(951, 620, [{ x: 0, y: 0, width: 470, height: 620 }, { x: 481, y: 0, width: 470, height: 620 }]);
    expect(frameFor(folded, 'workspace', 'router')).toMatchObject({ columns: '470px minmax(0, 1fr)', columnGap: 11 });
  });

  it('Desktop: rail, sidebar, Router group, task group and a full-width status bar', () => {
    const f = frameFor(desktop, 'workspace', 'router');
    expect(f).toMatchObject({ panes: ['rail', 'side', 'router', 'task', 'status'], columns: '48px 272px minmax(0, 1fr) minmax(0, 1fr)', split: true });
    expect(f.areas).toBe('"rail side router task" "status status status status"');
    expect(frameFor(desktop, 'threads', 'router').panes).toEqual(['rail', 'side', 'empty', 'status']);
    expect(frameFor(desktop, 'threads', 'router').areas).toBe('"rail side empty empty" "status status status status"');
    expect(frameFor(desktop, 'page', 'router').panes).toEqual(['rail', 'side', 'page', 'status']);
  });

  it('keeps the task pane on screen through a fold from Wide to Compact and back (D5)', () => {
    for (const l of [wide, compact, wide]) expect(frameFor(l, 'workspace', 'task').panes).toContain('task');
  });
});
