import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import type { SessionInfo, SessionMessage } from '@switchboard/protocol';
import { useApp, useNow, useServices } from '../../app.ts';
import { errorText, type Api } from '../../api.ts';
import { machineStateLabel, plainText, timeAgo } from '../../format.ts';
import { parseRecord, Pref, withEntry } from '../../prefs.ts';
import {
  openByDefault, projectKey, resumeBlocked, sessionKey, sessionTitle, sessionTreeKey, sessionTreeRows, type SessionTreeRow,
} from '../../sessionTree.ts';
import { withTasks, withThread } from '../../store.ts';
import { safeStorage } from '../../theme.ts';
import { useOpenTask, usePref } from '../../ui.ts';
import { MachineGlyph } from '../Glyphs.tsx';
import { Icon } from '../Icons.tsx';

// Recent sessions (plan 6 WP4, HANDOFF-B §9): existing Claude Code sessions as a tree, machine → project → sessions,
// newest first. A project's sessions load when it opens (again on every opening, showing the last list meanwhile). A
// session opens in place to its preview, with Continue as a copy (a fork) and Resume here (in place, off while the session is open
// elsewhere). Real tree semantics and the arrow keys (sessionTree.ts), like the threads tree. The Desktop sidebar view
// when the rail is on Recent sessions, and the /sessions screen elsewhere (D13).

/** Rows opened or closed by hand; machines are open unless closed here. */
const opened = new Pref(safeStorage(), 'switchboard.sessionsOpen', parseRecord<boolean>('boolean'));

interface Load<T> { state: 'loading' | 'ok' | 'error'; value: T | null; error: string | null }

