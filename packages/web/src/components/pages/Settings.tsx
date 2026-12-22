import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { MachineStatus, Settings } from '@switchboard/protocol';
import { useApp, useNow, useServices } from '../../app.ts';
import { errorText } from '../../api.ts';
import { machineStateLabel, timeAgo } from '../../format.ts';
import { parseRecord, Pref, withEntry } from '../../prefs.ts';
import { needsHelp } from '../../machineHelp.ts';
import { machineProjects } from '../../projects.ts';
import { disablePush, enablePush, pushState, type PushState } from '../../push.ts';
import { memoryText, rootCounts, uptimeText } from '../../settingsData.ts';
import { safeStorage } from '../../theme.ts';
import { collapsedViews, usePref } from '../../ui.ts';
import { MachineGlyph } from '../Glyphs.tsx';
import { Icon } from '../Icons.tsx';
import { MachineHelpView } from '../MachineHelp.tsx';
import { RecentChanges } from '../RecentChanges.tsx';
import { SideView } from '../SideView.tsx';
import { updateStatusText } from '../../updateNotice.ts';
import { UpdateNoticeView, useMarkUpdateSeen, useUpdateInfo } from '../UpdateNotice.tsx';
import { SetRow, Switch } from './SettingsControls.tsx';
import { AccountsSection } from './Accounts.tsx';
import { AboutSection, AppearanceSection, DataSection, DefaultsSection, ShortcutsSection, StatusBarSection, ThreadsSection } from './SettingsSections.tsx';

// Settings (HANDOFF-B §9, plan 7 P9): collapsible sections in the sidebar views' style, each remembering whether it is
// open (SideView): Defaults, Threads, Appearance, Status bar, Notifications, Updates, Claude accounts, Machines, Data, Keyboard shortcuts, About
// and Install. No plain form look: rows with a label, a muted line under it and the control on the right. The status
// bar's connection item and machine dots open this page on a machine (revealMachine): its section and row open,
// scroll into view and take focus.

const MACHINES_VIEW = 'settings-machines';
/** Machine rows closed by hand (they start open). */
const machineClosed = new Pref(safeStorage(), 'switchboard.settingsMachines', parseRecord<boolean>('boolean'));

let reveal = { machine: null as string | null, seq: 0 };
let revealed = 0;
const revealListeners = new Set<() => void>();

/** Asks Settings to show the Machines section, and that machine's row when given. */
export function revealMachine(machine?: string): void {
  collapsedViews.set(v => withEntry(v, MACHINES_VIEW, undefined));
  reveal = { machine: machine ?? null, seq: reveal.seq + 1 };
  for (const l of revealListeners) l();
}
const subscribeReveal = (l: () => void) => { revealListeners.add(l); return () => { revealListeners.delete(l); }; };

