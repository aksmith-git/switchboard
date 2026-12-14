import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AutoArchiveDays, Effort, Settings } from '@switchboard/protocol';
import { useApp, useServices } from '../../app.ts';
import { errorText } from '../../api.ts';
import { DENSITIES, TEXT_SIZES } from '../../appearance.ts';
import { exportThread } from '../../download.ts';
import { EFFORTS, modelChoices } from '../../modelEffort.ts';
import { placementNote } from '../../routerMachine.ts';
import { GROUPINGS, SORTS } from '../../threadOrder.ts';
import { DATA_CACHE, keysToClear, shortcuts, STATUS_ITEMS, statusItemOn, swVersion, uptimeText, withStatusItem } from '../../settingsData.ts';
import { safeStorage, setThemeChoice, subscribeTheme, themeChoiceNow, type ThemeChoice } from '../../theme.ts';
import {
  densityPref, safariLinks, showArchived, statusItems, textSizePref, threadGroupBy, threadSort, usePref,
} from '../../ui.ts';
import { CAT_TEST_PATH } from '../../companion/catTest.ts';
import { HAS_CAT_MODEL } from '../../companion/model.ts';
import { Confirm } from '../Confirm.tsx';
import { Segmented, Select, SetRow, Switch } from './SettingsControls.tsx';
import { MachineDefaultRows } from './MachineDefaults.tsx';

// The plan 7 Settings sections (P9): Defaults, Threads, Appearance, Status bar, Data, Keyboard shortcuts and About.
// Settings.tsx lays them out with Notifications, Machines and Install.

type SaveSettings = (patch: Partial<Settings>) => Promise<void>;

const NONE = '';

const modelOptions = (current: string | null): [string, string][] =>
  modelChoices(current).map(c => [c.id ?? NONE, c.id === null ? "Default (Claude's)" : c.label]);
const effortOptions: [string, string][] = [[NONE, "Default (Claude's)"], ...EFFORTS.map(e => [e, e] as [string, string])];
const orNull = <T extends string>(v: string): T | null => (v === NONE ? null : v as T);

export function DefaultsSection({ settings, save }: { settings: Settings | null; save: SaveSettings }) {
  const off = !settings;
  const machines = useApp(s => s.machines);
  const usage = useApp(s => s.usage);
  const preferred = settings?.routerMachine ?? null;
  const hosts = machines.filter(m => m.routerCapable || m.name === preferred).map(m => [m.name, m.name] as [string, string]);
  return (
    <div className="page-section-body">
      <div className="set-subhead">New tasks</div>
      <SetRow label="Model" note="When neither the task nor its thread sets one.">
        <Select label="Default task model" value={settings?.taskModel ?? NONE} options={modelOptions(settings?.taskModel ?? null)} disabled={off}
          onChange={v => void save({ taskModel: orNull(v) })} />
      </SetRow>
      <SetRow label="Effort" note="When neither the task nor its thread sets one.">
        <Select label="Default task effort" value={settings?.taskEffort ?? NONE} options={effortOptions} disabled={off}
          onChange={v => void save({ taskEffort: orNull<Effort>(v) })} />
      </SetRow>
      <div className="set-subhead">New tasks, per machine</div>
      <div className="set-note">A task's own choice wins, then its thread's, then these, then the all-machines default above. Only tasks started afterwards use a change. A model the machine's account cannot use fails the task with Claude's error.</div>
      {machines.map(m => <MachineDefaultRows key={m.name} machine={m} settings={settings} save={save} />)}
      <div className="set-subhead">The router</div>
      <SetRow label="Default machine" note={placementNote(machines, usage, preferred)}>
        <Select label="Default router machine" value={preferred ?? NONE} options={[[NONE, 'Automatic'], ...hosts]} disabled={off}
          onChange={v => void save({ routerMachine: v === NONE ? null : v })} />
      </SetRow>
      <SetRow label="Model" note="One setting for the router wherever it runs, from each router's next start.">
        <Select label="Router model" value={settings?.routerModel ?? NONE} options={modelOptions(settings?.routerModel ?? null)} disabled={off}
          onChange={v => void save({ routerModel: orNull(v) })} />
      </SetRow>
      <SetRow label="Effort" note="From each router's next start.">
        <Select label="Router effort" value={settings?.routerEffort ?? NONE} options={effortOptions} disabled={off}
          onChange={v => void save({ routerEffort: orNull<Effort>(v) })} />
      </SetRow>
    </div>
  );
}

