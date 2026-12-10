import { describe, expect, it } from 'vitest';
import type { LiveMessage } from '@switchboard/protocol';
import { Bus } from '../src/bus.ts';
import type { RateLimitInfo } from '../src/claude/lines.ts';
import { Notifier, writeSettings } from '../src/push.ts';
import { openDb } from '../src/store/db.ts';
import { Store } from '../src/store/store.ts';
import { labelFor, limitHit, UsageMonitor, usageFrom } from '../src/usage.ts';

const T0 = Date.parse('2026-12-08T00:00:00Z');
const at = (s: number) => Math.floor(T0 / 1000) + s;

function info(windows: Record<string, [number, number]>, status = 'allowed'): RateLimitInfo {
  return {
    status, resetsAt: null, rateLimitType: 'five_hour',
    unifiedWindows: Object.fromEntries(Object.entries(windows).map(([k, [u, r]]) => [k, { utilization: u, resetsAt: r, status: u >= 1 ? 'rejected' : 'allowed' }])),
  };
}

function setup() {
  let now = T0;
  const store = new Store(openDb(':memory:'), () => now);
  store.savePushSubscription('https://push.example/a', { p256dh: 'p', auth: 'a' });
  const pushes: Array<{ title: string }> = [];
  const notifier = new Notifier({ store, sender: { send: async (_t, p) => { pushes.push(JSON.parse(p) as { title: string }); return 'ok'; } } });
  const bus = new Bus();
  const live: LiveMessage[] = [];
  bus.on('live', m => live.push(m));
  const monitor = new UsageMonitor({ store, bus, notifier, now: () => now });
  return { store, pushes, live, monitor, advance: (ms: number) => { now += ms; } };
}

describe('usage', () => {
  it('labels the windows the way the VS Code panel does', () => {
    expect(labelFor('five_hour')).toBe('Session (5hr)');
    expect(labelFor('seven_day')).toBe('Weekly (7 day)');
    expect(labelFor('seven_day_fable')).toBe('Fable limit');
    expect(labelFor('seven_day_opus')).toBe('Opus limit');
    // Claude Code 2.1.337's own label table calls this window the Fable limit.
    expect(labelFor('seven_day_overage_included')).toBe('Fable limit');
  });

  it('turns unifiedWindows into ordered percentages with reset times', () => {
    expect(usageFrom(info({ seven_day_fable: [0.19, at(100)], seven_day: [0.634, at(200)], five_hour: [0.06, at(300)] }))).toEqual([
      { limit: 'five_hour', label: 'Session (5hr)', percent: 6, resetsAt: new Date(at(300) * 1000).toISOString(), status: 'allowed' },
      { limit: 'seven_day', label: 'Weekly (7 day)', percent: 63, resetsAt: new Date(at(200) * 1000).toISOString(), status: 'allowed' },
      { limit: 'seven_day_fable', label: 'Fable limit', percent: 19, resetsAt: new Date(at(100) * 1000).toISOString(), status: 'allowed' },
    ]);
  });

  it('tells when a usage limit stopped Claude, and until when', () => {
    expect(limitHit(info({ five_hour: [0.5, at(10)] }))).toBeNull();
    expect(limitHit(info({ five_hour: [1, at(3600)], seven_day: [0.7, at(9000)] }, 'rejected'))).toBe(new Date(at(3600) * 1000).toISOString());
  });

  it('keeps the latest reading, publishes it, and shows 0% once a window has reset', () => {
    const { monitor, live, advance } = setup();
    expect(monitor.current()).toEqual({ limits: [], readAt: null });
    monitor.update(info({ five_hour: [0.4, at(60)], seven_day: [0.6, at(86_400)] }));
    expect(monitor.current().limits.map(l => l.percent)).toEqual([40, 60]);
    expect(live.at(-1)).toMatchObject({ kind: 'usage', usage: { readAt: new Date(T0).toISOString() } });
    advance(61_000);
    expect(monitor.current().limits.map(l => [l.percent, l.status])).toEqual([[0, 'reset'], [60, 'allowed']]);
    monitor.update(info({}));
    expect(monitor.current().limits).toHaveLength(2);
  });

  it('pushes an alert at 80% and at 95%, once per window, only when switched on', () => {
    const { monitor, store, pushes } = setup();
    monitor.update(info({ five_hour: [0.85, at(600)] }));
    expect(pushes).toEqual([]);
    writeSettings(store, { usageAlerts: true });
    monitor.update(info({ five_hour: [0.85, at(600)] }));
    monitor.update(info({ five_hour: [0.86, at(600)] }));
    monitor.update(info({ five_hour: [0.96, at(600)] }));
    monitor.update(info({ five_hour: [0.82, at(18_600)] }));
    expect(pushes.map(p => p.title)).toEqual(['Session (5hr) at 85%', 'Session (5hr) at 96%', 'Session (5hr) at 82%']);
  });
});
