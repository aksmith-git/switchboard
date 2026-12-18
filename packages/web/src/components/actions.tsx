import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { TaskInfo, ThreadInfo } from '@switchboard/protocol';
import { useApp, useServices } from '../app.ts';
import { ApiError, errorText } from '../api.ts';
import { copyText } from '../clipboard.ts';
import { taskBusy } from '../format.ts';
import { withDeleted, withDeleteUndone, withDeleting, withoutTask, withTaskDeleteUndone, withTasks, withThread } from '../store.ts';
import {
  choiceLabel, deleteFailure, DELETING_TEXT, EFFORTS, MODELS, opensLocally, projectPath, resumable, TASK_DELETING_TEXT, taskDeleteQuestion,
  threadBusy, threadLink, transcriptMarkdown, vscodeUrl,
} from '../taskMenu.ts';
import { workStatusLabel } from '../park.ts';
import { cleanGroupName, existingGroups, GROUP_MAX, isScriptThread } from '../threadOrder.ts';
import { renamingThread, useOpenTask } from '../ui.ts';
import { Confirm } from './Confirm.tsx';
import type { MenuItem } from './Menu.tsx';
import { ParkDialog } from './ParkNote.tsx';

// The action sets (plan 7, P8), shared by every place that offers them: a thread's ⋯ menu in the workspace and its
// right-click or long-press menu in the tree; a task's ⋯ menu (and the tree's task rows); a group header's menu. Each
// hook gives the items and the dialogs (and toasts) to draw next to the menu, so the component that uses it must stay
// mounted while a dialog is open.

type Toast = { text: string; tone: 'err' | 'info' } | null;

function useToast(): [ReactNode, { fail: (e: unknown) => void; info: (text: string) => void }] {
  const [toast, setToast] = useState<Toast>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.tone === 'err' ? 6000 : 2500);
    return () => clearTimeout(t);
  }, [toast]);
  const node = toast
    ? <div className={`toast${toast.tone === 'info' ? ' toast-info' : ''}`} role={toast.tone === 'err' ? 'alert' : 'status'} onClick={() => setToast(null)}>{toast.text}</div>
    : null;
  return [node, { fail: (e: unknown) => setToast({ text: errorText(e), tone: 'err' }), info: (text: string) => setToast({ text, tone: 'info' }) }];
}

/**
 * Starts renaming a thread inline in the tree, when its row is on screen (not in a closed drawer, a closed section or
 * filtered out). Returns false otherwise, and the caller asks in a dialog.
 */
export function startInlineRename(threadId: string): boolean {
  const rows = Array.from(document.querySelectorAll<HTMLElement>(`[role="tree"] [data-row="${CSS.escape(threadId)}"]`));
  if (!rows.some(r => r.getClientRects().length > 0 && !r.closest('[inert]'))) return false;
  renamingThread.set(() => threadId);
  return true;
}

/** Where a thread sits in its list, for Move up and Move down (absent: the thread cannot be moved there). */
export interface ThreadMoves { up?: () => void; down?: () => void }

