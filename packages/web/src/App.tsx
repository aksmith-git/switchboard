import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { clearFocusedPane, restoreFocusedPane, setWorkspacePanes, useActivePane } from './activePane.ts';
import { useApp, useKeyboardInset, useLayout, useRoute, useServices } from './app.ts';
import { errorText } from './api.ts';
import { companionPlace } from './layout.ts';
import { HAS_CAT_MODEL } from './companion/model.ts';
import { navDirection } from './navAnim.ts';
import { frameFor, viewFor, type PaneId } from './panes.ts';
import type { FocusedPane } from './usageBars.ts';
import { withEntry } from './prefs.ts';
import { isPage, resolveRoute, ROUTER_TAB, routePath, type Page, type Route } from './route.ts';
import { isEdgeSwipe } from './scroll.ts';
import { withThread } from './store.ts';
import { tabForNumber } from './tabs.ts';
import { collapsedViews, onRevealTree } from './ui.ts';
import { ActivityRail, type RailItem } from './components/ActivityRail.tsx';
import { Home, type HomeActions } from './components/Home.tsx';
import { NeedsSheet } from './components/NeedsYou.tsx';
import { PageScreen } from './components/PageScreen.tsx';
import { revealMachine } from './components/Pages.tsx';
import { Sidebar, type SideMode } from './components/Sidebar.tsx';
import { StatusBar, type StatusActions } from './components/StatusBar.tsx';
import { ThreadsScreen } from './components/ThreadsScreen.tsx';
import { BulkHost } from './components/BulkActions.tsx';
import { TaskDeleteHost, ThreadDeleteHost } from './components/actions.tsx';
import { CommandPalette } from './components/CommandPalette.tsx';
import { ViewerHost } from './components/Viewer.tsx';
import { RouterGroup, TaskGroup, useWorkspace, WorkspaceHead } from './components/Workspace.tsx';
import { useSwipeBack } from './components/useSwipeBack.ts';

/**
 * The shell (HANDOFF-B §4). Every pane is a keyed child of one grid element, placed by its grid area (panes.ts), so a
 * pane that stays on screen through a fold, rotation or resize keeps its React state: the task pane keeps its focus,
 * draft and place when the open Duo folds to Compact. The layout comes from the window size alone (layout.ts), the
 * panes from the route.
 */