const ARCHIVE_DAYS: readonly (readonly [AutoArchiveDays, string, string?])[] = [[0, 'Off', 'Off'], [7, '7 d', '7 days'], [14, '14 d', '14 days'], [30, '30 d', '30 days']];

export function ThreadsSection({ settings, save }: { settings: Settings | null; save: SaveSettings }) {
  const sort = usePref(threadSort);
  const group = usePref(threadGroupBy);
  const archived = usePref(showArchived);
  return (
    <div className="page-section-body">
      <SetRow label="Sort" note="Pinned threads always come first.">
        <Select label="Sort threads" value={sort} options={SORTS} onChange={v => threadSort.set(() => v)} />
      </SetRow>
      <SetRow label="Group by">
        <Select label="Group threads by" value={group} options={GROUPINGS} onChange={v => threadGroupBy.set(() => v)} />
      </SetRow>
      <SetRow label="Auto-archive" note="Archive threads idle this long with nothing running.">
        <Segmented label="Auto-archive" value={settings?.autoArchiveDays ?? 0} options={ARCHIVE_DAYS} disabled={!settings}
          onChange={v => void save({ autoArchiveDays: v })} />
      </SetRow>
      <SetRow label="Show archived" note='The tree&apos;s "Archived" section.'>
        <Switch label="Show archived" on={archived} onChange={v => showArchived.set(() => v)} />
      </SetRow>
    </div>
  );
}

const THEMES: readonly (readonly [ThemeChoice, string])[] = [['system', 'Device'], ['light', 'Light'], ['dark', 'Dark']];
const SIZE_NAMES: Record<string, string> = { s: 'Small', m: 'Medium', l: 'Large' };

export function AppearanceSection() {
  const theme = useSyncExternalStore(subscribeTheme, themeChoiceNow);
  const density = usePref(densityPref);
  const text = usePref(textSizePref);
  const safari = usePref(safariLinks);
  return (
    <div className="page-section-body">
      <SetRow label="Theme" note="Device follows the light or dark setting of this device.">
        <Segmented label="Theme" value={theme} options={THEMES} onChange={setThemeChoice} />
      </SetRow>
      <SetRow label="Density" note="Row heights. On touch, rows stay at least 44 px.">
        <Segmented label="Density" value={density} options={DENSITIES} onChange={v => densityPref.set(() => v)} />
      </SetRow>
      <SetRow label="Text size">
        <Segmented label="Text size" value={text} options={TEXT_SIZES.map(([v, t]) => [v, t, SIZE_NAMES[v]] as const)} onChange={v => textSizePref.set(() => v)} />
      </SetRow>
      <SetRow label="Open links in Safari" note="iPhone and iPad home-screen app, iOS 17 or later. Off: links open in a browser sheet over the app.">
        <Switch label="Open links in Safari" on={safari} onChange={v => safariLinks.set(() => v)} />
      </SetRow>
      {HAS_CAT_MODEL && (
        <SetRow label="Companion cat" note="Play each of the cat's animations and poses, and note what you think.">
          {/* A full page load: /cat-test is its own page (main.tsx), outside the app's router. */}
          <a className="btn btn-sm" href={CAT_TEST_PATH} data-settings="cat-test">Cat test</a>
        </SetRow>
      )}
    </div>
  );
}

export function StatusBarSection() {
  const items = usePref(statusItems);
  return (
    <div className="page-section-body">
      {STATUS_ITEMS.map(item => (
        <SetRow key={item.id} label={item.label}>
          <Switch label={`Status bar: ${item.label}`} on={statusItemOn(items, item.id)} onChange={v => statusItems.set(s => withStatusItem(s, item.id, v))} />
        </SetRow>
      ))}
    </div>
  );
}

/** Clear the offline cache: the service worker's saved API answers and this app's preferences, but the theme. */
export async function clearOfflineCache(): Promise<void> {
  if (typeof caches !== 'undefined') await caches.delete(DATA_CACHE);
  const storage = safeStorage();
  if (!storage) return;
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((k): k is string => k !== null);
  for (const k of keysToClear(keys)) storage.removeItem(k);
}