export function useThreadActions(threadId: string | null, moves: ThreadMoves = {}): { items: MenuItem[]; dialog: ReactNode } {
  const { api, store } = useServices();
  const thread = useApp(s => (threadId ? s.threads.find(t => t.id === threadId) : undefined));
  const threads = useApp(s => s.threads);
  const groupList = useApp(s => s.groups);
  const [dialog, setDialog] = useState<'rename' | 'newGroup' | 'park' | null>(null);
  const [toast, say] = useToast();
  if (!thread) return { items: [], dialog: toast };

  const id = thread.id;
  const apply = (p: Promise<ThreadInfo>) => p.then(t => store.set(s => withThread(s, t))).catch(say.fail);
  const patch = (body: Parameters<typeof api.patchThread>[1]) => apply(api.patchThread(id, body));

  const working = thread.routerState === 'working' || thread.routerState === 'starting';
  const group = thread.group;
  const groups = existingGroups(threads, groupList);
  // A script's thread (Started by a script) is kept out of Pinned and the groups until the user keeps it as theirs.
  const script = isScriptThread(thread);
  const status = thread.workStatus;
  const items: MenuItem[] = [
    ...(script ? [{ label: 'Keep as my thread', note: 'Move it out of “Started by a script”', onSelect: () => void patch({ startedBy: 'user' }) }] : []),
    { label: 'Rename…', group: script, onSelect: () => { if (!startInlineRename(id)) setDialog('rename'); } },
    ...(script ? [] : [{ label: thread.pinned ? 'Unpin' : 'Pin', onSelect: () => void patch({ pinned: !thread.pinned }) }]),
    ...(moves.up ? [{ label: 'Move up', onSelect: moves.up }] : []),
    ...(moves.down ? [{ label: 'Move down', onSelect: moves.down }] : []),
    ...(script ? [] : [{
      label: 'Move to group', hint: group ?? undefined,
      submenu: [
        ...groups.map(g => ({ label: g, checked: g === group, onSelect: () => void patch({ group: g }) })),
        { label: 'New group…', group: groups.length > 0, onSelect: () => setDialog('newGroup') },
        { label: 'No group', checked: group === null, onSelect: () => void patch({ group: null }) },
      ],
    }]),
    {
      label: 'Status', hint: workStatusLabel(status), note: 'Your own marker for this thread. It stops nothing.',
      submenu: [
        { label: 'Active', checked: status === 'active', onSelect: () => { if (status !== 'active') void patch({ workStatus: 'active' }); } },
        { label: status === 'parked' ? 'Parked: edit note…' : 'Parked…', checked: status === 'parked', onSelect: () => setDialog('park') },
        { label: 'Done', checked: status === 'done', onSelect: () => { if (status !== 'done') void patch({ workStatus: 'done' }); } },
      ],
    },
    {
      label: 'Defaults for new tasks', note: 'For the tasks this thread starts from now',
      submenu: [
        { label: 'Model', heading: true },
        ...MODELS.map(([v, l]) => ({ label: l, checked: (thread.taskModel ?? null) === v, onSelect: () => void patch({ taskModel: v }) })),
        { label: 'Effort', heading: true, group: true },
        ...EFFORTS.map(([v, l]) => ({ label: l, checked: (thread.taskEffort ?? null) === v, onSelect: () => void patch({ taskEffort: v }) })),
      ],
    },
    ...(working ? [{ label: 'Stop the router', onSelect: () => void apply(api.stopRouter(id)) }] : []),
    { label: thread.archivedAt ? 'Unarchive' : 'Archive', group: true, onSelect: () => void patch({ archived: !thread.archivedAt }) },
    { label: 'Copy link', onSelect: () => { copyText(threadLink(location.origin, id)).then(() => say.info('Link copied'), say.fail); } },
    { label: 'Delete…', danger: true, onSelect: () => requestThreadDelete(id) },
  ];

  const node = (
    <>
      {toast}
      {dialog === 'rename' && (
        <PromptDialog title="Rename thread" label="Thread title" initial={thread.title} maxLength={200} onCancel={() => setDialog(null)}
          onSave={async title => {
            const t = await api.renameThread(id, title);
            store.set(s => withThread(s, t));
            setDialog(null);
          }} />
      )}
      {dialog === 'park' && <ParkDialog thread={thread} onClose={() => setDialog(null)} />}
      {dialog === 'newGroup' && (
        <PromptDialog title="New group" label="Group name" initial="" maxLength={GROUP_MAX} saveLabel="Move" onCancel={() => setDialog(null)}
          onSave={async name => {
            const t = await api.patchThread(id, { group: cleanGroupName(name) });
            store.set(s => withThread(s, t));
            setDialog(null);
          }} />
      )}
    </>
  );
  return { items, dialog: node };
}

