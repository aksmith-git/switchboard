import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Effort, TaskInfo } from '@switchboard/protocol';
import { useApp, useNow, useServices } from '../app.ts';
import { errorText } from '../api.ts';
import { withTarget } from '../composer.ts';
import { exportThread } from '../download.ts';
import { timeAgo } from '../format.ts';
import { defaultOptionLabel, EFFORTS, modelChoices, sameModel } from '../modelEffort.ts';
import {
  BULK_COMMANDS, commandItems, flatItems, GROUP_LABEL, paletteSections, parsePaletteQuery, type PaletteItem, type PaletteSection,
} from '../palette.ts';
import { machineProjects, withRecent } from '../projects.ts';
import { ROUTER_TAB } from '../route.ts';
import { draftKey, withDraft, withThread } from '../store.ts';
import { moveActive, switcherMeta } from '../switcher.ts';
import { setThemeChoice, toggledTheme } from '../theme.ts';
import { buildTree, type TreeThread } from '../tree.ts';
import { isScriptThread } from '../threadOrder.ts';
import { recentProjects, useOpenTask, useOpenThread } from '../ui.ts';
import { RenameDialog } from './actions.tsx';
import { requestBulk } from './BulkActions.tsx';
import { composerId } from './Composer.tsx';
import { StateGlyph } from './Glyphs.tsx';
import { shownState } from '../subagents.ts';
import { Icon, type IconName } from './Icons.tsx';
import { useActiveRow, useWholeRows } from './listHooks.ts';
import { setTargetEffort, setTargetModel, targetValues, type ModelTarget } from './ModelPill.tsx';
import { highlight } from './ProjectPicker.tsx';

// Ctrl/Cmd+K (plan 7 P10): the thread switcher grown into a command palette, still drawn as plan 6's VS Code quick
// pick. One input over grouped results: threads, tasks, projects ("New task on pc in demo…", which opens the router
// composer with that target) and commands. A leading ">" keeps only the commands (palette.ts ranks and filters).
// Model ▸ and Effort ▸ open a second list for the open tab: the task's, or the thread's defaults for new tasks. Up /
// Down move, Enter runs, Esc or a click outside closes, and focus goes back where it was.

export interface PaletteContext {
  /** The open thread, if any. */
  threadId: string | null;
  /** The open tab: ROUTER_TAB or a task id (null with no thread open). */
  tab: string | null;
}

type Payload =
  | { kind: 'thread'; node: TreeThread }
  | { kind: 'task'; task: TaskInfo }
  | { kind: 'project'; machine: string; project: string; path: string }
  | { kind: 'command'; id: string }
  | { kind: 'choice'; run: () => Promise<void>; checked: boolean };

const COMMAND_ICONS: Record<string, IconName> = {
  'new-thread': 'plus', 'go-home': 'threads', 'open-settings': 'gear', 'toggle-theme': 'edit', 'archive-thread': 'x',
  'rename-thread': 'edit', 'export-thread': 'copy', model: 'router', effort: 'gauge', 'open-usage': 'gauge', 'open-sessions': 'history', 'open-import': 'download',
  'archive-finished': 'x', 'archive-all': 'x', 'unarchive-all': 'history', 'delete-archived': 'x', 'delete-all': 'x',
};

