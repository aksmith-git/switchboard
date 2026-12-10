import type { Layout, LayoutKind } from './layout.ts';
import type { Route } from './route.ts';

// Direction B's frame for each layout (HANDOFF-B §4): which panes are on screen and the grid that places them. Pure
// (panes.test.ts). App renders every pane as a keyed child of one grid element, placed by grid-area = its id, so a
// pane that stays on screen through a fold, rotation or resize keeps its React state (the task pane keeps its focus,
// its draft and its place); only panes that leave the screen unmount.
//
//   Compact  the threads tree, or a workspace (top bar + tab strip, then the active tab), or a page; the status bar.
//   Medium   the tree in a 260 px sidebar beside the same workspace; the status bar.
//   Wide     the workspace split 50 / 50, Router left and the task group right, each half with its own half of the
//            status bar so nothing crosses the fold; the tree is a drawer. Without a thread: the tree left.
//   Desktop  activity rail, 272 px sidebar, Router group and task group, a full-width status bar.

export type PaneId = 'rail' | 'side' | 'head' | 'router' | 'task' | 'page' | 'empty' | 'status' | 'status-left' | 'status-right';

/** What the main area shows. */
export type View = 'threads' | 'workspace' | 'page';

export interface Frame {
  /** In DOM order (also the focus order). */
  panes: PaneId[];
  /** grid-template-areas, -columns and -rows. */
  areas: string;
  columns: string;
  rows: string;
  /** Book pose: the gap over the fold, in px. */
  columnGap: number;
  /** Wide workspace: the tree is a drawer. */
  drawer: boolean;
  /** The workspace or page top bar has Back (to the threads tree). */
  back: boolean;
  /** Router and the task group side by side (Wide and Desktop workspaces). */
  split: boolean;
}

/** The view for a route. Recent sessions on Desktop is a sidebar view beside the empty main area (D13). */
export function viewFor(route: Route, kind: LayoutKind): View {
  switch (route.name) {
    case 'threads': case 'needs': return 'threads';
    case 'thread': case 'task': return 'workspace';
    case 'sessions': return kind === 'desktop' ? 'threads' : 'page';
    default: return 'page';
  }
}

const rows = (areas: string[][]) => areas.map(r => `"${r.join(' ')}"`).join(' ');

/** tab: which of the workspace's panes is active on Compact and Medium (one at a time there). */
export function frameFor(layout: Pick<Layout, 'kind' | 'fold'>, view: View, tab: 'router' | 'task'): Frame {
  const main: PaneId = view === 'workspace' ? tab : view === 'page' ? 'page' : 'empty';
  const base = { columnGap: 0, drawer: false, back: false, split: false };
  switch (layout.kind) {
    case 'compact': {
      if (view === 'threads') return { ...base, panes: ['side', 'status'], areas: rows([['side'], ['status']]), columns: 'minmax(0, 1fr)', rows: 'minmax(0, 1fr) auto' };
      const head: PaneId[] = view === 'workspace' ? ['head'] : [];
      return {
        ...base, back: true, panes: [...head, main, 'status'], areas: rows([...head.map(h => [h]), [main], ['status']]),
        columns: 'minmax(0, 1fr)', rows: `${head.length ? 'auto ' : ''}minmax(0, 1fr) auto`,
      };
    }
    case 'medium': {
      const head: PaneId[] = view === 'workspace' ? ['head'] : [];
      return {
        ...base, back: view === 'page', panes: ['side', ...head, main, 'status'],
        areas: rows([...head.map(h => ['side', h]), ['side', main], ['status', 'status']]),
        columns: '260px minmax(0, 1fr)', rows: `${head.length ? 'auto ' : ''}minmax(0, 1fr) auto`,
      };
    }
    case 'wide': {
      const columns = layout.fold ? `${layout.fold.divider}px minmax(0, 1fr)` : 'minmax(0, 1fr) minmax(0, 1fr)';
      const columnGap = layout.fold?.gap ?? 0;
      const [left, right]: PaneId[] = view === 'workspace' ? ['router', 'task'] : ['side', main];
      return {
        ...base, columnGap, columns, rows: 'minmax(0, 1fr) auto', drawer: view === 'workspace', back: view === 'page', split: view === 'workspace',
        panes: [left, right, 'status-left', 'status-right'], areas: rows([[left, right], ['status-left', 'status-right']]),
      };
    }
    case 'desktop': {
      const centre: PaneId[] = view === 'workspace' ? ['router', 'task'] : [main, main];
      return {
        ...base, split: view === 'workspace', columns: '48px 272px minmax(0, 1fr) minmax(0, 1fr)', rows: 'minmax(0, 1fr) auto',
        panes: ['rail', 'side', ...new Set(centre), 'status'], areas: rows([['rail', 'side', ...centre], ['status', 'status', 'status', 'status']]),
      };
    }
  }
}
