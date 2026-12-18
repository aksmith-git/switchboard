import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import type { ThreadInfo } from '@switchboard/protocol';
import { useApp, useNow, useServices } from '../app.ts';
import { errorText } from '../api.ts';
import { withEntry } from '../prefs.ts';
import { withPositions, withThread } from '../store.ts';
import { runningSubagents, settledSubagents, shownState } from '../subagents.ts';
import {
  dropChanges, dropPlaces, filterLabel, filterThreads, GROUPINGS, moveBy, sectionOpen, sectionRowId, SORTS, treeSections, type ThreadGroupBy, type TreeSection,
} from '../threadOrder.ts';
import { buildTree, sectionRows, threadExpanded, treeKey, type TreeRow, type TreeThread } from '../tree.ts';
import {
  renamingThread, showArchived, threadGroupBy, threadSort, treeExpanded, treeFilter, treeSections as sectionsPref, useOpenTask, useOpenThread, usePref,
} from '../ui.ts';
import { NewGroupDialog, useGroupActions, useTaskActions, useThreadActions, type ThreadMoves } from './actions.tsx';
import { sectionBulkItems, useBulkMenuItems } from './BulkActions.tsx';
import { anyWaiting, waitingJobs } from '../backgroundJobs.ts';
import { JobBadge } from './BackgroundJobs.tsx';
import { threadStatus } from '../threadStatus.ts';
import { dayString, workMark } from '../park.ts';
import { nestTasks, originShort } from '../taskOrigin.ts';
import { StateGlyph, SubagentBadge } from './Glyphs.tsx';
import { Icon } from './Icons.tsx';
import { ContextMenu, MoreMenu } from './Menu.tsx';
import { useLongPress } from './useLongPress.ts';
import { useReorder } from './useReorder.ts';

// The threads tree (HANDOFF-B §5 "Tree", plan 7 P3 and P4): a PINNED section on top, the user's groups as collapsible
// headers (or the machine or project of each thread's latest task), the threads in no group, and a collapsed
// "Archived (N)" section at the bottom (threadOrder.ts), each thread with its tasks nested under it. Real tree
// semantics: role tree / treeitem / group, aria-expanded, aria-level, one row in the Tab order, and the arrow keys
// (tree.ts). Tapping a thread opens it; its chevron opens or closes it in place. Threads that need the user start
// expanded (opening a thread never expands it); what they chose by hand wins (D6). Right-click, a long press, Shift+F10 or the Menu key opens a
// row's menu: the thread's actions, the task's, or a group header's (actions.tsx). The breadcrumb's filter shows as a
// chip on top.

export interface TreeSelection {
  threadId: string | null;
  /** The active task tab, when the workspace shows one. */
  taskId: string | null;
}

type RowMenuTarget = { kind: 'thread' | 'task' | 'group'; id: string; at: { x: number; y: number; from: HTMLElement } | null };

