import { describe, expect, it } from 'vitest';
import { ACTIVE_MS, Presence } from '../src/presence.ts';
import { Notifier, readSettings, writeSettings, type Notification, type PushSender } from '../src/push.ts';
import { openDb } from '../src/store/db.ts';
import { Store } from '../src/store/store.ts';

const note: Notification = { kind: 'approval', title: 'PC · Fix it', body: 'Claude wants to run Bash: ls', url: '/tasks/1', tag: 'approval-1' };

function setup(send: PushSender['send'] | null) {
  const store = new Store(openDb(':memory:'));
  store.savePushSubscription('https://push.example/a', { p256dh: 'pa', auth: 'aa' });
  store.savePushSubscription('https://push.example/b', { p256dh: 'pb', auth: 'ab' });
  const logs: string[] = [];
  const notifier = new Notifier({ store, sender: send ? { send } : null, log: m => logs.push(m) });
  return { store, logs, notifier };
}

describe('Notifier', () => {
  it('sends the notification to every subscription', async () => {
    const sent: Array<[string, unknown]> = [];
    const { notifier } = setup(async (t, payload) => { sent.push([t.endpoint, JSON.parse(payload)]); return 'ok'; });
    await notifier.notify(note);
    expect(sent.map(([e]) => e)).toEqual(['https://push.example/a', 'https://push.example/b']);
    expect(sent[0][1]).toEqual({ title: 'PC · Fix it', body: 'Claude wants to run Bash: ls', url: '/tasks/1', tag: 'approval-1', kind: 'approval' });
  });

  it('drops subscriptions the push service says are gone', async () => {
    const { notifier, store } = setup(async t => (t.endpoint.endsWith('/a') ? 'gone' : 'ok'));
    await notifier.notify(note);
    expect(store.listPushSubscriptions().map(s => s.endpoint)).toEqual(['https://push.example/b']);
  });

  it('keeps going when one device fails, logging only the push host', async () => {
    const sent: string[] = [];
    const { notifier, logs } = setup(async t => { if (t.endpoint.endsWith('/a')) throw new Error('boom'); sent.push(t.endpoint); return 'ok'; });
    await notifier.notify(note);
    expect(sent).toEqual(['https://push.example/b']);
    expect(logs).toEqual(['push to push.example failed: boom']);
  });

  it('skips turn-done pushes when they are switched off', async () => {
    const sent: string[] = [];
    const { notifier, store } = setup(async t => { sent.push(t.endpoint); return 'ok'; });
    writeSettings(store, { notifyTurnDone: false });
    await notifier.notify({ ...note, kind: 'turn_done' });
    expect(sent).toEqual([]);
    await notifier.notify(note);
    expect(sent).toHaveLength(2);
  });

  it('while any client is in use, pushes to nobody (quietWhileOnDesktop, on by default)', async () => {
    const sent: string[] = [];
    let now = 1_000_000;
    const presence = new Presence(() => now);
    const store = new Store(openDb(':memory:'));
    store.savePushSubscription('https://push.example/phone', { p256dh: 'pa', auth: 'aa' });
    store.savePushSubscription('https://push.example/pc', { p256dh: 'pb', auth: 'ab' });
    const logs: string[] = [];
    const notifier = new Notifier({ store, sender: { send: async t => { sent.push(t.endpoint); return 'ok'; } }, presence, log: m => logs.push(m) });
    const phone = presence.connect();
    presence.report(phone, { kind: 'presence', device: 'phone', endpoint: 'https://push.example/phone', active: true });
    // Approvals and failures follow the same rule as finished turns.
    for (const kind of ['turn_done', 'approval', 'failed'] as const) await notifier.notify({ ...note, kind });
    expect(sent).toEqual([]);
    expect(logs[0]).toBe('push turn_done: 2 of 2 devices skipped, Switchboard is in use');
    sent.length = 0;
    writeSettings(store, { quietWhileOnDesktop: false });
    await notifier.notify(note);
    expect(sent).toHaveLength(2);
    writeSettings(store, { quietWhileOnDesktop: true });
    sent.length = 0;
    now += ACTIVE_MS;
    await notifier.notify(note);
    expect(sent).toHaveLength(2);
  });

  it('does nothing without a sender, and never throws', async () => {
    const { notifier, store } = setup(null);
    await notifier.notify(note);
    store.db.close();
    await expect(new Notifier({ store, sender: { send: async () => 'ok' } }).notify(note)).resolves.toBeUndefined();
  });
});

describe('settings', () => {
  it('has defaults and merges changes', () => {
    const store = new Store(openDb(':memory:'));
    const defaults = { taskModel: null, taskEffort: null, routerModel: null, routerEffort: null, machineDefaults: {}, routerMachine: null, autoArchiveDays: 0, quietWhileOnDesktop: true, updateCheck: true };
    expect(readSettings(store)).toEqual({ usageAlerts: false, notifyTurnDone: true, ...defaults });
    expect(writeSettings(store, { usageAlerts: true })).toEqual({ usageAlerts: true, notifyTurnDone: true, ...defaults });
    expect(readSettings(store).usageAlerts).toBe(true);
    // Settings saved before plan 7 lack the new fields: they read as their defaults.
    store.setKv('settings', { usageAlerts: true, notifyTurnDone: false });
    expect(readSettings(store)).toEqual({ usageAlerts: true, notifyTurnDone: false, ...defaults });
    expect(writeSettings(store, { taskModel: 'haiku', autoArchiveDays: 7 })).toMatchObject({ notifyTurnDone: false, taskModel: 'haiku', autoArchiveDays: 7 });
  });
});
