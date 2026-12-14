import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { TaskInfo, ThreadInfo } from '@switchboard/protocol';
import { useApp, useServices } from '../app.ts';
import { routerPlaceholder } from '../composer.ts';
import { routerStateLabel } from '../format.ts';
import { ROUTER_TAB, type Route } from '../route.ts';
import { rightGroupTask, tabAfterClosing, threadTasks, visibleTabs } from '../tabs.ts';
import { workspaceSubline } from '../tree.ts';
import { closedTabs, closeTab, reopenTab, rightTasks, usePref } from '../ui.ts';
import { withEntry } from '../prefs.ts';
import { useTaskActions, useThreadActions } from './actions.tsx';
import { CompanionSlot } from './CompanionSlot.tsx';
import { Icon } from './Icons.tsx';
import { MoreMenu } from './Menu.tsx';
import { TabStrip } from './TabStrip.tsx';
import { TaskPane } from './TaskPane.tsx';
import { ThreadPane } from './ThreadPane.tsx';
import { TitleTopBar } from './TopBar.tsx';

// A thread's workspace (HANDOFF-B §1, §4): the Router tab and a tab per task. On Compact and Medium one tab shows at a
// time under the top bar and the tab strip (WorkspaceHead). On Wide and Desktop the Router group and the task group sit
// side by side, and the task group shows the task D3 picks.

export interface Workspace {
  threadId: string | null;
  thread: ThreadInfo | undefined;
  /** The route's tab: ROUTER_TAB or a task id. */
  tab: string;
  /** Every task of the thread, oldest first. */
  tasks: TaskInfo[];
  /** The task tabs on show. */
  visible: TaskInfo[];
  /** The task the task pane shows, or null (Router tab on Compact and Medium; the empty state on Wide and Desktop). */
  taskId: string | null;
  select: (tab: string) => void;
  close: (taskId: string) => void;
  /** The Router tab's middle click: leave the thread for Home (the thread and its tasks are untouched). */
  closeRouter: () => void;
}

export function useWorkspace(route: Route, split: boolean): Workspace {
  const { router, sync } = useServices();
  const routeTask = route.name === 'task' ? route.taskId : null;
  const threadId = useApp(s => (route.name === 'thread' ? route.threadId : routeTask ? s.tasks[routeTask]?.threadId ?? null : null));
  const tab = route.name === 'thread' ? route.tab : routeTask ?? ROUTER_TAB;
  const thread = useApp(s => (threadId ? s.threads.find(t => t.id === threadId) : undefined));
  const allTasks = useApp(s => s.tasks);
  const closed = usePref(closedTabs);
  const remembered = usePref(rightTasks);
  const tasks = useMemo(() => (threadId ? threadTasks(Object.values(allTasks), threadId) : []), [allTasks, threadId]);
  const closedHere = threadId ? closed[threadId] : undefined;
  const visible = useMemo(() => visibleTabs(tasks, closedHere ?? [], tab === ROUTER_TAB ? null : tab), [tasks, closedHere, tab]);
  const taskId = split
    ? rightGroupTask({ tab, visible, remembered: threadId ? remembered[threadId] ?? null : null })
    : tab === ROUTER_TAB ? null : tab;

  // The thread and its tasks, for the tab strip, whichever tab is open (the Router pane may not be on screen).
  useEffect(() => { if (threadId) sync.openThread(threadId).catch(() => {}); }, [sync, threadId]);

  // The open thread was deleted (here or on another device, plan 7 P3): back to the tree, in place of its address.
  const known = useRef<string | null>(null);
  useEffect(() => {
    if (thread) { known.current = thread.id; return; }
    if (threadId && known.current === threadId) { known.current = null; router.go({ name: 'threads' }, 'replace'); }
  }, [thread, threadId, router]);

  // A task tab that is shown is remembered for the right group (D3) and is open again if it was closed (D4).
  useEffect(() => {
    if (!threadId || tab === ROUTER_TAB) return;
    rightTasks.set(r => withEntry(r, threadId, tab));
    reopenTab(threadId, tab);
  }, [threadId, tab]);

  const select = useCallback((next: string) => {
    if (threadId) router.go({ name: 'thread', threadId, tab: next }, 'replace');
  }, [router, threadId]);

  // The open task was deleted (here or on another device): the tab next to it, as when it is closed. The tabs shown
  // before the delete say where it was.
  const deleted = useApp(s => (tab !== ROUTER_TAB && s.deletedTasks.includes(tab)));
  const shownBefore = useRef<TaskInfo[]>([]);
  useEffect(() => {
    if (!deleted) { shownBefore.current = visible; return; }
    if (threadId) select(tabAfterClosing(shownBefore.current, tab));
  }, [deleted, visible, threadId, tab, select]);
  const close = useCallback((id: string) => {
    if (!threadId) return;
    const showing = tab === id || (split && taskId === id);
    const next = showing ? tabAfterClosing(visible, id) : null;
    closeTab(threadId, id);
    if (tab === id && next) select(next);
  }, [threadId, tab, split, taskId, visible, select]);

  const closeRouter = useCallback(() => router.go({ name: 'threads' }, 'replace'), [router]);

  return { threadId, thread, tab, tasks, visible, taskId, select, close, closeRouter };
}