export function ThreadTree({ selection, label = 'Threads' }: { selection: TreeSelection; label?: string }) {
  const threads = useApp(s => s.threads);
  const groups = useApp(s => s.groups);
  const { api, store } = useServices();
  const tasks = useApp(s => s.tasks);
  const approvals = useApp(s => s.approvals);
  const expandedPref = usePref(treeExpanded);
  const sort = usePref(threadSort);
  const groupBy = usePref(threadGroupBy);
  const archivedShown = usePref(showArchived);
  const openSections = usePref(sectionsPref);
  const filter = usePref(treeFilter);
  const renaming = usePref(renamingThread);
  // The day, for the marks of parked threads (a thread becomes Due when its day comes).
  const today = dayString(useNow(60_000));
  const openTask = useOpenTask();
  const openThread = useOpenThread();
  const nodes = useMemo(() => buildTree(threads, tasks, approvals), [threads, tasks, approvals]);
  const sections = useMemo(() => treeSections(filterThreads(nodes, filter), { sort, groupBy, showArchived: archivedShown, groups, emptyGroups: !filter }),
    [nodes, filter, sort, groupBy, archivedShown, groups]);
  // Reordering (drag, or Move up and down) works on the lists the user owns: pinned, each group, the ungrouped ones,
  // and the groups themselves; not under the breadcrumb's filter (a part of a list) or when grouped by machine or project.
  const canReorder = !filter && (groupBy === 'group' || groupBy === 'none');
  const byRow = useMemo(() => new Map(sections.map(s => [sectionRowId(s.key), s])), [sections]);
  const needs = useMemo(() => new Map(nodes.map(n => [n.thread.id, n.needs])), [nodes]);
  const isExpanded = useCallback((id: string) => threadExpanded(expandedPref[id], needs.get(id) ?? 0),
    [expandedPref, needs]);
  const isOpen = useCallback((rowId: string) => {
    const s = byRow.get(rowId);
    return s ? sectionOpen(openSections[s.key], s.kind) : true;
  }, [byRow, openSections]);
  const rows = useMemo(() => sectionRows(sections.map(s => ({ rowId: sectionRowId(s.key), header: s.header, nodes: s.nodes })), isExpanded, isOpen),
    [sections, isExpanded, isOpen]);
  const rowById = useMemo(() => new Map(rows.map(r => [r.id, r])), [rows]);
  const selectedId = selection.taskId ?? selection.threadId;
  const [focusId, setFocusId] = useState<string | null>(null);
  const [menu, setMenu] = useState<RowMenuTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const tree = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(t);
  }, [error]);

  const tabStop = rowById.has(focusId ?? '') ? focusId : rowById.has(selectedId ?? '') ? selectedId : rows[0]?.id ?? null;
  const setOpen = (row: TreeRow, open: boolean) => {
    const s = row.kind === 'section' ? byRow.get(row.id) : null;
    if (s) sectionsPref.set(e => withEntry(e, s.key, open === sectionOpen(undefined, s.kind) ? undefined : open));
    else treeExpanded.set(e => withEntry(e, row.id, open));
  };
  const focusRow = (id: string) => {
    setFocusId(id);
    tree.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)?.focus();
  };
  const activate = (row: TreeRow) => {
    if (row.kind === 'section') setOpen(row, !row.expanded);
    else if (row.kind === 'task') openTask(row.threadId, row.id);
    // Opening a thread never expands it: only the chevron and ArrowRight / ArrowLeft do.
    else openThread(row.id);
  };
  const openMenu = (el: HTMLElement, x: number, y: number) => {
    const id = el.dataset.row;
    const row = id ? rowById.get(id) : undefined;
    if (!row) return;
    // Group, machine, project and Archived headers have menus (rename and bulk actions); Pinned has none.
    if (row.kind === 'section' && !sectionBulkItems(byRow.get(row.id)).length) return;
    setFocusId(row.id);
    setMenu({ kind: row.kind === 'section' ? 'group' : row.kind, id: row.id, at: { x, y, from: el } });
  };
  const press = useLongPress(openMenu);

  const say = (e: unknown) => setError(errorText(e));
  // Put a list's threads in this order: shown at once, kept by the coordinator; Sort by switches to Manual so it shows.
  const orderThreads = (ids: readonly string[]) => {
    threadSort.set(() => 'manual');
    store.set(s => withPositions(s, ids));
    api.orderThreads([...ids]).then(changed => store.set(s => changed.reduce(withThread, s)), say);
  };
  const orderGroups = (names: readonly string[]) => {
    store.set(s => ({ ...s, groups: [...names.flatMap(n => s.groups.filter(g => g.name === n)), ...s.groups.filter(g => !names.includes(g.name))].map((g, i) => ({ ...g, position: i })) }));
    api.orderGroups([...names]).then(g => store.set(s => ({ ...s, groups: g })), say);
  };
  const dropped = (list: string, ids: string[]) => (list === 'groups' ? orderGroups(ids) : orderThreads(ids));
  // Dragging a thread into another section (Pinned, a group, no group) is the Pin and Move to group menu items.
  const moveThread = (id: string, section: string) => {
    const before = threads.find(t => t.id === id);
    const changes = before ? dropChanges(before, section, groupBy) : null;
    if (!before || !changes) return;
    store.set(s => withThread(s, { ...before, ...changes }));
    api.patchThread(id, changes).then(t => store.set(s => withThread(s, t)), e => { store.set(s => withThread(s, before)); say(e); });
  };
  // The list the dragged thread came from, while a thread is dragged.
  const [dragging, setDragging] = useState<string | null>(null);
  const dragHandle = useReorder({ onDrop: dropped, onMove: moveThread, onActive: (active, list) => setDragging(active ? list : null) });
  const reorderable = (s: TreeSection) => canReorder && (s.kind === 'pinned' || s.kind === 'group' || s.kind === 'loose');
  const movesOf = (threadId: string): ThreadMoves => {
    const s = sections.find(x => reorderable(x) && x.nodes.some(n => n.thread.id === threadId));
    if (!s) return {};
    const ids = s.nodes.map(n => n.thread.id);
    const i = ids.indexOf(threadId);
    return {
      up: i > 0 ? () => orderThreads(moveBy(ids, threadId, -1)) : undefined,
      down: i < ids.length - 1 ? () => orderThreads(moveBy(ids, threadId, 1)) : undefined,
    };
  };
  const groupMoves = (name: string | null): ThreadMoves => {
    const names = sections.filter(s => s.kind === 'group').map(s => s.group!);
    if (!canReorder || groupBy !== 'group' || !name) return {};
    const i = names.indexOf(name);
    return {
      up: i > 0 ? () => orderGroups(moveBy(names, name, -1)) : undefined,
      down: i >= 0 && i < names.length - 1 ? () => orderGroups(moveBy(names, name, 1)) : undefined,
    };
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    const id = el.dataset.row;
    if (!id) return;
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      openMenu(el, r.left + 24, r.bottom);
      return;
    }
    if (e.key === 'F2') {
      const row = rowById.get(id);
      if (row?.kind === 'thread') { e.preventDefault(); renamingThread.set(() => id); }
      return;
    }
    const action = treeKey(rows, id, e.key);
    if (!action) return;
    e.preventDefault();
    if (action.kind === 'focus') focusRow(action.id);
    else if (action.kind === 'expand' || action.kind === 'collapse') { const row = rowById.get(action.id); if (row) setOpen(row, action.kind === 'expand'); }
    else activate(action.row);
  };
  const onClick = (e: MouseEvent, row: TreeRow) => {
    setFocusId(row.id);
    if (row.kind === 'thread' && (e.target as HTMLElement).closest('.tree-twisty')) setOpen(row, !row.expanded);
    else activate(row);
  };

  const chip = filter && (
    <div className="tree-filter">
      <Icon name="layers" size={14} />
      <span className="tree-filter-label">Showing <span className="mono">{filterLabel(filter)}</span></span>
      <button type="button" className="icon-btn sm" aria-label="Clear the filter" onClick={() => treeFilter.set(() => null)}>
        <Icon name="x" size={14} />
      </button>
    </div>
  );

  if (nodes.length === 0) return <p className="tree-empty">No threads yet. Start one with +.</p>;

  const rowProps = (id: string) => ({
    tabIndex: tabStop === id ? 0 : -1, 'data-row': id, onFocus: () => setFocusId(id), ...press,
  });

  const renderThread = (n: TreeThread, nested: boolean, list: string | null) => {
    const row = rowById.get(n.thread.id);
    if (!row) return null;
    const current = n.thread.id === selection.threadId;
    const mark = workMark(n.thread, today);
    return (
      <div key={n.thread.id} role="none" {...(list ? { 'data-reorder-list': list, 'data-reorder-id': n.thread.id } : {})}>
        <div role="treeitem" aria-level={row.level} aria-expanded={n.tasks.length ? row.expanded : undefined}
          aria-selected={selectedId === n.thread.id} aria-current={current && !selection.taskId ? 'page' : undefined}
          className={`tree-row tree-thread${nested ? ' nested' : ''}${row.expanded ? ' open' : ''}${selectedId === n.thread.id ? ' selected' : ''}${mark ? ` work-${mark.tone}` : ''}`}
          onClick={e => onClick(e, row)} {...rowProps(n.thread.id)}
          {...(list ? { onPointerDown: (e: PointerEvent<HTMLElement>) => { press.onPointerDown(e); dragHandle.row(list, n.thread.id).onPointerDown(e); } } : {})}>
          <span className="tree-twisty" aria-hidden="true">
            {n.tasks.length > 0 && <Icon name={row.expanded ? 'chevronDown' : 'chevron'} size={14} />}
          </span>
          {renaming === n.thread.id
            ? <InlineRename thread={n.thread} onError={e => setError(errorText(e))} />
            : <span className="tree-title">{n.thread.title}</span>}
          {n.thread.pinned && <Icon name="pin" size={13} className="tree-pin" label="Pinned" />}
          {mark && <span className="tree-work" title={mark.detail}><span aria-hidden="true">{mark.label}</span><span className="visually-hidden">{mark.detail}</span></span>}
          {(() => {
            const st = threadStatus(n.needs, n.latest, anyWaiting(n.tasks), settledSubagents(n.tasks));
            if (st.kind === 'needs') return <span className="pill-count" aria-label={`${st.count} need${st.count === 1 ? 's' : ''} you`}>{st.count}</span>;
            if (st.kind === 'working') return <span className="tree-latest"><StateGlyph state="working" /></span>;
            if (st.kind === 'subagents') return <span className="tree-latest"><StateGlyph state="subagents" /></span>;
            if (st.kind === 'job') return <JobBadge count={st.count} />;
            if (st.kind === 'state') return <span className="tree-latest"><StateGlyph state={st.state} /></span>;
            return null;
          })()}
          {list && <Grip {...dragHandle(list, n.thread.id)} />}
        </div>
        {row.expanded && n.tasks.length > 0 && (
          <div role="group">
            {nestTasks(n.tasks).map(({ task: t, depth }) => {
              const taskRow = rowById.get(t.id);
              if (!taskRow) return null;
              // A task another task started sits under it, one step in per level, marked ↳ (the title says by which).
              const origin = originShort(t, tasks);
              return (
                <div key={t.id} role="treeitem" aria-level={taskRow.level} aria-selected={selectedId === t.id}
                  aria-current={selectedId === t.id ? 'page' : undefined}
                  className={`tree-row tree-task${nested ? ' nested' : ''}${selectedId === t.id ? ' selected' : ''}`}
                  style={depth ? { ['--child-depth' as string]: Math.min(depth, 3) } : undefined}
                  title={origin ? `${t.title} (${origin.replace(/^↳ /, '')})` : undefined}
                  onClick={e => onClick(e, taskRow)} {...rowProps(t.id)}>
                  {t.source === 'task' && <span className="tree-child-mark" aria-hidden="true">↳</span>}
                  <StateGlyph state={shownState(t)} />
                  <span className="tree-title">{t.title}</span>
                  {origin && <span className="visually-hidden">, {origin.replace(/^↳ /, '')}</span>}
                  <SubagentBadge count={runningSubagents(t)} />
                  <JobBadge count={waitingJobs(t)} />
                  <span className="tree-machine mono">{t.machine}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const renderSection = (s: TreeSection) => {
    const list = reorderable(s) ? s.key : null;
    if (!s.header) return <div key={s.key} role="none" {...(list ? { 'data-drop-section': s.key } : {})}>{s.nodes.map(n => renderThread(n, false, list))}</div>;
    const id = sectionRowId(s.key);
    const row = rowById.get(id);
    if (!row) return null;
    const groupList = canReorder && groupBy === 'group' && s.kind === 'group';
    return (
      <div key={id} role="none" {...(groupList ? { 'data-reorder-list': 'groups', 'data-reorder-id': s.group! } : {})}
        {...(list ? { 'data-drop-section': s.key } : {})}>
        <div role="treeitem" aria-level={1} aria-expanded={s.nodes.length ? row.expanded : undefined}
          className={`tree-row tree-section tree-section-${s.kind}`} title={s.note} onClick={e => onClick(e, row)} {...rowProps(id)}>
          <span className="tree-twisty" aria-hidden="true"><Icon name={row.expanded ? 'chevronDown' : 'chevron'} size={14} /></span>
          {s.kind === 'script' && <Icon name="warning" size={13} className="tree-script-icon" />}
          <span className="tree-title">{s.label}</span>
          {s.meta && <span className="tree-section-meta mono">{s.meta}</span>}
          {s.note && <span className="tree-section-note">{s.note}</span>}
          {groupList && <Grip {...dragHandle('groups', s.group!)} />}
        </div>
        {row.expanded && <div role="group">{s.nodes.map(n => renderThread(n, true, list))}</div>}
      </div>
    );
  };

  return (
    <>
      {chip}
      {rows.length === 0
        ? <p className="tree-empty">{filter ? `No threads with tasks on ${filterLabel(filter)}.` : 'No threads yet. Start one with +.'}</p>
        : (
          <div ref={tree} className="tree" role="tree" aria-label={label} onKeyDown={onKey}>
            {sections.map(renderSection)}
          </div>
        )}
      {dragging && canReorder && <DropPlaces sections={sections} groupBy={groupBy} from={dragging} />}
      {menu && <RowMenu key={`${menu.kind}:${menu.id}`} target={menu} section={byRow.get(menu.id)} moves={menu.kind === 'thread' ? movesOf(menu.id) : groupMoves(byRow.get(menu.id)?.group ?? null)}
        onClose={() => setMenu(m => (m ? { ...m, at: null } : m))} />}
      {error && <div className="toast" role="alert" onClick={() => setError(null)}>{error}</div>}
    </>
  );
}

/** A row's menu. It stays mounted after the menu closes, so the dialog an item opens (Delete, New group…) stays too. */
function RowMenu({ target, section, moves, onClose }: { target: RowMenuTarget; section: TreeSection | undefined; moves: ThreadMoves; onClose: () => void }) {
  if (target.kind === 'group') return <GroupMenu section={section} moves={moves} at={target.at} onClose={onClose} />;
  if (target.kind === 'task') return <TaskMenu taskId={target.id} at={target.at} onClose={onClose} />;
  return <ThreadMenu threadId={target.id} moves={moves} at={target.at} onClose={onClose} />;
}

type MenuAt = RowMenuTarget['at'];

function ThreadMenu({ threadId, moves, at, onClose }: { threadId: string; moves: ThreadMoves; at: MenuAt; onClose: () => void }) {
  const { items, dialog } = useThreadActions(threadId, moves);
  return <>{at && <ContextMenu x={at.x} y={at.y} from={at.from} label="Thread actions" items={items} onClose={onClose} />}{dialog}</>;
}

function TaskMenu({ taskId, at, onClose }: { taskId: string; at: MenuAt; onClose: () => void }) {
  const { items, dialog } = useTaskActions(taskId, null);
  return <>{at && <ContextMenu x={at.x} y={at.y} from={at.from} label="Task actions" items={items} onClose={onClose} />}{dialog}</>;
}

/** A section header's menu: Rename group, Move up and down and Delete group (the user's groups), then the bulk actions (plan 8, B2). */
function GroupMenu({ section, moves, at, onClose }: { section: TreeSection | undefined; moves: ThreadMoves; at: MenuAt; onClose: () => void }) {
  const { items, dialog } = useGroupActions(section?.group ?? null, moves);
  const bulk = sectionBulkItems(section);
  const all = [...items, ...bulk.map((b, i) => (i === 0 && items.length ? { ...b, group: true } : b))];
  const label = section?.kind === 'archived' ? 'Archived actions' : 'Group actions';
  return <>{at && <ContextMenu x={at.x} y={at.y} from={at.from} label={label} items={all} onClose={onClose} />}{dialog}</>;
}

/**
 * While a thread is dragged, a strip at the bottom of the list with a place for each target that has no section on
 * screen: Pinned when nothing is pinned, and always No group (Unpin when not grouping) unless the thread is already there:
 * the threads in no group have no heading, so this is the one place labelled for it (threadOrder.ts dropPlaces).
 */
function DropPlaces({ sections, groupBy, from }: { sections: readonly TreeSection[]; groupBy: ThreadGroupBy; from: string }) {
  return (
    <div className="drop-places" aria-hidden="true">
      {dropPlaces(sections, groupBy, from).map(p => (
        <div key={p.key} className="drop-place" data-drop-section={p.key}>{p.key === 'pinned' && <Icon name="pin" size={14} />}{p.label}</div>
      ))}
    </div>
  );
}

/** The drag handle at the end of a row you can reorder (useReorder.ts); a pointer press starts the drag, so no tap or key opens the row. */
function Grip(handlers: ReturnType<ReturnType<typeof useReorder>>) {
  return (
    <span className="tree-grip" aria-hidden="true" title="Drag to reorder, or into Pinned or a group" {...handlers}>
      <Icon name="grip" size={14} />
    </span>
  );
}

/** Renaming a thread in its row: Enter (or leaving the field) saves, Esc cancels; focus goes back to the row. */
function InlineRename({ thread, onError }: { thread: ThreadInfo; onError: (e: unknown) => void }) {
  const { api, store } = useServices();
  const [value, setValue] = useState(thread.title);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);

  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    const row = input.current?.closest<HTMLElement>('[role="treeitem"]');
    const title = value.trim();
    renamingThread.set(() => null);
    requestAnimationFrame(() => { if (row?.isConnected && !document.querySelector('.menu, .modal-backdrop')) row.focus(); });
    if (!save || !title || title === thread.title || title.length > 200) return;
    api.renameThread(thread.id, title).then(t => store.set(s => withThread(s, t)), onError);
  };

  return (
    <input ref={input} className="input tree-rename" aria-label="Thread title" value={value} maxLength={200}
      onChange={e => setValue(e.target.value)} onBlur={() => finish(true)}
      onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()} onContextMenu={e => e.stopPropagation()}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      }} />
  );
}

/**
 * The THREADS view header's sort and group-by menus (P4), kept in prefs, and its ⋯ with the bulk actions (plan 8, B2).
 * bulk false: the ⋯ is in the phone's top bar instead.
 */
export function ThreadsViewActions({ bulk = true }: { bulk?: boolean }) {
  const sort = usePref(threadSort);
  const groupBy = usePref(threadGroupBy);
  const sortName = SORTS.find(([k]) => k === sort)?.[1] ?? '';
  const groupName = GROUPINGS.find(([k]) => k === groupBy)?.[1] ?? '';
  const [newGroup, setNewGroup] = useState(false);
  return (
    <>
      <MoreMenu label="Sort by" title={`Sort by: ${sortName}`} icon="sort" className="sm"
        items={SORTS.map(([k, l]) => ({ label: l, checked: k === sort, onSelect: () => threadSort.set(() => k) }))} />
      <MoreMenu label="Group by" title={`Group by: ${groupName}`} icon="layers" className="sm"
        items={[
          ...GROUPINGS.map(([k, l]) => ({ label: l, checked: k === groupBy, onSelect: () => threadGroupBy.set(() => k) })),
          { label: 'New group…', group: true, onSelect: () => { threadGroupBy.set(() => 'group'); setNewGroup(true); } },
        ]} />
      {newGroup && <NewGroupDialog onClose={() => setNewGroup(false)} />}
      {bulk && <ThreadListMenu className="sm" />}
    </>
  );
}

/** The ⋯ with the bulk actions over every thread (plan 8, B2). */
export function ThreadListMenu({ className }: { className?: string }) {
  const items = useBulkMenuItems();
  return <MoreMenu label="Thread list actions" title="Archive or delete many threads" className={className} items={items} />;
}

/** Collapses every thread in the tree (the sidebar's Collapse all). */
export function collapseAllThreads(threadIds: readonly string[]): void {
  treeExpanded.set(e => {
    let next = e;
    for (const id of threadIds) next = withEntry(next, id, false);
    return next;
  });
}
