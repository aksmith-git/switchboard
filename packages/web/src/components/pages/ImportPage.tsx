import { useEffect, useId, useState } from 'react';
import { IMPORT_MAX, type SessionInfo } from '@switchboard/protocol';
import { useApp, useNow, useServices } from '../../app.ts';
import { errorText } from '../../api.ts';
import { messageTimeFull, timeAgo } from '../../format.ts';
import {
  filterSessions, IMPORT_SOURCES, importBody, importKey, importLabel, importMachines, importThreads, importTitle, NEW_THREAD, sourceBadge,
  sourceCounts, toggled, type ImportSource,
} from '../../importSessions.ts';
import { withTasks, withThread } from '../../store.ts';
import { importFrom, useOpenTask, usePref } from '../../ui.ts';

// Import chats (/import): pick a machine and project, see its earlier chats from Claude Code (VS Code, the CLI) and
// Codex, newest first, search them, tick one or several, and import them into a new or existing thread. Each becomes a
// resting task whose tab shows the earlier conversation; nothing runs, and no usage is spent, until a message is sent.
// A Claude Code chat then continues as a fork; a Codex chat starts a Claude session that is given the conversation.
// The session files are only read. Logic in importSessions.ts.

interface Load { key: string; state: 'loading' | 'ok' | 'error'; value: SessionInfo[]; error: string | null }