export function SettingsPage() {
  const { api, store } = useServices();
  const settings = useApp(s => s.settings);
  const [push, setPush] = useState<PushState | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { pushState(api).then(setPush).catch(() => setPush('unsupported')); }, [api]);

  const save = async (patch: Partial<Settings>) => {
    setError(null);
    try {
      const s = await api.saveSettings(patch);
      store.set(st => ({ ...st, settings: s }));
    } catch (e) {
      setError(errorText(e));
    }
  };
  const togglePush = async () => {
    setError(null);
    try { setPush(push === 'on' ? await disablePush(api) : await enablePush(api)); } catch (e) { setError(errorText(e)); }
  };

  return (
    <div className="page page-settings">
      {error && <div className="pane-banner tone-danger" role="alert">{error}</div>}
      <SideView id="settings-defaults" title="Defaults"><DefaultsSection settings={settings} save={save} /></SideView>
      <SideView id="settings-threads" title="Threads"><ThreadsSection settings={settings} save={save} /></SideView>
      <SideView id="settings-appearance" title="Appearance"><AppearanceSection /></SideView>
      <SideView id="settings-statusbar" title="Status bar" closedByDefault><StatusBarSection /></SideView>
      <SideView id="settings-notifications" title="Notifications">
        <div className="page-section-body">
          <SetRow label="Notifications on this device" note={pushNote(push)}>
            {(push === 'on' || push === 'off') && (
              <button type="button" className="btn btn-sm" onClick={() => void togglePush()}>{push === 'on' ? 'Turn off' : 'Turn on'}</button>
            )}
          </SetRow>
          <SetRow label="Usage alerts" note="Warn at 80% and 95% of a usage limit.">
            <Switch label="Usage alerts" on={settings?.usageAlerts ?? false} disabled={!settings} onChange={v => void save({ usageAlerts: v })} />
          </SetRow>
          <SetRow label="Turn finished" note="Tell me when a task finishes a turn.">
            <Switch label="Turn finished" on={settings?.notifyTurnDone ?? false} disabled={!settings} onChange={v => void save({ notifyTurnDone: v })} />
          </SetRow>
          <SetRow label="Only notify me when I'm not using Switchboard" note="No notifications while Switchboard is open on my phone or tablet, or was used on a computer in the last 2 minutes.">
            <Switch label="Only notify me when I'm not using Switchboard" on={settings?.quietWhileOnDesktop ?? false} disabled={!settings} onChange={v => void save({ quietWhileOnDesktop: v })} />
          </SetRow>
        </div>
      </SideView>
      <SideView id="settings-updates" title="Updates"><UpdatesSection settings={settings} save={save} /></SideView>
      <SideView id="settings-accounts" title="Claude accounts"><AccountsSection /></SideView>
      <SideView id={MACHINES_VIEW} title="Machines"><Machines /></SideView>
      <SideView id="settings-data" title="Data" closedByDefault><DataSection /></SideView>
      <SideView id="settings-keys" title="Keyboard shortcuts" closedByDefault><ShortcutsSection /></SideView>
      <SideView id="settings-about" title="About" closedByDefault><AboutSection /></SideView>
      <SideView id="settings-install" title="Install" closedByDefault>
        <div className="page-section-body install">
          <p>On iPhone or iPad: open this page in Safari, tap Share, then <span className="strong">Add to Home Screen</span>. Open Switchboard from there to get notifications.</p>
          <p className="muted">On a desktop: use the install button in the address bar of Edge or Chrome.</p>
        </div>
      </SideView>
    </div>
  );
}

/**
 * The update notice's switch and status (turning it off stops the coordinator asking GitHub at all), then what changed
 * lately in the running build (RecentChanges: it comes with the build, so the switch does not affect it).
 */
function UpdatesSection({ settings, save }: { settings: Settings | null; save: (patch: Partial<Settings>) => Promise<void> }) {
  const info = useUpdateInfo();
  const now = useNow();
  useMarkUpdateSeen(info);
  return (
    <div className="page-section-body">
      <UpdateNoticeView info={info} />
      <SetRow label="Check for updates" note={<>
        {updateStatusText(info, now)} The hub asks GitHub for the latest release about once a day, sending nothing about you
        or your machines. Nothing is ever installed for you.
      </>}>
        <Switch label="Check for updates" on={settings?.updateCheck ?? false} disabled={!settings} onChange={v => void save({ updateCheck: v })} />
      </SetRow>
      <RecentChanges />
    </div>
  );
}

function pushNote(push: PushState | null): string {
  switch (push) {
    case 'on': return 'On. Approvals and questions reach this device.';
    case 'off': return 'Off on this device.';
    case 'blocked': return 'Blocked in the browser settings.';
    case 'not-set-up': return 'Push is not set up on the coordinator.';
    case 'unsupported': return 'Add Switchboard to the Home Screen first.';
    default: return 'Checking…';
  }
}

function Machines() {
  const machines = useApp(s => s.machines);
  const conn = useApp(s => s.conn);
  const closed = usePref(machineClosed);
  const now = useNow();
  const { seq, machine: target } = useSyncExternalStore(subscribeReveal, () => reveal);
  const list = useRef<HTMLDivElement>(null);

  // Opened from the status bar: show the section (SettingsPage opens it) and the machine, then scroll to it.
  useEffect(() => {
    if (seq === revealed) return;
    revealed = seq;
    if (target) machineClosed.set(c => withEntry(c, target, undefined));
    requestAnimationFrame(() => {
      const el = target ? list.current?.querySelector<HTMLElement>(`[data-machine-row="${CSS.escape(target)}"]`) : null;
      const head = el ?? document.querySelector<HTMLElement>(`[data-view="${MACHINES_VIEW}"] .sideview-head`);
      head?.scrollIntoView({ block: 'start' });
      head?.focus({ preventScroll: true });
    });
  }, [seq, target]);

  if (machines.length === 0) return <p className="page-section-body muted">No machines yet.</p>;
  const online = conn === 'online';
  return (
    <div ref={list} className="machines">
      {machines.map(m => (
        <MachineRow key={m.name} m={m} online={online} open={!closed[m.name]} now={now}
          onToggle={() => machineClosed.set(c => withEntry(c, m.name, closed[m.name] ? undefined : true))} />
      ))}
    </div>
  );
}

