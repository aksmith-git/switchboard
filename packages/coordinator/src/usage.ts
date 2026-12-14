import type { UsageInfo, UsageLimit } from '@switchboard/protocol';
import type { Bus } from './bus.ts';
import type { RateLimitInfo } from './claude/lines.ts';
import { readSettings, type Notifier } from './push.ts';
import type { Store } from './store/store.ts';

// seven_day_overage_included is the Fable limit: Claude Code 2.1.337 labels it so in its own limit table.
const LABELS: Record<string, string> = { five_hour: 'Session (5hr)', seven_day: 'Weekly (7 day)', seven_day_overage_included: 'Fable limit' };
const ORDER = ['five_hour', 'seven_day'];
const THRESHOLDS = [95, 80];

const rank = (key: string): number => { const i = ORDER.indexOf(key); return i < 0 ? ORDER.length : i; };
const iso = (unixSeconds: number | null): string | null => (unixSeconds === null ? null : new Date(unixSeconds * 1000).toISOString());

/** five_hour → "Session (5hr)", seven_day_fable → "Fable limit". */
export function labelFor(key: string): string {
  if (LABELS[key]) return LABELS[key];
  const name = key.replace(/^(seven_day|five_hour)_/, '').replace(/_/g, ' ');
  return name.charAt(0).toUpperCase() + name.slice(1) + ' limit';
}

export function usageFrom(info: RateLimitInfo): UsageLimit[] {
  return Object.entries(info.unifiedWindows)
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([limit, w]) => ({ limit, label: labelFor(limit), percent: Math.round(w.utilization * 100), resetsAt: iso(w.resetsAt), status: w.status }));
}

/** When Claude refused a turn because of a usage limit: the time the limit resets (ISO), else null. */
export function limitHit(info: RateLimitInfo): string | null {
  if (info.status !== 'rejected') return null;
  const rejected = Object.values(info.unifiedWindows).find(w => w.status === 'rejected');
  return iso(rejected?.resetsAt ?? info.resetsAt);
}

function formatReset(resetsAt: string): string {
  return new Date(resetsAt).toLocaleString('en-AU', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

type Reading = Omit<UsageInfo, 'machine'>;

/**
 * Plan usage per machine, read from the rate-limit event Claude prints once per turn. Each machine can be signed in
 * to its own Claude account, so a reading belongs to the machine whose turn printed it, and the alerts name that
 * machine. A reading saved before they were kept per machine (the old single `usage` value) is served with machine
 * null until the first per-machine reading arrives, then ignored.
 */
export class UsageMonitor {
  readonly #store: Store;
  readonly #bus: Bus;
  readonly #notifier: Notifier;
  readonly #now: () => number;

  constructor(opts: { store: Store; bus: Bus; notifier: Notifier; now?: () => number }) {
    this.#store = opts.store;
    this.#bus = opts.bus;
    this.#notifier = opts.notifier;
    this.#now = opts.now ?? Date.now;
  }

  #expire(machine: string | null, saved: Reading): UsageInfo {
    const now = this.#now();
    return {
      machine, readAt: saved.readAt,
      limits: saved.limits.map(l => (l.resetsAt !== null && Date.parse(l.resetsAt) <= now ? { ...l, percent: 0, status: 'reset' } : l)),
    };
  }

  /** The latest reading of every machine that has one, by machine name. A window whose reset time has passed shows 0% (status "reset") until the next reading. */
  current(): UsageInfo[] {
    const byMachine = this.#store.getKv<Record<string, Reading>>('usage_by_machine') ?? {};
    const names = Object.keys(byMachine).sort();
    if (names.length > 0) return names.map(m => this.#expire(m, byMachine[m]!));
    const legacy = this.#store.getKv<Reading>('usage');
    return legacy && legacy.limits.length > 0 ? [this.#expire(null, legacy)] : [];
  }

  /** One machine's latest reading, or null. */
  of(machine: string): UsageInfo | null {
    return this.current().find(u => u.machine === machine) ?? null;
  }

  /**
   * When this machine's account is at a general usage limit (the session or the weekly one) now: the time it resets
   * (ISO), or '' when the reading does not say; null when it is not limited. A window whose reset time has passed no
   * longer counts. Model-specific windows (Fable) do not stop a router.
   */
  limited(machine: string): string | null {
    const u = this.of(machine);
    const hit = u?.limits.find(l => (l.limit === 'five_hour' || l.limit === 'seven_day') && l.status === 'rejected');
    return hit ? hit.resetsAt ?? '' : null;
  }

  update(machine: string, info: RateLimitInfo): void {
    const limits = usageFrom(info);
    if (limits.length === 0) return;
    const byMachine = this.#store.getKv<Record<string, Reading>>('usage_by_machine') ?? {};
    byMachine[machine] = { limits, readAt: new Date(this.#now()).toISOString() };
    this.#store.setKv('usage_by_machine', byMachine);
    this.#bus.publish({ kind: 'usage', usage: this.of(machine)! });
    if (readSettings(this.#store).usageAlerts) this.#alert(machine, limits);
  }

  #alert(machine: string, limits: UsageLimit[]): void {
    const sent = new Set(this.#store.getKv<string[]>('usage_alerts') ?? []);
    for (const l of limits) {
      const threshold = THRESHOLDS.find(t => l.percent >= t);
      if (threshold === undefined) continue;
      const key = `${machine}:${l.limit}:${l.resetsAt}:${threshold}`;
      if (sent.has(key)) continue;
      sent.add(key);
      void this.#notifier.notify({
        kind: 'usage', title: `${l.label} at ${l.percent}% on ${machine}`,
        body: l.resetsAt ? `Resets ${formatReset(l.resetsAt)}` : `Claude plan usage on ${machine}`,
        url: '/usage', tag: `usage-${machine}-${l.limit}`,
      });
    }
    this.#store.setKv('usage_alerts', [...sent].slice(-50));
  }
}