const deleteListeners = new Set<(threadId: string) => void>();

/** Asks ThreadDeleteHost to delete a thread (it asks first). */
export function requestThreadDelete(threadId: string): void {
  for (const l of deleteListeners) l(threadId);
}

/**
 * Deleting one thread: the confirmations and the toast, mounted once in App so they outlive the menu, the row and the
 * workspace that asked. Once confirmed, the thread is gone from the screen at once (withDeleting) while the
 * coordinator ends its processes, which takes a second or two for each live claude. A refusal brings it back
 * (withDeleteUndone): "Stop all and delete" when it was busy, otherwise the error.
 */
export function ThreadDeleteHost() {
  const { api, store } = useServices();
  const [asking, setAsking] = useState<{ id: string; busy: boolean } | null>(null);
  const thread = useApp(s => (asking ? s.threads.find(t => t.id === asking.id) : undefined));
  const taskCount = useApp(s => (asking ? Object.values(s.tasks).filter(t => t.threadId === asking.id).length : 0));
  const [toast, say] = useToast();

  useEffect(() => {
    const onRequest = (threadId: string) => setAsking({ id: threadId, busy: false });
    deleteListeners.add(onRequest);
    return () => { deleteListeners.delete(onRequest); };
  }, []);

  const remove = async (id: string, stop: boolean) => {
    const before = store.get();
    const known = before.threads.find(t => t.id === id);
    if (!known) { setAsking(null); return; }
    if (!stop && threadBusy(known, Object.values(before.tasks))) { setAsking({ id, busy: true }); return; }
    setAsking(null);
    store.set(s => withDeleting(s, id));
    try {
      await api.deleteThread(id, stop);
      store.set(s => withDeleted(s, id));
    } catch (e) {
      store.set(s => withDeleteUndone(s, before, id));
      // Its live messages were left out meanwhile, and a delete that failed part way may have stopped some tasks.
      api.thread(id).then(r => store.set(s => withTasks(withThread(s, r.thread), r.tasks)), () => {});
      const failure = deleteFailure(e, stop);
      if (failure === 'busy') setAsking({ id, busy: true });
      else if (failure === 'deleting') say.info(DELETING_TEXT);
      else say.fail(e);
    }
  };

  return (
    <>
      {toast}
      {asking && thread && !asking.busy && (
        <Confirm title="Delete this thread?" danger confirmLabel="Delete"
          body={`“${thread.title}”${taskCount ? ` and its ${taskCount} task${taskCount === 1 ? '' : 's'}` : ''} leave Switchboard. Claude’s session files stay on the machines, so VS Code keeps their history.`}
          onConfirm={() => void remove(asking.id, false)} onCancel={() => setAsking(null)} />
      )}
      {asking && thread && asking.busy && (
        <Confirm title="Tasks are still running" danger confirmLabel="Stop all and delete"
          body="This thread has tasks (or its router) at work. Stop them all, then delete the thread?"
          onConfirm={() => void remove(asking.id, true)} onCancel={() => setAsking(null)} />
      )}
    </>
  );
}

const taskDeleteListeners = new Set<(taskId: string) => void>();

/** Asks TaskDeleteHost to delete one task (it asks first). */
export function requestTaskDelete(taskId: string): void {
  for (const l of taskDeleteListeners) l(taskId);
}

/**
 * Deleting one task from its thread: the question and the toast, mounted once in App so they outlive the menu and the
 * tab that asked. A running task is asked about as "Stop and delete" at once. Once confirmed, the task is gone from the
 * screen (withoutTask: its tab, tree row, approvals and draft; the workspace moves to the next tab) while the
 * coordinator ends its process. A refusal brings it back (withTaskDeleteUndone): "Stop and delete" when it started
 * running meanwhile, otherwise the error.
 */