const routerSubline = (thread: ThreadInfo | undefined, fallback: string) => {
  const note = thread ? routerStateLabel(thread.routerState) : '';
  return note ? <span className="topbar-busy">{thread?.routerState === 'working' && <span className="spinner" aria-hidden="true" />}{note}</span> : fallback;
};

/** Compact and Medium: the top bar (Back, the title and "Router and 3 tasks", ⋯) and the tab strip. Short: one row. */
export function WorkspaceHead({ ws, onBack, short }: { ws: Workspace; onBack: (() => void) | null; short: boolean }) {
  const threadActions = useThreadActions(ws.threadId);
  const taskActions = useTaskActions(ws.taskId, ws.close, true);
  const menu = <MoreMenu label="Thread actions" items={[...threadActions.items, ...taskActions.items]} />;
  const strip = (
    <TabStrip router={{ label: 'Router' }} tasks={ws.visible} active={ws.tab} onSelect={ws.select} onClose={ws.close} onCloseRouter={ws.closeRouter}
      panelId="ws-panel" label="Tabs"
      lead={short && onBack ? <button type="button" className="icon-btn" aria-label="Back to threads" onClick={onBack}><Icon name="back" size={18} /></button> : undefined}
      trail={short ? menu : undefined} />
  );
  return (
    <div className="ws-head">
      {!short && (
        <TitleTopBar lead={onBack ? 'back' : null} onLead={onBack ?? undefined} title={ws.thread?.title ?? 'Thread'}
          subline={routerSubline(ws.thread, workspaceSubline(ws.tasks.length))} actions={menu} />
      )}
      {strip}
      {threadActions.dialog}
      {taskActions.dialog}
    </div>
  );
}

/** The Router tab's pane. Wide: under its own top bar (the drawer button, title, ⋯). Desktop: under a Router tab. */
export function RouterGroup({ ws, kind, onDrawer }: { ws: Workspace; kind: 'single' | 'wide' | 'desktop'; onDrawer: () => void }) {
  const threadActions = useThreadActions(ws.threadId);
  const menu = <MoreMenu label="Thread actions" items={threadActions.items} />;
  const tabId = kind === 'desktop' ? 'tab-router-panel-router' : kind === 'single' ? 'tab-ws-panel-router' : undefined;
  return (
    <>
      {kind === 'wide' && <TitleTopBar lead="menu" onLead={onDrawer} title={ws.thread?.title ?? 'Thread'} subline={routerSubline(ws.thread, 'Router')} actions={menu} />}
      {kind === 'desktop' && (
        <TabStrip router={{ label: `Router · ${ws.thread?.title ?? 'Thread'}` }} tasks={[]} active={ROUTER_TAB} onSelect={() => {}} onClose={() => {}} onCloseRouter={ws.closeRouter}
          panelId="router-panel" label="Router" trail={menu} />
      )}
      <div className="tabpanel" role={tabId ? 'tabpanel' : 'region'} id={kind === 'desktop' ? 'router-panel' : kind === 'single' ? 'ws-panel' : undefined}
        aria-labelledby={tabId} aria-label={tabId ? undefined : 'Router'}>
        {ws.threadId ? <ThreadPane key={ws.threadId} threadId={ws.threadId} openTaskId={ws.taskId} /> : <p className="pane-note">Loading…</p>}
      </div>
      {kind !== 'single' && threadActions.dialog}
    </>
  );
}

/** The task pane. Wide and Desktop: under the task tabs (no Router tab, which the left pane already shows). */
export function TaskGroup({ ws, kind, cat }: {
  ws: Workspace; kind: 'single' | 'wide' | 'desktop';
  /** The cat in the empty group (companionPlace): Wide, not Short. */
  cat: boolean;
}) {
  const split = kind !== 'single';
  const taskActions = useTaskActions(split ? ws.taskId : null, ws.close);
  const panelId = split ? 'task-panel' : 'ws-panel';
  return (
    <>
      {split && ws.visible.length > 0 && (
        <TabStrip router={null} tasks={ws.visible} active={ws.taskId} onSelect={ws.select} onClose={ws.close} panelId="task-panel" label="Tasks"
          trail={<MoreMenu label="Task actions" items={taskActions.items} />} />
      )}
      <div className="tabpanel" role="tabpanel" id={panelId} aria-labelledby={ws.taskId ? `tab-${panelId}-${ws.taskId}` : undefined} aria-label={ws.taskId ? undefined : 'Tasks'}>
        {ws.taskId ? <TaskPane key={ws.taskId} taskId={ws.taskId} /> : <EmptyTaskGroup cat={cat} closed={ws.tasks.length > 0} />}
      </div>
      {taskActions.dialog}
    </>
  );
}

/** The quiet empty state (HANDOFF-B §5 "Empty states"); on Wide it is the cat's place (D12). */
function EmptyTaskGroup({ cat, closed }: { cat: boolean; closed: boolean }) {
  const machines = useApp(s => s.machines);
  return (
    <div className="group-empty">
      <p>{closed ? 'Every task tab is closed. Open one from the tree or the router’s list.' : `No tasks yet. ${routerPlaceholder(machines.map(m => m.name))}.`}</p>
      {/* The cat, 120 px, under the text: on Wide only (Desktop has it in the sidebar). */}
      {cat && <CompanionSlot size="group" />}
    </div>
  );
}