export function ImportPage() {
  const { api, store } = useServices();
  const machines = useApp(s => s.machines);
  const threads = useApp(s => s.threads);
  const conn = useApp(s => s.conn);
  const from = usePref(importFrom);
  const openTask = useOpenTask();
  const now = useNow();
  const ids = useId();

  const choices = importMachines(machines);
  const machine = choices.find(m => m.name === from.machine) ?? choices.find(m => m.state === 'online') ?? choices[0] ?? null;
  const project = machine ? (machine.projects.includes(from.project ?? '') ? from.project! : machine.projects[0]) : null;
  const online = conn === 'online' && machine?.state === 'online';
  const key = machine && project ? `${machine.name}/${project}` : '';

  const [load, setLoad] = useState<Load | null>(null);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState('');
  const [source, setSource] = useState<ImportSource | 'all'>('all');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState(NEW_THREAD);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPicked(new Set());
    setError(null);
    if (!machine || !project || !online) { setLoad(null); return; }
    let live = true;
    setLoad(l => ({ key, state: 'loading', value: l?.key === key ? l.value : [], error: null }));
    api.importSessions(machine.name, project).then(
      value => { if (live) setLoad({ key, state: 'ok', value, error: null }); },
      e => { if (live) setLoad(l => ({ key, state: 'error', value: l?.key === key ? l.value : [], error: errorText(e) })); },
    );
    return () => { live = false; };
    // Loads again for a new machine or project, a connection that comes back, or Retry.
  }, [key, online, reload, api]);

  const all = load?.key === key ? load.value : [];
  const shown = filterSessions(all, query, source);
  const counts = sourceCounts(all);
  const pickedList = filterSessions(all, '', 'all').filter(s => picked.has(importKey(s)));
  const intoThreads = importThreads(threads);
  const full = picked.size >= IMPORT_MAX;

  const choose = (m: string, p?: string) => importFrom.set(() => ({ machine: m, ...(p ? { project: p } : {}) }));

  const run = async () => {
    if (!machine || !project || pickedList.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.importChats(importBody(machine.name, project, pickedList, target));
      store.set(st => withTasks(st, res.tasks));
      try { const { thread } = await api.thread(res.threadId); store.set(st => withThread(st, thread)); } catch { /* the live message brings it */ }
      setPicked(new Set());
      openTask(res.threadId, res.tasks[0].id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  if (choices.length === 0) {
    return <div className="page page-import"><p className="imp-note imp-pad">No machines with projects yet.</p></div>;
  }

  return (
    <div className="page page-import">
      <div className="imp-controls">
        <label className="imp-field">
          <span className="imp-label">Machine</span>
          <select className="select" value={machine?.name ?? ''} onChange={e => choose(e.target.value)}>
            {choices.map(m => <option key={m.name} value={m.name}>{m.name}{m.state === 'online' ? '' : ' (offline)'}</option>)}
          </select>
        </label>
        <label className="imp-field">
          <span className="imp-label">Project</span>
          <select className="select" value={project ?? ''} onChange={e => machine && choose(machine.name, e.target.value)}>
            {machine?.projects.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        </label>
        <input type="search" className="input imp-search" placeholder="Search chats" aria-label="Search chats" value={query}
          onChange={e => setQuery(e.target.value)} />
        <div className="imp-sources" role="group" aria-label="Where the chats came from">
          {IMPORT_SOURCES.filter(s => s.id === 'all' || counts[s.id] > 0).map(s => (
            <button key={s.id} type="button" className="chip" aria-pressed={source === s.id} onClick={() => setSource(s.id)}>
              <span className="chip-face">{s.label} <span className="imp-count">{counts[s.id]}</span></span>
            </button>
          ))}
        </div>
      </div>

      <div className="imp-list" role="group" aria-label="Chats" aria-busy={load?.state === 'loading'}>
        {!online && <p className="imp-note imp-pad">{conn !== 'online' ? 'Switchboard is offline.' : `The ${machine?.name} is offline: its chats can be imported when it is back.`}</p>}
        {online && load?.state === 'loading' && all.length === 0 && <p className="imp-note imp-pad">Loading chats…</p>}
        {online && load?.state === 'error' && (
          <p className="imp-note imp-pad imp-error" role="alert">
            {load.error ?? 'Could not load the chats.'} <button type="button" className="link-btn" onClick={() => setReload(n => n + 1)}>Retry</button>
          </p>
        )}
        {online && load?.state === 'ok' && all.length === 0 && <p className="imp-note imp-pad">No chats in this project yet.</p>}
        {all.length > 0 && shown.length === 0 && <p className="imp-note imp-pad">No chats match.</p>}
        {shown.map(s => {
          const k = importKey(s);
          const on = picked.has(k);
          const sub = s.lastPrompt && s.lastPrompt !== s.title ? s.lastPrompt : null;
          return (
            <label key={k} className={`imp-row${on ? ' on' : ''}`}>
              <input type="checkbox" className="imp-check" checked={on} disabled={busy || (!on && full)}
                onChange={() => setPicked(p => toggled(p, k, IMPORT_MAX))} />
              <span className="imp-main">
                <span className="imp-title">{importTitle(s)}</span>
                {sub && <span className="imp-sub">{sub}</span>}
              </span>
              <span className="imp-meta">
                <span className={`pill imp-badge imp-${s.agent ?? 'claude'}`}>{sourceBadge(s)}</span>
                <time dateTime={s.lastActivity} title={messageTimeFull(s.lastActivity)}>{timeAgo(s.lastActivity, now)}</time>
              </span>
            </label>
          );
        })}
      </div>

      <div className="imp-foot">
        <div className="imp-foot-row">
          <label className="imp-field imp-into">
            <span className="imp-label" id={`${ids}-into`}>Into</span>
            <select className="select" value={target} onChange={e => setTarget(e.target.value)} aria-labelledby={`${ids}-into`}>
              <option value={NEW_THREAD}>A new thread</option>
              {intoThreads.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
            </select>
          </label>
          <button type="button" className="btn btn-primary" disabled={busy || pickedList.length === 0 || !online} onClick={() => void run()}>
            {busy ? 'Importing…' : importLabel(pickedList.length)}
          </button>
        </div>
        {full && <p className="imp-note">{IMPORT_MAX} chats is the most one import takes.</p>}
        {error && <p className="imp-note imp-error" role="alert">{error}</p>}
        <p className="imp-note">
          Each chat opens as a task showing the earlier conversation. Nothing runs until you send a message: a Claude Code chat then
          continues as a fork, and a Codex chat starts a Claude session that is given the conversation. The original chats are never changed.
        </p>
      </div>
    </div>
  );
}