export function TaskDeleteHost() {
  const { api, store } = useServices();
  // busy: the coordinator said it is running, before this device heard so (then "Stop and delete" whatever its state).
  const [asking, setAsking] = useState<{ id: string; busy: boolean } | null>(null);
  const task = useApp(s => (asking ? s.tasks[asking.id] : undefined));
  const [toast, say] = useToast();

  useEffect(() => {
    const onRequest = (taskId: string) => setAsking({ id: taskId, busy: false });
    taskDeleteListeners.add(onRequest);
    return () => { taskDeleteListeners.delete(onRequest); };
  }, []);

  const remove = async (id: string, stop: boolean) => {
    setAsking(null);
    const before = store.get();
    if (!before.tasks[id]) return;
    store.set(s => withoutTask(s, id));
    try {
      await api.deleteTask(id, stop);
    } catch (e) {
      // Already gone (another device deleted it, or its thread): nothing to bring back.
      if (e instanceof ApiError && e.status === 404) return;
      store.set(s => withTaskDeleteUndone(s, before, id));
      // Its live messages were left out meanwhile, and a delete that failed part way may have stopped it.
      api.task(id).then(t => store.set(s => withTasks(s, [t])), () => {});
      const failure = deleteFailure(e, stop);
      if (failure === 'busy') setAsking({ id, busy: true });
      else if (failure === 'deleting') say.info(TASK_DELETING_TEXT);
      else say.fail(e);
    }
  };

  const question = task && asking ? taskDeleteQuestion(task, asking.busy || taskBusy(task.state)) : null;
  return (
    <>
      {toast}
      {asking && task && question && (
        <Confirm title={question.title} danger confirmLabel={question.confirm} body={question.body}
          onConfirm={() => void remove(asking.id, question.stop)} onCancel={() => setAsking(null)} />
      )}
    </>
  );
}

/** Where a group sits among the groups, for Move up and Move down (absent: it cannot move that way). */
export type GroupMoves = ThreadMoves;

/**
 * A group header's menu: Rename group, Move up and down among the groups, and Delete group (its threads stay, ungrouped).
 * A group has no ungroup of its own any more: deleting it is that.
 */
export function useGroupActions(group: string | null, moves: GroupMoves = {}): { items: MenuItem[]; dialog: ReactNode } {
  const { api, store } = useServices();
  const [renaming, setRenaming] = useState(false);
  const [toast, say] = useToast();
  if (!group) return { items: [], dialog: toast };
  // The coordinator answers the threads it changed (each also comes live); this shows them at once.
  const apply = (changed: readonly ThreadInfo[]) => store.set(s => changed.reduce(withThread, s));
  const items: MenuItem[] = [
    { label: 'Rename group…', onSelect: () => setRenaming(true) },
    ...(moves.up ? [{ label: 'Move up', onSelect: moves.up }] : []),
    ...(moves.down ? [{ label: 'Move down', onSelect: moves.down }] : []),
    {
      label: 'Delete group', onSelect: () => {
        api.deleteGroup(group).then(changed => {
          apply(changed);
          store.set(s => ({ ...s, groups: s.groups.filter(g => g.name !== group) }));
          say.info(changed.length ? `Group deleted; ${changed.length} thread${changed.length === 1 ? '' : 's'} moved to the list` : 'Group deleted');
        }, say.fail);
      },
    },
  ];
  const dialog = (
    <>
      {toast}
      {renaming && (
        <PromptDialog title="Rename group" label="Group name" initial={group} maxLength={GROUP_MAX} onCancel={() => setRenaming(false)}
          onSave={async name => {
            const to = cleanGroupName(name);
            if (to !== group) {
              apply(await api.renameGroup(group, to));
              store.set(s => ({ ...s, groups: s.groups.map(g => (g.name === group ? { ...g, name: to ?? g.name } : g)) }));
            }
            setRenaming(false);
          }} />
      )}
    </>
  );
  return { items, dialog };
}

