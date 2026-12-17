import { useMemo, type ReactNode } from 'react';
import type { TaskInfo } from '@switchboard/protocol';
import { useApp, useMonitor, useNow } from '../app.ts';
import { timeAgo } from '../format.ts';
import { needsHelp } from '../machineHelp.ts';
import { elapsedText, modelEffort, runningTasks, spendText, todayCounts } from '../metrics.ts';
import type { Sample } from '../monitor.ts';
import { buildTree } from '../tree.ts';
import { isScriptThread } from '../threadOrder.ts';
import { splitLimits } from '../usageBars.ts';
import { useOpenTask, useOpenThread } from '../ui.ts';
import { StateGlyph } from './Glyphs.tsx';
import { Icon } from './Icons.tsx';
import { MachineHead, MachineStatsList } from './Meters.tsx';
import { NeedsYouList } from './NeedsYou.tsx';
import { UpdateNotice } from './UpdateNotice.tsx';
import { machineLabel, UsageBar } from './pages/Usage.tsx';

// Home (plan 7, P7): the main area at `/` on Wide and Desktop, a dashboard at VS Code welcome-page density. Quick
// actions on top, then panels in a responsive grid: Today, Machines (live CPU and memory with sparklines), Running now
// (every starting, working or waiting task, live), Needs you, Usage and Recent threads.

export interface HomeActions {
  onNew: () => void;
  onPalette: () => void;
  onSettings: () => void;
  /** A machine card's Settings link: Settings → that machine. */
  onMachine: (machine: string) => void;
  onUsage: () => void;
}

const EMPTY: readonly Sample[] = [];

export function Home({ actions }: { actions: HomeActions }) {
  return (
    <div className="home" data-slot="home">
      <div className="home-inner">
        <header className="home-top">
          <h1 className="home-title">Home</h1>
          <div className="home-actions">
            <button type="button" className="btn btn-sm btn-primary" onClick={actions.onNew}><Icon name="plus" size={14} />New thread</button>
            <button type="button" className="btn btn-sm" onClick={actions.onPalette} aria-keyshortcuts="Control+K Meta+K">
              <Icon name="search" size={14} />Command palette<kbd className="kbd">Ctrl K</kbd>
            </button>
            <button type="button" className="btn btn-sm" onClick={actions.onSettings}><Icon name="gear" size={14} />Settings</button>
          </div>
        </header>
        <UpdateNotice />
        <TodayPanel />
        <div className="home-grid">
          <MachinesPanel onMachine={actions.onMachine} />
          <RunningPanel />
          <Panel id="home-needs" title="Needs you"><NeedsYouList /></Panel>
          <UsageHomePanel onUsage={actions.onUsage} />
          <RecentPanel />
        </div>
      </div>
    </div>
  );
}

function Panel({ id, title, meta, className, children }: { id: string; title: string; meta?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`home-panel${className ? ` ${className}` : ''}`} aria-labelledby={`${id}-h`} id={id}>
      <h2 className="home-h" id={`${id}-h`} tabIndex={-1}>
        <span>{title}</span>
        {meta !== undefined && <span className="home-h-meta mono">{meta}</span>}
      </h2>
      <div className="home-body">{children}</div>
    </section>
  );
}