function MachineRow({ m, online, open, now, onToggle }: { m: MachineStatus; online: boolean; open: boolean; now: number; onToggle: () => void }) {
  const [showProjects, setShowProjects] = useState(false);
  const id = `machine-${m.name}`;
  const listId = `${id}-projects`;
  const state = online ? machineStateLabel(m.state) : `${machineStateLabel(m.state)} (last known)`;
  const projects = machineProjects(m);
  const roots = rootCounts({ projectDetails: projects });
  return (
    <div className="machine" data-machine={m.name}>
      <button type="button" className="machine-head" aria-expanded={open} aria-controls={id} data-machine-row={m.name} onClick={onToggle}>
        <Icon name={open ? 'chevronDown' : 'chevron'} size={14} />
        <MachineGlyph state={m.state} online={online} />
        <span className="machine-name mono">{m.name}</span>
        <span className="machine-state">{state}</span>
      </button>
      {open && (
        <div className="machine-body" id={id}>
          {needsHelp(m, online) ? <MachineHelpView m={m} now={now} online={online} /> : m.detail && <p className="machine-detail">{m.detail}</p>}
          {m.stats && (
            <div className="machine-stats" role="group" aria-label={`${m.name} load`}>
              <span>Tasks <span className="mono">{m.stats.busy}/{m.stats.slots}</span></span>
              <span>CPU <span className="mono">{m.stats.cpu === null ? '—' : `${Math.round(m.stats.cpu)}%`}</span></span>
              <span>Memory <span className="mono">{memoryText(m.stats.memUsed, m.stats.memTotal)}</span></span>
              <span>Up <span className="mono">{uptimeText(m.stats.uptime)}</span></span>
            </div>
          )}
          <dl className="machine-facts">
            <dt>Hostname</dt><dd className="mono">{m.hostname ?? '—'}</dd>
            <dt>OS</dt><dd className="mono">{m.os ?? '—'}</dd>
            <dt>Claude</dt><dd className="mono">{m.claudeVersion ?? '—'}</dd>
            <dt>Runner</dt><dd className="mono">{m.runnerVersion ?? '—'}</dd>
            {m.state !== 'online' && m.lastSeen && <><dt>Last seen</dt><dd>{timeAgo(m.lastSeen, now) === 'now' ? 'just now' : `${timeAgo(m.lastSeen, now)} ago`}</dd></>}
            <dt>Roots</dt>
            <dd className="machine-projects">
              {roots.length ? roots.map(r => (
                <span key={r.root ?? '-'} className="chip-mono" data-root={r.root ?? ''}>{r.root ?? 'listed'} · {r.count}</span>
              )) : <span className="muted">None</span>}
            </dd>
            <dt>Projects</dt>
            <dd>
              <button type="button" className="link-btn" aria-expanded={showProjects} aria-controls={listId} disabled={projects.length === 0}
                onClick={() => setShowProjects(v => !v)}>
                {projects.length === 0 ? 'None' : `${projects.length} project${projects.length === 1 ? '' : 's'}${showProjects ? ', hide' : ', show'}`}
              </button>
            </dd>
          </dl>
          {showProjects && (
            <ul className="project-list" id={listId} aria-label={`Projects on the ${m.name}`}>
              {projects.map(p => (
                <li key={p.name} data-project={p.name}>
                  <span className="pl-name">{p.name}</span>
                  <span className="pl-path" title={p.path}><bdi>{p.path || '—'}</bdi></span>
                  {p.root && <span className="pl-root pp-root mono">{p.root}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