/** The "New group…" dialog of the thread list's menus: makes an empty group (it goes last). */
export function NewGroupDialog({ onClose }: { onClose: () => void }) {
  const { api, store } = useServices();
  return (
    <PromptDialog title="New group" label="Group name" initial="" maxLength={GROUP_MAX} saveLabel="Create" onCancel={onClose}
      onSave={async name => {
        const groups = await api.createGroup(name);
        store.set(s => ({ ...s, groups }));
        onClose();
      }} />
  );
}

/**
 * A task's Stop and Auto / Bypass switch, shared by the ⋯ menu and the task composer (D10). Bypass asks first; the
 * dialog (and any error) is drawn where the hook is used.
 */
export function useTaskControls(task: TaskInfo | undefined): {
  stop: () => void; setMode: (mode: 'auto' | 'bypass') => void; askBypass: () => void; dialog: ReactNode;
} {
  const { api, store } = useServices();
  const [confirmBypass, setConfirmBypass] = useState(false);
  const [toast, say] = useToast();
  const setMode = (mode: 'auto' | 'bypass') => {
    setConfirmBypass(false);
    if (task && task.mode !== mode) api.setMode(task.id, mode).then(t => store.set(s => withTasks(s, [t]))).catch(say.fail);
  };
  const stop = () => { if (task) api.stopTask(task.id).then(t => store.set(s => withTasks(s, [t]))).catch(say.fail); };
  const dialog = (
    <>
      {toast}
      {confirmBypass && task && (
        <Confirm title="Switch to Bypass?" danger confirmLabel="Switch to Bypass"
          body={`From the next message, Claude will run every tool on the ${task.machine} without asking.`}
          onConfirm={() => setMode('bypass')} onCancel={() => setConfirmBypass(false)} />
      )}
    </>
  );
  return { stop, setMode, askBypass: () => setConfirmBypass(true), dialog };
}

/**
 * A task's ⋯ menu (P8): Model ▸, Effort ▸, Mode ▸, Stop, Resume, Fork into a new task, Rename task, Copy session id, Copy
 * transcript as markdown, Open folder in VS Code (from a browser on the same OS as the task's machine, when its folder
 * is known), Close tab, Delete task…
 * group: a line above the first item (after the thread's actions).
 */
