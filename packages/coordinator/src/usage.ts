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

/**
 * The account's plan usage, read from the rate-limit event Claude prints once per turn. Usage belongs to the account,
 * so any task or router turn on either machine updates the one reading.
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

  /** The latest reading. A window whose reset time has passed shows 0% (status "reset") until the next reading. */
  current(): UsageInfo {
    const saved = this.#store.getKv<UsageInfo>('usage') ?? { limits: [], readAt: null };
    const now = this.#now();
    return {
      readAt: saved.readAt,
      limits: saved.limits.map(l => (l.resetsAt !== null && Date.parse(l.resetsAt) <= now ? { ...l, percent: 0, status: 'reset' } : l)),
    };
  }

  update(info: RateLimitInfo): void {
    const limits = usageFrom(info);
    if (limits.length === 0) return;
    this.#store.setKv('usage', { limits, readAt: new Date(this.#now()).toISOString() } satisfies UsageInfo);
    this.#bus.publish({ kind: 'usage', usage: this.current() });
    if (readSettings(this.#store).usageAlerts) this.#alert(limits);
  }

  #alert(limits: UsageLimit[]): void {
    const sent = new Set(this.#store.getKv<string[]>('usage_alerts') ?? []);
    for (const l of limits) {
      const threshold = THRESHOLDS.find(t => l.percent >= t);
      if (threshold === undefined) continue;
      const key = `${l.limit}:${l.resetsAt}:${threshold}`;
      if (sent.has(key)) continue;
      sent.add(key);
      void this.#notifier.notify({
        kind: 'usage', title: `${l.label} at ${l.percent}%`, body: l.resetsAt ? `Resets ${formatReset(l.resetsAt)}` : 'Claude plan usage',
        url: '/usage', tag: `usage-${l.limit}`,
      });
    }
    this.#store.setKv('usage_alerts', [...sent].slice(-50));
  }
}