/** Loaded lists and previews, kept for the page's life so the sidebar and the screen share them. */
class Loads<T> {
  readonly #map = new Map<string, Load<T>>();
  readonly #listeners = new Set<() => void>();
  #version = 0;
  get = (key: string): Load<T> | undefined => this.#map.get(key);
  version = (): number => this.#version;
  subscribe = (l: () => void): (() => void) => { this.#listeners.add(l); return () => { this.#listeners.delete(l); }; };
  load(key: string, fetch: () => Promise<T>): void {
    const prev = this.#map.get(key);
    if (prev?.state === 'loading') return;
    this.#set(key, { state: 'loading', value: prev?.value ?? null, error: null });
    fetch().then(
      value => this.#set(key, { state: 'ok', value, error: null }),
      e => this.#set(key, { state: 'error', value: prev?.value ?? null, error: errorText(e) }),
    );
  }
  #set(key: string, v: Load<T>): void {
    this.#map.set(key, v);
    this.#version++;
    for (const l of this.#listeners) l();
  }
}

const lists = new Loads<SessionInfo[]>();
const previews = new Loads<SessionMessage[]>();
const loadList = (api: Api, machine: string, project: string) => lists.load(projectKey(machine, project), () => api.sessions(machine, project));

export function SessionsTree({ variant }: { variant: 'side' | 'page' }) {
  const { api } = useServices();
  const machines = useApp(s => s.machines);
  const pref = usePref(opened);
  useSyncExternalStore(lists.subscribe, lists.version);
  useSyncExternalStore(previews.subscribe, previews.version);
  const now = useNow();
  const [focusId, setFocusId] = useState<string | null>(null);
  const tree = useRef<HTMLDivElement>(null);

  const isOpen = useCallback((id: string) => pref[id] ?? openByDefault(id), [pref]);
  const rows = sessionTreeRows(machines, (m, p) => lists.get(projectKey(m, p))?.value ?? null, isOpen);
  const children = new Map<string | null, SessionTreeRow[]>();
  for (const r of rows) children.set(r.parentId, [...(children.get(r.parentId) ?? []), r]);

  // Projects left open from last time load their sessions once the tree shows them.
  useEffect(() => {
    for (const r of rows) {
      if (r.kind === 'project' && r.expanded && !lists.get(r.id)) loadList(api, r.machine, r.project!);
      if (r.kind === 'session' && r.expanded && !previews.get(r.id)) loadPreview(api, r.session!);
    }
  });

  const setOpen = (row: SessionTreeRow, open: boolean) => {
    opened.set(o => withEntry(o, row.id, open === openByDefault(row.id) ? undefined : open));
    if (!open) return;
    if (row.kind === 'project') loadList(api, row.machine, row.project!);
    if (row.kind === 'session' && previews.get(row.id)?.state !== 'ok') loadPreview(api, row.session!);
  };
  const focusRow = (id: string) => {
    setFocusId(id);
    tree.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`)?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const id = (e.target as HTMLElement).dataset.row;
    if (!id) return;
    const action = sessionTreeKey(rows, id, e.key);
    if (!action) return;
    e.preventDefault();
    const row = rows.find(r => r.id === action.id)!;
    if (action.kind === 'focus') focusRow(action.id);
    else setOpen(row, action.kind === 'expand' || (action.kind === 'toggle' && !row.expanded));
  };

  if (machines.length === 0) return <p className="stree-note stree-top">No machines yet.</p>;

  const selectedId = focusId && rows.some(r => r.id === focusId) ? focusId : null;
  const tabStop = selectedId ?? rows[0]?.id ?? null;

  const item = (row: SessionTreeRow): ReactNode => {
    const kids = children.get(row.id) ?? [];
    return (
      <Fragment key={row.id}>
        <div role="treeitem" aria-level={row.level} aria-expanded={row.expandable ? row.expanded : undefined}
          aria-selected={selectedId === row.id} tabIndex={tabStop === row.id ? 0 : -1} data-row={row.id} data-kind={row.kind}
          className={`stree-row stree-${row.kind}${row.expanded ? ' open' : ''}${selectedId === row.id ? ' selected' : ''}`}
          onClick={() => { setFocusId(row.id); if (row.expandable) setOpen(row, !row.expanded); }} onFocus={() => setFocusId(row.id)}>
          <span className="stree-twisty" aria-hidden="true">
            {row.expandable && <Icon name={row.expanded ? 'chevronDown' : 'chevron'} size={14} />}
          </span>
          <RowBody row={row} now={now} />
        </div>
        {row.expanded && (
          <div role="group" className="stree-group">
            {kids.map(item)}
            {row.kind === 'project' && <ListState id={row.id} empty={kids.length === 0} onRetry={() => loadList(api, row.machine, row.project!)} />}
            {row.kind === 'session' && <SessionDetail session={row.session!} now={now} />}
          </div>
        )}
      </Fragment>
    );
  };

  return (
    <div ref={tree} className={`stree stree-${variant}`} role="tree" aria-label="Recent sessions" onKeyDown={onKey}>
      {(children.get(null) ?? []).map(item)}
    </div>
  );
}

function RowBody({ row, now }: { row: SessionTreeRow; now: number }) {
  const machine = useApp(s => s.machines.find(m => m.name === row.machine));
  const conn = useApp(s => s.conn);
  if (row.kind === 'machine') {
    const online = conn === 'online';
    return (
      <>
        {machine && <MachineGlyph state={machine.state} online={online} />}
        <span className="stree-title mono">{row.machine}</span>
        <span className="stree-meta">
          {machine && (machine.state !== 'online' || !online)
            ? machineStateLabel(online ? machine.state : 'offline')
            : `${machine?.projects.length ?? 0} project${machine?.projects.length === 1 ? '' : 's'}`}
        </span>
      </>
    );
  }
  if (row.kind === 'project') {
    const list = lists.get(row.id);
    return (
      <>
        <span className="stree-title mono">{row.project}</span>
        <span className="stree-meta">
          {list?.state === 'loading' ? <span className="spinner stree-spin" role="img" aria-label="Loading" /> : list?.value ? list.value.length : null}
        </span>
      </>
    );
  }
  const s = row.session!;
  return (
    <>
      <span className="stree-title">{sessionTitle(s)}</span>
      {s.openElsewhere && <span className="stree-open" title="Probably open elsewhere"><span className="visually-hidden">, </span>open</span>}
      <span className="stree-meta" title={new Date(s.lastActivity).toLocaleString('en-AU')}>
        <span className="visually-hidden">, last active </span>{timeAgo(s.lastActivity, now)}
      </span>
    </>
  );
}

/** Under an open project: loading (first time), the error with Retry, or "No sessions". */
function ListState({ id, empty, onRetry }: { id: string; empty: boolean; onRetry: () => void }) {
  const list = lists.get(id);
  if (!list || (list.state === 'loading' && !list.value)) return <p className="stree-note">Loading sessions…</p>;
  if (list.state === 'error') {
    return (
      <p className="stree-note stree-error" role="alert">
        {list.error ?? 'Could not load the sessions.'} <button type="button" className="link-btn" onClick={onRetry}>Retry</button>
      </p>
    );
  }
  return empty ? <p className="stree-note">No sessions in this project yet.</p> : null;
}

function loadPreview(api: Api, s: SessionInfo): void {
  previews.load(sessionKey(s), () => api.sessionPreview(s.sessionId, s.machine, s.project));
}

/** An open session: its last messages, then Continue as a copy and Resume here. */
function SessionDetail({ session: s, now }: { session: SessionInfo; now: number }) {
  const { api, store } = useServices();
  const openTask = useOpenTask();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = sessionKey(s);
  const preview = previews.get(key);
  const blocked = resumeBlocked(s);
  const reasonId = `${key}-why`;

  const go = async (fork: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const task = await api.continueSession(s.sessionId, { machine: s.machine, project: s.project, fork });
      store.set(st => withTasks(st, [task]));
      // A new thread named after the session: have it before the workspace opens on it.
      try { const { thread } = await api.thread(task.threadId); store.set(st => withThread(st, thread)); } catch { /* the live message brings it */ }
      openTask(task.threadId, task.id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stree-detail" aria-label={`${sessionTitle(s)}: preview`} role="group">
      <div className="stree-preview">
        {(!preview || (preview.state === 'loading' && !preview.value)) && <p className="stree-note">Loading the preview…</p>}
        {preview?.state === 'error' && <p className="stree-note stree-error">{preview.error}</p>}
        {preview?.value?.length === 0 && <p className="stree-note">No messages to show.</p>}
        {preview?.value?.map((m, i) => (
          <div key={i} className={`pv pv-${m.role}`}>
            <span className="pv-who">{m.role === 'user' ? 'You' : 'Claude'}</span>
            <span className="pv-text">{plainText(m.text)}</span>
          </div>
        ))}
      </div>
      <p className="stree-when">
        <span className="mono">{s.machine} · {s.project}</span> · last active {timeAgo(s.lastActivity, now) === 'now' ? 'just now' : `${timeAgo(s.lastActivity, now)} ago`}
      </p>
      <div className="stree-actions">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void go(true)}
          title="Carry on in a new copy of this session; the original is not changed">Continue as a copy</button>
        <button type="button" className="btn btn-sm" disabled={busy || !!blocked} aria-describedby={blocked ? reasonId : undefined}
          onClick={() => void go(false)} title={blocked ?? 'Carry on in this same session'}>Resume here</button>
        {busy && <span className="spinner" role="img" aria-label="Starting" />}
      </div>
      {blocked && <p id={reasonId} className="stree-why"><Icon name="warning" size={13} />{blocked}</p>}
      {error && <p className="stree-note stree-error" role="alert">{error}</p>}
    </div>
  );
}

/** The /sessions screen (Compact, Medium and Wide). */
export function SessionsPage() {
  return (
    <div className="page page-sessions">
      <SessionsTree variant="page" />
      <p className="page-foot">Claude Code sessions on each machine, newest first. Continue as a copy leaves the original unchanged; Resume here carries on in the same session.</p>
    </div>
  );
}