export function useTaskActions(taskId: string | null, onCloseTab: ((taskId: string) => void) | null, group = false): { items: MenuItem[]; dialog: ReactNode } {
  const { api, store, sync } = useServices();
  const task = useApp(s => (taskId ? s.tasks[taskId] : undefined));
  const machine = useApp(s => (task ? s.machines.find(m => m.name === task.machine) : undefined));
  const controls = useTaskControls(task);
  const openTask = useOpenTask();
  const [renaming, setRenaming] = useState(false);
  const [toast, say] = useToast();
  const dialog = (
    <>
      {controls.dialog}
      {toast}
      {renaming && task && (
        <PromptDialog title="Rename task" label="Task title" initial={task.title} maxLength={200} onCancel={() => setRenaming(false)}
          onSave={async title => {
            const t = await api.patchTask(task.id, { title });
            store.set(s => withTasks(s, [t]));
            setRenaming(false);
          }} />
      )}
    </>
  );
  if (!task) return { items: [], dialog };

  const save = (p: Promise<TaskInfo>) => p.then(t => store.set(s => withTasks(s, [t]))).catch(say.fail);
  const copy = (text: string | Promise<string>, done: string) => copyText(text).then(() => say.info(done), say.fail);
  // The copy starts in the click itself (iOS allows it only there) while the transcript may still be loading.
  const copyTranscript = () => copy((async () => {
    if (!store.get().taskLogs[task.id]?.loaded) await sync.openTask(task.id);
    return transcriptMarkdown(task, store.get().taskLogs[task.id]?.events ?? []);
  })(), 'Transcript copied');
  const fork = async () => {
    if (!task.sessionId) return;
    try {
      const t = await api.forkSession(task.sessionId, { machine: task.machine, project: task.project, threadId: task.threadId });
      store.set(s => withTasks(s, [t]));
      openTask(t.threadId, t.id);
    } catch (e) { say.fail(e); }
  };
  const effort = task.effort;
  const folder = opensLocally(machine, navigator.userAgent, navigator.maxTouchPoints) ? projectPath(machine, task.project) : null;

  const items: MenuItem[] = [
    {
      label: 'Model', hint: choiceLabel(MODELS, task.model),
      submenu: MODELS.map(([v, l]) => ({ label: l, checked: (task.model ?? null) === v, onSelect: () => void save(api.setTaskModel(task.id, v)) })),
    },
    {
      label: 'Effort', hint: choiceLabel(EFFORTS, effort), note: 'Applies at next start',
      submenu: EFFORTS.map(([v, l]) => ({ label: l, checked: effort === v, onSelect: () => void save(api.setTaskEffort(task.id, v)) })),
    },
    {
      label: 'Mode', hint: task.mode === 'bypass' ? 'Bypass' : 'Auto',
      submenu: [
        { label: 'Auto', checked: task.mode === 'auto', onSelect: () => controls.setMode('auto') },
        { label: 'Bypass…', checked: task.mode === 'bypass', danger: true, onSelect: () => { if (task.mode !== 'bypass') controls.askBypass(); } },
      ],
    },
    ...(taskBusy(task.state) ? [{ label: 'Stop task', danger: true, onSelect: controls.stop }] : []),
    ...(resumable(task) ? [{ label: 'Resume', onSelect: () => void save(api.resumeTask(task.id)) }] : []),
    ...(task.sessionId ? [{ label: 'Fork into a new task', onSelect: () => void fork() }] : []),
    { label: 'Rename task…', onSelect: () => setRenaming(true) },
    ...(task.sessionId ? [{ label: 'Copy session id', group: true, onSelect: () => void copy(task.sessionId!, 'Session id copied') }] : []),
    { label: 'Copy transcript as markdown', group: !task.sessionId, onSelect: () => void copyTranscript() },
    ...(folder ? [{ label: 'Open folder in VS Code', onSelect: () => { location.href = vscodeUrl(folder); } }] : []),
    ...(onCloseTab ? [{ label: 'Close tab', group: true, onSelect: () => onCloseTab(task.id) }] : []),
    { label: 'Delete task…', danger: true, group: !onCloseTab, onSelect: () => requestTaskDelete(task.id) },
  ];
  if (group) items[0] = { ...items[0], group: true };
  return { items, dialog };
}

/** Asks for one line of text (a title or a group name): trimmed, 1 to maxLength characters. Enter saves, Esc cancels. */
export function PromptDialog({ title, label, initial, maxLength, saveLabel = 'Save', onSave, onCancel }: {
  title: string; label: string; initial: string; maxLength: number; saveLabel?: string;
  onSave: (value: string) => Promise<void>; onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.select(); }, []);
  const clean = value.trim();
  const save = async () => {
    if (!clean || clean.length > maxLength || busy) return;
    setBusy(true);
    setError(null);
    try { await onSave(clean); } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <form className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}
        onSubmit={e => { e.preventDefault(); void save(); }}
        onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); } }}>
        <h2 className="modal-title">{title}</h2>
        <input ref={input} className="input" aria-label={label} value={value} maxLength={maxLength} onChange={e => setValue(e.target.value)} />
        {error && <div className="card-error" role="alert">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={!clean || busy}>{saveLabel}</button>
        </div>
      </form>
    </div>
  );
}

/** Rename a thread (D16): 1 to 200 characters. */
export function RenameDialog({ title, onSave, onCancel }: { title: string; onSave: (title: string) => Promise<void>; onCancel: () => void }) {
  return <PromptDialog title="Rename thread" label="Thread title" initial={title} maxLength={200} onSave={onSave} onCancel={onCancel} />;
}
