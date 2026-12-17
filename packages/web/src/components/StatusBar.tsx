import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { MachineStatus, UsageLimit } from '@switchboard/protocol';
import { useApp, useMonitor, useNow, useUsage } from '../app.ts';
import { lastSync } from '../decisions.ts';
import { resetText, statusUsage } from '../format.ts';
import { machineGlyph } from '../glyphs.ts';
import { needsHelp } from '../machineHelp.ts';
import type { LayoutKind } from '../layout.ts';
import { countdownTo, gbText, memPercent, percentText, pingText, shortLimit, spendText, taskCounts } from '../metrics.ts';
import type { Sample } from '../monitor.ts';
import { offlineText } from '../offline.ts';
import { fitStatus, formKey, parseStatusItems, sameFit, statusPlan, type StatusPart, type StatusSlot } from '../statusFit.ts';
import { needsTotal } from '../tree.ts';
import { currentLimits, splitLimits } from '../usageBars.ts';
import { statusItems, usePref } from '../ui.ts';
import { MachineGlyph, RunningGlyph, StateGlyph } from './Glyphs.tsx';
import { Icon } from './Icons.tsx';
import { MachineHead, MachineStatsList, machineTitle, Pct, Spark } from './Meters.tsx';
import { Popover } from './Popover.tsx';

// The status bar (HANDOFF-B §5, plan 7 P6): global state on every screen, every item a button with a tooltip.
// - Left: the connection and its round trip, each machine (dot, name, busy/slots, CPU and memory meters), and the
//   running, queued and waiting counts.
// - Right: today's spend, the Needs you bell, the 5-hour % and its countdown, weekly %, and the per-model (Fable) %.
// Which items show, and in which form, comes from statusFit.ts: the bar's width (a ResizeObserver) and each form's
// measured width, by priority. On Wide each half of the screen has its own half of the bar (part 'left' and 'right'),
// so nothing sits on the fold. A machine and the spend open popovers; the rest open their place.

export interface StatusActions {
  /** The connection item, and a machine's popover link: Settings, Machines (that machine). */
  onMachines: (machine?: string) => void;
  onNeeds: () => void;
  onUsage: () => void;
  /** The counts: Home's Running now list. */
  onRunning: () => void;
}

type PopWhat = { kind: 'machine'; name: string } | { kind: 'spend' };
type Pop = PopWhat & { anchor: HTMLElement };

/** A form's width before it has been drawn once. */
function estimate(machines: number) {
  return (slot: StatusSlot, form: string): number => {
    switch (slot) {
      case 'connection': return form === 'icon' ? 34 : form === 'ms' ? 84 : 130;
      case 'machines': return 8 + machines * (form === 'dots' ? 26 : form === 'named' ? 84 : 176);
      case 'counts': return 112;
      case 'spend': return 62;
      case 'bell': return 44;
      case 'fiveHour': return 116;
      case 'weekly': return 64;
      case 'fable': return 84;
    }
  };
}

const EMPTY: readonly Sample[] = [];