function TodayPanel() {
  const stats = useMonitor(s => s.stats);
  const tasks = useApp(s => s.tasks);
  const threads = useApp(s => s.threads);
  const now = useNow(60_000);
  const { finished, touched } = useMemo(() => todayCounts(Object.values(tasks), threads, now), [tasks, threads, now]);
  const tiles: [string, string, string][] = [
    ['spend', stats ? spendText(stats.costToday) : '–', 'Spent today'],
    ['turns', stats ? String(stats.turnsToday) : '–', 'Turns today'],
    ['finished', String(finished), 'Tasks finished'],
    ['touched', String(touched), 'Threads touched'],
  ];
  return (
    <section className="home-today" aria-labelledby="home-today-h">
      <h2 className="home-h" id="home-today-h"><span>Today</span>
        {stats && <span className="home-h-meta mono" title="Task turns since Monday">{spendText(stats.costWeek)} this week</span>}
      </h2>
      <dl className="home-tiles">
        {tiles.map(([key, value, label]) => (
          <div key={key} className="home-tile" data-tile={key}>
            <dt>{label}</dt>
            <dd className="mono">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function MachinesPanel({ onMachine }: { onMachine: (m: string) => void }) {
  const machines = useApp(s => s.machines);
  const conn = useApp(s => s.conn);
  const history = useMonitor(s => s.history);
  const online = conn === 'online';
  return (
    <Panel id="home-machines" title="Machines" meta={machines.length || undefined} className="home-panel-machines">
      {machines.length === 0 ? <p className="home-empty">No machines yet.</p> : (
        <div className="home-machines">
          {machines.map(m => (
            <article key={m.name} className="home-machine" data-machine={m.name} aria-label={m.name}>
              <div className="home-machine-head">
                <MachineHead machine={m} online={online} />
                {needsHelp(m, online)
                  ? <button type="button" className="link-btn" onClick={() => onMachine(m.name)} aria-label={`What’s wrong with the ${m.name}, and how to fix it`}>How to fix</button>
                  : <button type="button" className="link-btn" onClick={() => onMachine(m.name)} aria-label={`Open ${m.name} in Settings`}>Settings</button>}
              </div>
              <MachineStatsList machine={online ? m : { ...m, stats: null }} history={history[m.name] ?? EMPTY} />
            </article>
          ))}
        </div>
      )}
    </Panel>
  );
}

function RunningPanel() {
  const tasks = useApp(s => s.tasks);
  const busy = useMonitor(s => s.busy);
  const now = useNow(1000);
  const openTask = useOpenTask();
  const since = (t: TaskInfo) => busy[t.id]?.since ?? Date.parse(t.createdAt);
  const running = runningTasks(Object.values(tasks), since);
  return (
    <Panel id="home-running" title="Running now" meta={running.length}>
      {running.length === 0 ? <p className="home-empty">Nothing running.</p> : (
        <ul className="home-list">
          {running.map(t => (
            <li key={t.id}>
              <button type="button" className="home-run" data-task={t.id} onClick={() => openTask(t.threadId, t.id)}>
                <StateGlyph state={t.state} />
                <span className="home-run-title">{t.title}</span>
                <span className="home-run-time mono" title={`Running since ${new Date(since(t)).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })}`}>
                  {elapsedText(now - since(t))}
                </span>
                <span className="home-run-meta mono">
                  <span title="Machine · project">{t.machine} · {t.project}</span>
                  <span title="Model · effort">{modelEffort(t.model, t.effort)}</span>
                </span>
                <span className="home-run-cost mono" title="Cost so far">{spendText(t.costUsd)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function UsageHomePanel({ onUsage }: { onUsage: () => void }) {
  const usage = useApp(s => s.usage).filter(u => u.limits.length > 0);
  const now = useNow();
  return (
    <Panel id="home-usage" title="Usage">
      {usage.length === 0 ? <p className="home-empty">No reading yet. It arrives with the next Claude turn.</p> : usage.map(u => {
        const { plan, models } = splitLimits(u.limits);
        return (
          <div key={u.machine ?? 'unknown'} className="home-usage" data-machine={u.machine ?? undefined}>
            <p className="usage-machine">{machineLabel(u)}</p>
            {[...plan, ...models].map(l => <UsageBar key={l.limit} limit={l} now={now} />)}
          </div>
        );
      })}
      <button type="button" className="link-btn home-more" onClick={onUsage}>Open Usage</button>
    </Panel>
  );
}

function RecentPanel() {
  const threads = useApp(s => s.threads);
  const tasks = useApp(s => s.tasks);
  const approvals = useApp(s => s.approvals);
  const now = useNow();
  const openThread = useOpenThread();
  const recent = useMemo(() => buildTree(threads.filter(t => !t.archivedAt && !isScriptThread(t)).slice(0, 8), tasks, approvals), [threads, tasks, approvals]);
  return (
    <Panel id="home-recent" title="Recent threads">
      {recent.length === 0 ? <p className="home-empty">No threads yet. Start one with New thread.</p> : (
        <ul className="home-list">
          {recent.map(n => {
            const routing = n.thread.routerState === 'working' || n.thread.routerState === 'starting';
            return (
              <li key={n.thread.id}>
                <button type="button" className="home-thread" data-thread={n.thread.id} onClick={() => openThread(n.thread.id)}>
                  <span className="home-thread-glyph">
                    {n.needs > 0 ? <span className="pill-count" aria-label={`${n.needs} need${n.needs === 1 ? 's' : ''} you`}>{n.needs}</span>
                      : routing ? <StateGlyph state="working" />
                        : n.latest ? <StateGlyph state={n.latest} /> : <Icon name="router" size={13} className="text-muted" />}
                  </span>
                  <span className="home-thread-title">{n.thread.title}</span>
                  <span className="home-thread-meta mono">{n.tasks.length > 0 ? `${n.tasks.length} task${n.tasks.length === 1 ? '' : 's'} · ` : ''}{timeAgo(n.thread.updatedAt, now)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