export function App() {
  const { api, store, router } = useServices();
  const layout = useLayout();
  const route = useRoute();
  const [drawer, setDrawer] = useState(false);
  const [switcher, setSwitcher] = useState(false);
  const [sideMode, setSideMode] = useState<SideMode>(route.name === 'sessions' ? 'sessions' : 'threads');
  const [error, setError] = useState<string | null>(null);
  const touch = useRef<{ x: number; y: number } | null>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  useKeyboardInset();

  // A task route (a notification's /tasks/<id>) becomes its thread's tab once the task is known (D2, D15).
  const taskThread = useApp(s => (route.name === 'task' ? s.tasks[route.taskId]?.threadId ?? null : null));
  useEffect(() => {
    if (route.name === 'task' && taskThread) router.go(resolveRoute(route, taskThread), 'replace');
  }, [route, taskThread, router]);

  // The Needs you sheet (/needs) draws over the screen it was opened from. On Desktop the bell opens the sidebar view.
  const under = useRef<Route>({ name: 'threads' });
  if (route.name !== 'needs') under.current = route;
  const desktop = layout.kind === 'desktop';
  const openNeedsView = () => {
    setSideMode('threads');
    collapsedViews.set(v => withEntry(v, 'needs', undefined));
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-view="needs"] .sideview-head')?.focus());
  };
  useEffect(() => {
    if (desktop && route.name === 'needs') { router.go(under.current, 'replace'); openNeedsView(); }
  });
  useEffect(() => { if (desktop && route.name === 'sessions') setSideMode('sessions'); }, [desktop, route.name]);
  const shown = route.name === 'needs' ? under.current : route;

  const view = viewFor(shown, layout.kind);
  const split = view === 'workspace' && (layout.kind === 'wide' || layout.kind === 'desktop');
  const ws = useWorkspace(shown, split);
  // The Usage view follows the pane being worked in (activePane.ts): the task group's task, and a new route clears the
  // pane last used.
  useEffect(() => setWorkspacePanes(split, ws.taskId), [split, ws.taskId]);
  const routeKey = JSON.stringify(shown);
  useEffect(() => clearFocusedPane(), [routeKey]);

  // Back to work (route.ts workExit): the thread route last shown and the pane last worked in there. Leaving a page
  // for it restores both: the route brings back the Router and task tabs, the pane goes back into activePane and, on
  // Desktop, focus goes back into it (its composer).
  const focused = useActivePane().focused;
  const work = useRef<{ route: Route; pane: FocusedPane } | null>(null);
  if (shown.name === 'thread') work.current = { route: shown, pane: focused ?? (work.current && routePath(work.current.route) === routePath(shown) ? work.current.pane : null) };
  const restore = useRef<FocusedPane>(null);
  useEffect(() => {
    const pane = restore.current;
    restore.current = null;
    if (!pane || shown.name !== 'thread') return;
    restoreFocusedPane(pane);
    if (!desktop) return;
    requestAnimationFrame(() => {
      const section = document.querySelector<HTMLElement>(`section.pane-${pane}`);
      section?.querySelector<HTMLElement>('.composer-input:not(:disabled)')?.focus();
    });
  }, [routeKey]);
  const toWork = () => {
    restore.current = work.current?.pane ?? null;
    router.toWork(work.current?.route ?? null);
  };
  const frame = frameFor(layout, view, ws.tab === ROUTER_TAB ? 'router' : 'task');

  // The phone slides between the tree and a thread or page (navAnim.ts), and a swipe from the left edge drags the
  // screen back with the finger, with the tree drawn underneath meanwhile (the same keyed 'side' pane it becomes).
  useEffect(() => { router.slide = (from, to) => navDirection(from, to, layout.kind); }, [router, layout.kind]);
  const swipeBack = layout.kind === 'compact' && frame.back;
  const peek = useSwipeBack(shellRef, swipeBack, () => (isPage(shown) ? router.pageBack({ still: true }) : router.up({ still: true })));
  const panes: PaneId[] = peek && !frame.panes.includes('side') ? ['side', ...frame.panes] : frame.panes;

  // The breadcrumb filtered the tree: bring it on screen (P7). Compact: back to the tree. Wide: the drawer, or the tree
  // already on the left. Medium and Desktop: the THREADS view, opened.
  const reveal = useRef<() => void>(() => {});
  reveal.current = () => {
    collapsedViews.set(v => withEntry(v, 'threads', undefined));
    if (layout.kind === 'compact') { if (shown.name !== 'threads') up(); }
    else if (frame.drawer) setDrawer(true);
    else if (desktop) setSideMode('threads');
  };
  useEffect(() => onRevealTree(() => reveal.current()), []);

  useEffect(() => { setDrawer(false); }, [route, layout.kind]);

  // The drawer takes focus when it opens (the tree's current row) and gives it back to its opener when it closes.
  const drawerRef = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (drawer) {
      opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const d = drawerRef.current;
      (d?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ?? d?.querySelector<HTMLElement>('button'))?.focus();
    } else if (opener.current) {
      const a = document.activeElement;
      if (opener.current.isConnected && (!a || a === document.body || drawerRef.current?.contains(a))) opener.current.focus();
      opener.current = null;
    }
  }, [drawer]);

  const up = () => router.up();
  const pageBack = () => { restore.current = work.current?.pane ?? null; router.pageBack(); };
  const goHome = () => router.go({ name: 'threads' });
  const goPage = (page: Page) => router.go({ name: page });
  // + opens the newest untitled thread with nothing in it, when there is one, instead of making another (P3).
  const newThread = async () => {
    setError(null);
    try {
      const t = await api.createThread({ reuseEmpty: true });
      store.set(s => withThread(s, t));
      router.go({ name: 'thread', threadId: t.id, tab: ROUTER_TAB });
    } catch (e) {
      setError(errorText(e));
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); setSwitcher(true); return; }
      if (mod && !e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key) && ws.threadId) {
        const tab = tabForNumber(Number(e.key), ws.visible);
        if (tab) { e.preventDefault(); ws.select(tab); }
        return;
      }
      if (e.key === 'Escape' && !e.defaultPrevented && !switcher) {
        if (drawer) { e.preventDefault(); setDrawer(false); }
        else if (route.name === 'needs') { e.preventDefault(); router.close(under.current); }
        // Esc with nothing open goes Home on Wide and Desktop (P7): not from a text field, a menu or a dialog (the
        // project picker included).
        else if ((layout.kind === 'wide' || layout.kind === 'desktop') && route.name !== 'threads' && !typing(e.target)
          && !document.querySelector('.menu, .modal-backdrop, .sheet-backdrop, .pp-backdrop, .pp-sheet, .viewer')) {
          e.preventDefault();
          goHome();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const openMachine = (machine?: string) => { revealMachine(machine); goPage('settings'); };
  const status: StatusActions = {
    onMachines: openMachine,
    onNeeds: () => (desktop ? openNeedsView() : goPage('needs')),
    onUsage: () => goPage('usage'),
    // Home's Running now list on Wide and Desktop; the threads elsewhere (there is no Home there).
    onRunning: () => {
      if (desktop) setSideMode('threads');
      if (shown.name !== 'threads') goHome();
      if (layout.kind === 'wide' || desktop) {
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const h = document.getElementById('home-running-h');
          h?.scrollIntoView({ block: 'nearest' });
          h?.focus();
        }));
      }
    },
  };
  const home: HomeActions = {
    onNew: () => void newThread(),
    onPalette: () => setSwitcher(true),
    onSettings: () => goPage('settings'),
    onMachine: openMachine,
    onUsage: () => goPage('usage'),
  };
  const selection = { threadId: ws.threadId, taskId: view === 'workspace' ? ws.taskId : null };
  const railActive: RailItem = shown.name === 'usage' || shown.name === 'settings' || shown.name === 'import' ? shown.name : sideMode;
  const pickRail = (item: RailItem) => {
    if (item === 'home') goHome();
    else if (item === 'search') setSwitcher(true);
    else if (item === 'usage' || item === 'settings' || item === 'import') goPage(item);
    else {
      setSideMode(item);
      if (isPage(shown)) toWork();
    }
  };

  /** Home's slot is the main area: `/` on Wide and Desktop (not Recent sessions in the Desktop sidebar). */
  const homeShown = shown.name === 'threads' && (layout.kind === 'wide' || (desktop && sideMode !== 'sessions'));

  const render = (pane: PaneId): ReactNode => {
    switch (pane) {
      case 'rail': return <ActivityRail active={railActive} home={shown.name === 'threads'} onPick={pickRail} />;
      case 'side': return desktop
        ? <Sidebar mode={sideMode} selection={selection} short={layout.short} cat={HAS_CAT_MODEL && companionPlace(layout) === 'view'} onNew={() => void newThread()} />
        : <ThreadsScreen selection={selection} onSearch={() => setSwitcher(true)} onNew={() => void newThread()} onPage={goPage} onHome={goHome}
          overview={layout.kind === 'compact'} />;
      case 'head': return <WorkspaceHead ws={ws} onBack={frame.back ? up : null} short={layout.short} />;
      case 'router': return <RouterGroup ws={ws} kind={split ? layout.kind as 'wide' | 'desktop' : 'single'} onDrawer={() => setDrawer(true)} />;
      case 'task': return <TaskGroup ws={ws} kind={split ? layout.kind as 'wide' | 'desktop' : 'single'} cat={HAS_CAT_MODEL && companionPlace(layout) === 'group'} />;
      case 'page': return isPage(shown) && shown.name !== 'needs' ? <PageScreen page={shown.name} onBack={frame.back ? pageBack : null} /> : null;
      case 'empty':
        if (sideMode === 'sessions' && desktop) return <div className="main-empty"><p>Pick a session to continue it.</p></div>;
        // Home (`/`) on Wide and Desktop: the dashboard (P7).
        if (homeShown) return <Home actions={home} />;
        return <div className="main-empty"><p>Pick a thread, or start one with +.</p></div>;
      case 'status': return <StatusBar part="all" kind={layout.kind} actions={status} />;
      case 'status-left': return <StatusBar part="left" kind={layout.kind} actions={status} />;
      case 'status-right': return <StatusBar part="right" kind={layout.kind} actions={status} />;
    }
  };

  const style = {
    gridTemplateAreas: frame.areas,
    gridTemplateColumns: frame.columns,
    gridTemplateRows: frame.rows,
    columnGap: frame.columnGap ? `${frame.columnGap}px` : undefined,
    ...(layout.stacked ? { '--stack-top': `${layout.stacked.top}px` } : {}),
  } as CSSProperties;
  const classes = ['shell', `layout-${layout.kind}`, `view-${view}`, layout.short && 'short', layout.fold && 'folded', layout.stacked && 'stacked'];

  return (
    <div ref={shellRef} className={classes.filter(Boolean).join(' ')} data-layout={layout.kind} data-short={layout.short} style={style}
      onTouchStart={e => { const t = e.touches[0]; touch.current = swipeBack ? null : { x: t.clientX, y: t.clientY }; }}
      onTouchEnd={e => {
        const start = touch.current;
        touch.current = null;
        const t = e.changedTouches[0];
        if (!start || !isEdgeSwipe(start, { x: t.clientX, y: t.clientY })) return;
        if (frame.drawer) setDrawer(true);
        else if (frame.back && isPage(shown)) pageBack();
        else if (frame.back) up();
      }}>
      {panes.map(p => {
        const beneath = !frame.panes.includes(p);
        return (
          <section key={p} className={`pane pane-${p}${beneath ? ' swipe-under' : ''}`} style={beneath ? undefined : { gridArea: p }}
            aria-label={p === 'empty' && homeShown ? 'Home' : LABELS[p]} aria-hidden={beneath || undefined} inert={beneath || undefined}>
            {render(p)}
          </section>
        );
      })}
      {frame.drawer && (
        <>
          {drawer && <div className="drawer-backdrop" onClick={() => setDrawer(false)} />}
          <section key="side" ref={drawerRef} className={`pane pane-side drawer${drawer ? ' open' : ''}`} aria-label="Sidebar"
            aria-hidden={drawer ? undefined : true} inert={drawer ? undefined : true}>
            {render('side')}
          </section>
        </>
      )}
      {error && <div className="toast" role="alert" onClick={() => setError(null)}>{error}</div>}
      <BulkHost />
      <ThreadDeleteHost />
      <TaskDeleteHost />
      <ViewerHost />
      {route.name === 'needs' && !desktop && <NeedsSheet onClose={() => router.close(under.current)} />}
      {switcher && (
        <CommandPalette context={{ threadId: ws.threadId, tab: ws.threadId ? ws.tab : null }} onClose={() => setSwitcher(false)}
          onNewThread={() => void newThread()} />
      )}
    </div>
  );
}

/** Focus is in a text field: Esc there belongs to the field. */
const typing = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');

const LABELS: Record<PaneId, string> = {
  rail: 'Views', side: 'Sidebar', head: 'Thread', router: 'Router', task: 'Task', page: 'Page', empty: 'Nothing open',
  status: 'Status bar', 'status-left': 'Status bar', 'status-right': 'Status bar, right',
};