export function CommandPalette({ context, onClose, onNewThread }: { context: PaletteContext; onClose: () => void; onNewThread: () => void }) {
  const services = useServices();
  const { api, store, router } = services;
  const threads = useApp(s => s.threads);
  const tasks = useApp(s => s.tasks);
  const approvals = useApp(s => s.approvals);
  const machines = useApp(s => s.machines);
  const openThread = useOpenThread();
  const openTask = useOpenTask();
  const now = useNow();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [page, setPage] = useState<'main' | 'model' | 'effort'>('main');
  const [renaming, setRenaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();

  const thread = context.threadId ? threads.find(t => t.id === context.threadId) : undefined;
  const task = context.tab && context.tab !== ROUTER_TAB ? tasks[context.tab] : undefined;
  const routerTab = context.tab === ROUTER_TAB;
  const target = useMemo<ModelTarget | null>(
    () => (task ? { kind: 'task', task } : thread && routerTab ? { kind: 'thread', thread } : null), [task, thread, routerTab]);
  const settings = useApp(s => s.settings);
  const fallback = target?.kind === 'thread' ? { model: settings?.taskModel ?? null, effort: settings?.taskEffort ?? null } : null;

  const nodes = useMemo(() => buildTree(threads, tasks, approvals), [threads, tasks, approvals]);
  const { items, payloads } = useMemo(() => {
    const payloads = new Map<string, Payload>();
    const items: PaletteItem[] = [];
    if (page !== 'main' && target) {
      const own = targetValues(target);
      const choices = page === 'model'
        ? modelChoices(own.model).map(c => ({ id: c.id, label: c.id === null ? defaultOptionLabel(fallback?.model ?? null, 'model') : c.label, checked: sameModel(c.id, own.model) }))
        : [{ id: null as Effort | null, label: defaultOptionLabel(fallback?.effort ?? null, 'effort'), checked: own.effort === null },
          ...EFFORTS.map(e => ({ id: e as Effort | null, label: e, checked: own.effort === e }))];
      for (const c of choices) {
        const id = `choice:${c.id ?? 'default'}`;
        items.push({ id, group: 'command', label: c.label });
        payloads.set(id, {
          kind: 'choice', checked: c.checked,
          run: () => (page === 'model' ? setTargetModel(services, target, c.id) : setTargetEffort(services, target, c.id as Effort | null)),
        });
      }
      return { items, payloads };
    }
    for (const node of nodes) {
      const id = `thread:${node.thread.id}`;
      // A script's thread is found too, but marked as one (threadOrder.ts: "Started by a script").
      const detail = node.thread.archivedAt ? 'archived' : isScriptThread(node.thread) ? 'started by a script' : undefined;
      items.push({ id, group: 'thread', label: node.thread.title, detail });
      payloads.set(id, { kind: 'thread', node });
    }
    const titleOf = new Map(threads.map(t => [t.id, t.title]));
    for (const t of Object.values(tasks).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
      const id = `task:${t.id}`;
      items.push({ id, group: 'task', label: t.title, detail: `${titleOf.get(t.threadId) ?? 'Thread'} · ${t.machine}`, keywords: `${t.machine} ${t.project}` });
      payloads.set(id, { kind: 'task', task: t });
    }
    for (const m of machines) {
      for (const p of machineProjects(m)) {
        const id = `project:${m.name}/${p.name}`;
        items.push({ id, group: 'project', label: `New task on ${m.name} in ${p.name}…`, detail: p.root ?? undefined, keywords: `${p.name} ${m.name}` });
        payloads.set(id, { kind: 'project', machine: m.name, project: p.name, path: p.path });
      }
    }
    for (const c of commandItems({ thread: !!thread, tab: target ? target.kind === 'task' ? 'task' : 'router' : null })) {
      items.push(c);
      payloads.set(c.id, { kind: 'command', id: c.id.slice('command:'.length) });
    }
    return { items, payloads };
  }, [page, target, fallback?.model, fallback?.effort, nodes, threads, tasks, machines, thread, services]);

  const sections: PaletteSection[] = useMemo(() => {
    if (page !== 'main') {
      const text = q.trim();
      const shown = text ? items.filter(i => i.label.toLowerCase().includes(text.toLowerCase())) : items;
      return shown.length ? [{ group: 'command', items: shown }] : [];
    }
    return paletteSections(items, q);
  }, [items, q, page]);
  const flat = useMemo(() => flatItems(sections), [sections]);
  const current = Math.min(active, Math.max(0, flat.length - 1));

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    input.current?.focus();
    return () => { if (opener?.isConnected && (document.activeElement === document.body || !document.activeElement)) opener.focus(); };
  }, []);
  const hover = useActiveRow(list, current, setActive);
  useWholeRows(list, true, `${q}\n${flat.length}`);

  const fail = (e: unknown) => setError(errorText(e));

  const startProject = async (machine: string, project: string) => {
    let id = context.threadId;
    if (!id) {
      const t = await api.createThread({ reuseEmpty: true });
      store.set(s => withThread(s, t));
      id = t.id;
    }
    const key = draftKey('thread', id);
    const names = machines.map(m => m.name);
    store.set(s => withDraft(s, key, withTarget(s.drafts[key] ?? '', names, machine, project)));
    recentProjects.set(r => withRecent(r, machine, project));
    onClose();
    router.go({ name: 'thread', threadId: id, tab: ROUTER_TAB });
    // The Router's composer, once it is on screen.
    let tries = 0;
    const focus = () => {
      const el = document.getElementById(composerId(key)) as HTMLTextAreaElement | null;
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } else if (++tries < 20) requestAnimationFrame(focus);
    };
    requestAnimationFrame(focus);
  };

  const runCommand = (id: string) => {
    if (id in BULK_COMMANDS) { onClose(); requestBulk({ kind: BULK_COMMANDS[id as keyof typeof BULK_COMMANDS] }); return; }
    switch (id) {
      case 'new-thread': onClose(); onNewThread(); return;
      case 'go-home': onClose(); router.go({ name: 'threads' }); return;
      case 'open-settings': onClose(); router.go({ name: 'settings' }); return;
      case 'open-usage': onClose(); router.go({ name: 'usage' }); return;
      case 'open-sessions': onClose(); router.go({ name: 'sessions' }); return;
      case 'open-import': onClose(); router.go({ name: 'import' }); return;
      case 'toggle-theme': setThemeChoice(toggledTheme(document.documentElement.dataset.theme)); onClose(); return;
      case 'rename-thread': setRenaming(true); return;
      case 'archive-thread':
        if (thread) api.patchThread(thread.id, { archived: true }).then(t => { store.set(s => withThread(s, t)); onClose(); router.go({ name: 'threads' }); }).catch(fail);
        return;
      case 'export-thread':
        if (thread) exportThread(api, thread.id).then(onClose, fail);
        return;
      case 'model':
      case 'effort':
        setPage(id); setQ(''); setActive(0); return;
    }
  };

  const run = (item: PaletteItem) => {
    const p = payloads.get(item.id);
    if (!p) return;
    switch (p.kind) {
      case 'thread': onClose(); openThread(p.node.thread.id); return;
      case 'task': onClose(); openTask(p.task.threadId, p.task.id); return;
      case 'project': startProject(p.machine, p.project).catch(fail); return;
      case 'command': runCommand(p.id); return;
      case 'choice': p.run().then(onClose, fail); return;
    }
  };

  if (renaming && thread) {
    return (
      <RenameDialog title={thread.title} onCancel={onClose}
        onSave={async title => {
          const t = await api.renameThread(thread.id, title);
          store.set(s => withThread(s, t));
          onClose();
        }} />
    );
  }

  const optionId = (i: number) => `${listId}-${i}`;
  const { commandsOnly } = parsePaletteQuery(q);
  const subject = target?.kind === 'task' ? 'this task' : 'new tasks in this thread';
  const placeholder = page === 'model' ? `Model for ${subject}` : page === 'effort' ? `Effort for ${subject}`
    : 'Threads, tasks, projects; > for commands';
  let index = 0;

  return (
    <div className="qp-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="quickpick palette" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="qp-input">
          {page === 'main'
            ? <Icon name={commandsOnly ? 'chevron' : 'search'} size={15} />
            : <button type="button" className="qp-back" aria-label="Back to all commands" onClick={() => { setPage('main'); setQ(''); input.current?.focus(); }}><Icon name="back" size={15} /></button>}
          {page !== 'main' && <span className="qp-sub">{page === 'model' ? 'Model' : 'Effort'} ▸</span>}
          <input ref={input} role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
            aria-activedescendant={flat.length ? optionId(current) : undefined}
            aria-label={page === 'main' ? 'Search threads, tasks, projects and commands' : placeholder}
            placeholder={placeholder} value={q} autoComplete="off" spellCheck={false}
            onChange={e => { setQ(e.target.value); setActive(0); setError(null); }}
            onKeyDown={e => {
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return; }
              if (e.key === 'Enter') { e.preventDefault(); if (flat[current]) run(flat[current]); return; }
              if (e.key === 'Backspace' && !q && page !== 'main') { e.preventDefault(); setPage('main'); return; }
              if (e.key === 'Tab') { e.preventDefault(); return; }
              if (e.key === 'Home' || e.key === 'End') return;
              const next = moveActive(current, flat.length, e.key);
              if (next !== null) { e.preventDefault(); setActive(next); }
            }} />
        </div>
        {error && <div className="composer-error palette-error" role="alert">{error}</div>}
        <div ref={list} id={listId} role="listbox" aria-label="Results" className="qp-list">
          {sections.map(section => (
            <div key={section.group} role="group" aria-labelledby={`${listId}-g-${section.group}`} className="qp-group">
              <div className="qp-group-label" id={`${listId}-g-${section.group}`}>
                {page === 'main' ? GROUP_LABEL[section.group] : page === 'model' ? 'Model' : 'Effort'}
              </div>
              {section.items.map(item => {
                const i = index++;
                return (
                  <div key={item.id} id={optionId(i)} role="option" aria-selected={i === current} data-index={i} data-id={item.id}
                    className={`qp-row${i === current ? ' active' : ''}`} onMouseMove={e => hover(i, e)}
                    onClick={() => run(item)}>
                    <Row item={item} payload={payloads.get(item.id)} query={parsePaletteQuery(q).text} now={now} />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        {flat.length === 0 && <p className="qp-empty" role="status">{commandsOnly ? 'No command matches.' : 'Nothing matches.'}</p>}
      </div>
    </div>
  );
}

function Row({ item, payload, query, now }: { item: PaletteItem; payload: Payload | undefined; query: string; now: number }): ReactNode {
  let glyph: ReactNode = null;
  let meta: ReactNode = item.detail ?? null;
  let warn = false;
  switch (payload?.kind) {
    case 'thread': {
      const n = payload.node;
      glyph = n.needs > 0 ? <StateGlyph state="waiting" labelled /> : n.latest ? <StateGlyph state={n.latest} labelled /> : <Icon name="router" size={14} />;
      meta = `${n.thread.archivedAt ? 'archived · ' : ''}${switcherMeta(n)} · ${ago(n.thread.updatedAt, now)}`;
      warn = n.needs > 0;
      break;
    }
    case 'task': glyph = <StateGlyph state={shownState(payload.task)} labelled />; break;
    case 'project': glyph = <Icon name="threads" size={14} />; break;
    case 'command': glyph = <Icon name={COMMAND_ICONS[payload.id] ?? 'chevron'} size={14} />; break;
    case 'choice': glyph = payload.checked ? <Icon name="check" size={14} label="Current" /> : null; break;
  }
  return (
    <>
      <span className="qp-glyph">{glyph}</span>
      <span className="qp-title">{highlight(item.label, query)}</span>
      {meta && <span className={`qp-meta${warn ? ' text-warn' : ''}`}>{meta}</span>}
    </>
  );
}

const ago = (iso: string, now: number) => (timeAgo(iso, now) === 'now' ? 'now' : `${timeAgo(iso, now)} ago`);