export function StatusBar({ part, kind, actions }: { part: StatusPart; kind: LayoutKind; actions: StatusActions }) {
  const conn = useApp(s => s.conn);
  const machines = useApp(s => s.machines);
  const approvals = useApp(s => s.approvals);
  const usage = useUsage();
  const tasks = useApp(s => s.tasks);
  const rtt = useMonitor(s => s.rtt);
  const stats = useMonitor(s => s.stats);
  const history = useMonitor(s => s.history);
  // Settings stores the toggles as { id: false } (settingsData.ts); the bar wants the set of hidden ids.
  const toggles = usePref(statusItems);
  const hidden = useMemo(() => parseStatusItems(toggles), [toggles]);
  const now = useNow();
  const [pop, setPop] = useState<Pop | null>(null);
  const footer = useRef<HTMLElement>(null);
  const widths = useRef<Record<string, number>>({});
  const [, setWidth] = useState(0);

  const online = conn === 'online';
  const needs = useMemo(() => needsTotal(approvals), [approvals]);
  const counts = useMemo(() => taskCounts(Object.values(tasks)), [tasks]);
  // A limit whose window has reset since the reading waits for the next one (usageBars.ts limitReset).
  const limits = currentLimits(usage?.limits ?? [], now);
  const fiveHour = limits.find(l => l.limit === 'five_hour') ?? null;
  const weekly = limits.length ? statusUsage(limits) : null;
  const models = splitLimits(limits).models;

  // Slots with nothing to say stay out of the plan: no stats yet, no usage reading, no machines.
  const has: Record<StatusSlot, boolean> = {
    connection: true, machines: machines.length > 0, counts: true, spend: stats !== null, bell: true,
    fiveHour: fiveHour !== null, weekly: weekly !== null, fable: models.length > 0,
  };
  const plan = statusPlan(kind, part, hidden, online).filter(p => has[p.slot]);
  const planKey = plan.map(p => `${p.slot}:${p.forms.map(f => f.form).join('|')}`).join(',');
  const [fit, setFit] = useState<ReadonlyMap<StatusSlot, string>>(() => new Map(plan.map(p => [p.slot, p.forms[p.forms.length - 1].form])));

  // Measure what is drawn, then fit the plan to the bar's width. Runs after every render, before paint; it settles
  // once each form drawn has been measured.
  useLayoutEffect(() => {
    const el = footer.current;
    if (!el) return;
    for (const node of el.querySelectorAll<HTMLElement>(':scope > [data-slot]')) {
      widths.current[formKey(node.dataset.slot as StatusSlot, node.dataset.form ?? '')] = Math.ceil(node.getBoundingClientRect().width);
    }
    const next = fitStatus(plan, widths.current, el.clientWidth - 1, estimate(machines.length));
    if (!sameFit(next, fit)) setFit(next);
  });
  useEffect(() => {
    const el = footer.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { setPop(null); }, [planKey]);

  const toggle = (e: MouseEvent<HTMLElement>, next: PopWhat) => {
    const anchor = e.currentTarget;
    setPop(p => (p && p.anchor === anchor ? null : { ...next, anchor }));
  };
  const closePop = (refocus: boolean) => {
    const a = pop?.anchor;
    setPop(null);
    if (refocus && a?.isConnected) a.focus();
  };

  const slot = (s: StatusSlot): ReactNode => {
    const form = fit.get(s);
    if (!form) return null;
    switch (s) {
      case 'connection':
        if (!online) {
          return (
            <button key={s} type="button" data-slot={s} data-form={form} className={`sb-item sb-conn${conn === 'reconnecting' ? ' sb-offline' : ''}`}
              onClick={() => actions.onMachines()}>
              <Icon name="cloudOff" size={14} /><span>{conn === 'connecting' ? 'Connecting…' : 'Reconnecting…'}</span>
            </button>
          );
        }
        return (
          <button key={s} type="button" data-slot={s} data-form={form} className="sb-item sb-conn"
            aria-label={`Connected${rtt !== null ? `, round trip ${rtt} ms` : ''}. Open the machines in Settings`}
            title={`Connected to the coordinator${rtt !== null ? `\nRound trip: ${pingText(rtt)}` : ''}\nOpens Settings → Machines`}
            onClick={() => actions.onMachines()}>
            <Icon name="connected" size={14} className="text-accent-glyph" />
            {form === 'ms' && <span className="mono sb-num">{rtt !== null ? pingText(rtt) : 'Connected'}</span>}
          </button>
        );
      case 'machines':
        return (
          <span key={s} data-slot={s} data-form={form} className={`sb-machines${online ? '' : ' dim'}`}>
            {machines.map(m => (
              <MachineItem key={m.name} m={m} form={form} online={online} history={history[m.name] ?? EMPTY}
                open={pop?.kind === 'machine' && pop.name === m.name} onClick={e => toggle(e, { kind: 'machine', name: m.name })} />
            ))}
          </span>
        );
      case 'counts':
        // One button per count, so each is named by its own number ("2 running"); all open Running now.
        return (
          <span key={s} data-slot={s} data-form={form} className="sb-counts">
            {([['running', counts.running, 'Running'], ['queued', counts.queued, 'Queued'], ['waiting', counts.waiting, 'Waiting for you']] as const).map(([k, n, words]) => (
              <button key={k} type="button" className={`sb-item sb-count sb-count-${k}${n ? '' : ' zero'}`} onClick={actions.onRunning}
                aria-label={`${n} ${k}. Open the running tasks on Home`} title={`${words}: ${n}\nOpens Running now on Home`}>
                {k === 'running' ? <RunningGlyph count={n} labelled /> : <StateGlyph state={k} labelled />}<span className="mono">{n}</span>
              </button>
            ))}
          </span>
        );
      case 'spend':
        return stats && (
          <button key={s} type="button" data-slot={s} data-form={form} className="sb-item sb-spend" aria-haspopup="dialog"
            aria-expanded={pop?.kind === 'spend'} aria-label={`Spent today ${spendText(stats.costToday)}. Show spend`}
            title={`Spent today: ${spendText(stats.costToday)}\nThis week: ${spendText(stats.costWeek)}\nTurns today: ${stats.turnsToday}`}
            onClick={e => toggle(e, { kind: 'spend' })}>
            <span className="mono sb-num">{spendText(stats.costToday)}</span>
          </button>
        );
      case 'bell':
        return (
          <button key={s} type="button" data-slot={s} data-form={form} className={`sb-item sb-bell${needs > 0 ? ' text-warn' : ''}`} onClick={actions.onNeeds}
            aria-label={needs === 0 ? 'Nothing needs you' : `${needs} need${needs === 1 ? 's' : ''} you`}
            title={needs === 0 ? 'Nothing needs you' : `${needs} waiting for your answer`}>
            <Icon name="bell" size={14} />{needs > 0 && <span className="mono">{needs}</span>}
          </button>
        );
      case 'fiveHour':
        return fiveHour && <LimitItem key={s} slot={s} form={form} limit={fiveHour} short="5h" now={now} countdown onClick={actions.onUsage} />;
      case 'weekly':
        return weekly && (
          <button key={s} type="button" data-slot={s} data-form={form} className="sb-item sb-usage" onClick={actions.onUsage}
            aria-label={`Usage${usage?.machine ? ` on ${usage.machine}` : ''}: ${weekly.label} ${weekly.percent}%`}
            title={`${usage?.machine ? `${usage.machine}\n` : ''}${limitTitle(weekly, now)}`}>
            <Icon name="gauge" size={14} className="text-muted" /><Pct value={weekly.percent} className="usage-pct" />
          </button>
        );
      case 'fable':
        return (
          <button key={s} type="button" data-slot={s} data-form={form} className="sb-item sb-fable" onClick={actions.onUsage}
            aria-label={`${models.map(l => `${shortLimit(l.label)} ${l.percent}%`).join(' ')}. Per-model usage: ${models.map(l => `${l.label} ${l.percent}%`).join(', ')}`}
            title={models.map(l => limitTitle(l, now)).join('\n\n')}>
            {models.map((l, i) => (
              <Fragment key={l.limit}>
                {i > 0 && ' '}
                <span className="sb-limit"><span className="sb-label">{shortLimit(l.label)}</span>{' '}<Pct value={l.percent} /></span>
              </Fragment>
            ))}
          </button>
        );
    }
  };

  const left = plan.filter(p => p.slot === 'connection' || p.slot === 'machines' || p.slot === 'counts');
  const right = plan.filter(p => !left.includes(p));
  const popMachine = pop?.kind === 'machine' ? machines.find(m => m.name === pop.name) : undefined;

  return (
    <>
      {conn === 'reconnecting' && <OfflineBanner part={part} />}
      <footer ref={footer} className={`statusbar statusbar-${part}`} aria-label={part === 'right' ? 'Needs you and usage' : 'Status'}>
        {left.map(p => slot(p.slot))}
        <span className="sb-spacer" />
        {right.map(p => slot(p.slot))}
      </footer>
      {pop?.kind === 'machine' && popMachine && (
        <Popover anchor={pop.anchor} label={`${popMachine.name} stats`} onClose={closePop} className="pop-machine">
          <div className="pop-head"><MachineHead machine={popMachine} online={online} /></div>
          <MachineStatsList machine={popMachine} history={history[popMachine.name] ?? EMPTY} />
          <div className="pop-foot">
            <button type="button" className="link-btn" onClick={() => { setPop(null); actions.onMachines(popMachine.name); }}>
              {needsHelp(popMachine, online) ? "What’s wrong and how to fix it" : `Open ${popMachine.name} in Settings`}
            </button>
          </div>
        </Popover>
      )}
      {pop?.kind === 'spend' && stats && (
        <Popover anchor={pop.anchor} label="Spend" onClose={closePop} className="pop-spend">
          <div className="pop-head"><span className="strong">Spend</span></div>
          <dl className="mstats">
            <dt>Today</dt><dd className="mono">{spendText(stats.costToday)}</dd>
            <dt>This week</dt><dd className="mono">{spendText(stats.costWeek)}</dd>
            <dt>Turns today</dt><dd className="mono">{stats.turnsToday}</dd>
          </dl>
          <p className="pop-note">Task turns since midnight and since Monday. Router turns are not counted.</p>
        </Popover>
      )}
    </>
  );
}

function MachineItem({ m, form, online, history, open, onClick }: {
  m: MachineStatus; form: string; online: boolean; history: readonly Sample[]; open: boolean; onClick: (e: MouseEvent<HTMLButtonElement>) => void;
}) {
  const g = machineGlyph(m.state, online);
  const s = online ? m.stats : null;
  // The name starts with what the item shows, word for word (WCAG 2.5.3), then says it in words.
  const shows = form === 'dots' ? m.name : [m.name, s && `${s.busy}/${s.slots}`, form === 'stats' && s && `${percentText(s.cpu)} ${memPercent(s)}%`].filter(Boolean).join(' ');
  const label = `${shows}. ${m.name}: ${g.label}${m.detail ? `, ${m.detail}` : ''}${s ? `, ${s.busy} of ${s.slots} slots busy, CPU ${percentText(s.cpu)}, memory ${memPercent(s)}%` : ''}. Show its stats`;
  return (
    <button type="button" className={`sb-item sb-machine sb-machine-${form}`} data-machine={m.name} data-state={online ? m.state : 'offline'}
      aria-label={label} title={machineTitle(m, online)} aria-haspopup="dialog" aria-expanded={open} onClick={onClick}>
      <MachineGlyph state={m.state} online={online} />
      {form !== 'dots' && <span className="mono">{m.name}</span>}
      {form !== 'dots' && s && ' '}{form !== 'dots' && s && <span className="mono sb-faint sb-slots">{s.busy}/{s.slots}</span>}
      {form === 'stats' && s && (
        <>
          {' '}<span className="sb-meter" title={`CPU ${percentText(s.cpu)}`}><Spark values={history.map(x => x.cpu)} bars={6} kind="cpu" /><Pct value={s.cpu} /></span>
          {' '}<span className="sb-meter" title={`Memory ${memPercent(s)}% (${gbText(s.memUsed)} of ${gbText(s.memTotal)}) in use, not counting reclaimable file cache`}>
            <Spark values={history.map(x => x.mem)} bars={6} kind="mem" /><Pct value={memPercent(s)} />
          </span>
        </>
      )}
    </button>
  );
}

function limitTitle(l: UsageLimit, now: number): string {
  const reset = resetText(l.resetsAt, now);
  return `${l.label}: ${l.percent}%${reset ? `\n${reset.charAt(0).toUpperCase()}${reset.slice(1)}` : ''}\nOpens Usage`;
}

function LimitItem({ slot, form, limit, short, now, countdown, onClick }: {
  slot: StatusSlot; form: string; limit: UsageLimit; short: string; now: number; countdown?: boolean; onClick: () => void;
}) {
  const left = countdown ? countdownTo(limit.resetsAt, now) : '';
  return (
    <button type="button" data-slot={slot} data-form={form} className={`sb-item sb-${slot}`} onClick={onClick}
      aria-label={`${short} ${limit.percent}%${left ? ` ${left}` : ''}. Usage: ${limit.label} ${limit.percent}%${left ? `, resets in ${left}` : ''}`}
      title={limitTitle(limit, now)}>
      <span className="sb-label">{short}</span>{' '}<Pct value={limit.percent} />{' '}
      {left && <span className="mono sb-faint">{left}</span>}
    </button>
  );
}

/**
 * Above the status bar while offline (HANDOFF-B §5 "Offline", D11): when the data was last in step, and that approvals
 * will send later. On Wide each half of the bar carries its half of the banner, so nothing crosses the fold.
 */
function OfflineBanner({ part }: { part: StatusPart }) {
  const synced = usePref(lastSync);
  const now = useNow();
  const t = offlineText(synced, now);
  const text = part === 'left' ? t.data : part === 'right' ? t.approvals : `${t.data} ${t.approvals}`;
  return (
    <div className={`offline-banner offline-${part}`} role="status">
      {part !== 'right' && <Icon name="cloudOff" size={14} />}
      <span>{text}</span>
    </div>
  );
}