export function DataSection() {
  const { api } = useServices();
  const threads = useApp(s => s.threads);
  const [pick, setPick] = useState<string>('');
  const [confirming, setConfirming] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = threads.find(t => t.id === pick) ?? threads[0];

  const doExport = async () => {
    if (!chosen) return;
    setBusy(true);
    setStatus(null);
    try { setStatus(`Saved ${await exportThread(api, chosen.id)}`); } catch (e) { setStatus(errorText(e)); } finally { setBusy(false); }
  };
  const doClear = async () => {
    setConfirming(false);
    await clearOfflineCache();
    location.reload();
  };

  return (
    <div className="page-section-body">
      <SetRow label="Export a thread" note="The Router and every task's transcript, as one markdown file.">
        <div className="set-actions">
          <Select label="Thread to export" value={chosen?.id ?? ''} disabled={!threads.length}
            options={threads.length ? threads.map(t => [t.id, t.title] as const) : [['', 'No threads'] as const]} onChange={setPick} />
          <button type="button" className="btn btn-sm" disabled={!chosen || busy} onClick={() => void doExport()}>{busy ? 'Exporting…' : 'Export'}</button>
        </div>
      </SetRow>
      {status && <p className="set-status" role="status">{status}</p>}
      <SetRow label="Clear the offline cache" note="The saved threads and tasks for offline use, and this device's preferences but the theme. The app reloads.">
        <button type="button" className="btn btn-sm btn-danger-outline" onClick={() => setConfirming(true)}>Clear…</button>
      </SetRow>
      {confirming && (
        <Confirm title="Clear the offline cache?" danger confirmLabel="Clear and reload"
          body="This device forgets the saved threads and tasks and its preferences (open sections, tabs, sort, density, text size and status bar items). The theme, drafts and decisions waiting to send stay. Nothing on the coordinator changes."
          onConfirm={() => void doClear()} onCancel={() => setConfirming(false)} />
      )}
    </div>
  );
}

export function ShortcutsSection() {
  const machines = useApp(s => s.machines);
  return (
    <div className="page-section-body">
      <dl className="kv-list">
        {shortcuts(machines.map(m => m.name)).map(s => (
          <div key={s.keys} style={{ display: 'contents' }}>
            <dt><kbd>{s.keys}</kbd></dt>
            <dd>{s.does}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

declare const __SB_BUILD_TIME__: string | undefined;
const BUILD_TIME = typeof __SB_BUILD_TIME__ === 'string' ? __SB_BUILD_TIME__ : null;

export function AboutSection() {
  const { api } = useServices();
  const machines = useApp(s => s.machines);
  const [build, setBuild] = useState<string | null>(null);
  const [server, setServer] = useState<{ time: string; ms: number } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    fetch('/sw.js', { cache: 'no-store' }).then(r => r.text()).then(t => { if (live) setBuild(swVersion(t)); }).catch(() => {});
    const started = performance.now();
    api.ping().then(p => { if (live) setServer({ time: p.serverTime, ms: Math.round(performance.now() - started) }); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [api]);

  return (
    <div className="page-section-body">
      <dl className="kv-list">
        <dt>App build</dt>
        <dd className="mono" data-about="build">{build ?? '—'}{BUILD_TIME ? ` · built ${BUILD_TIME.replace('T', ' ').slice(0, 16)} UTC` : ''}</dd>
        <dt>Coordinator</dt>
        <dd className="mono" data-about="server">
          {server ? `server time ${new Date(server.time).toLocaleString()} · ${server.ms} ms round trip` : failed ? 'Not reachable' : 'Checking…'}
        </dd>
        {machines.map(m => (
          <div key={m.name} style={{ display: 'contents' }}>
            <dt className="mono">{m.name}</dt>
            <dd className="mono" data-about={`machine-${m.name}`}>
              runner {m.runnerVersion ?? '—'} · Claude {m.claudeVersion ?? '—'}{m.stats ? ` · up ${uptimeText(m.stats.uptime)}` : ''}
            </dd>
          </div>
        ))}
      </dl>
      <p className="set-note" style={{ marginTop: 8 }}>The coordinator does not report its uptime; its clock above shows it answering.</p>
    </div>
  );
}
