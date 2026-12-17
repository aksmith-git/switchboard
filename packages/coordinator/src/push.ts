import { sendNotification } from 'web-push';
import type { Settings } from '@switchboard/protocol';
import type { Presence } from './presence.ts';
import type { Store } from './store/store.ts';

export interface PushTarget { endpoint: string; keys: { p256dh: string; auth: string } }

/** Delivers one encrypted push message; 'gone' means the subscription no longer exists. */
export interface PushSender { send(target: PushTarget, payload: string): Promise<'ok' | 'gone'> }

export type NotificationKind =
  | 'approval' | 'reminder' | 'turn_done' | 'failed' | 'interrupted' | 'needs_login' | 'paused' | 'usage' | 'expired';

export interface Notification { kind: NotificationKind; title: string; body: string; url: string; tag: string }

export function webPushSender(vapid: { publicKey: string; privateKey: string; subject: string }): PushSender {
  return {
    async send(target, payload) {
      try {
        await sendNotification(target, payload, { vapidDetails: vapid, TTL: 24 * 3600, urgency: 'high' });
        return 'ok';
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) return 'gone';
        throw e;
      }
    },
  };
}

export const DEFAULT_SETTINGS: Settings = {
  usageAlerts: false, notifyTurnDone: true, taskModel: null, taskEffort: null, routerModel: null, routerEffort: null, machineDefaults: {}, routerMachine: null, autoArchiveDays: 0,
  quietWhileOnDesktop: true, updateCheck: true,
};

export function readSettings(store: Store): Settings {
  return { ...DEFAULT_SETTINGS, ...store.getKv<Partial<Settings>>('settings') };
}

export function writeSettings(store: Store, patch: Partial<Settings>): Settings {
  const settings = { ...readSettings(store), ...patch };
  store.setKv('settings', settings);
  return settings;
}

/**
 * Sends a notification to every registered device, or with quietWhileOnDesktop to none while Switchboard is in use on
 * any device (presence.ts). Never throws: push is best effort.
 */
export class Notifier {
  readonly #store: Store;
  readonly #sender: PushSender | null;
  readonly #presence: Presence | null;
  readonly #log: (message: string) => void;

  constructor(opts: { store: Store; sender: PushSender | null; presence?: Presence; log?: (message: string) => void }) {
    this.#store = opts.store;
    this.#sender = opts.sender;
    this.#presence = opts.presence ?? null;
    this.#log = opts.log ?? (() => {});
  }

  async notify(n: Notification): Promise<void> {
    const sender = this.#sender;
    if (!sender) return;
    try {
      const settings = readSettings(this.#store);
      if (n.kind === 'turn_done' && !settings.notifyTurnDone) return;
      const payload = JSON.stringify({ title: n.title, body: n.body, url: n.url, tag: n.tag, kind: n.kind });
      const all = this.#store.listPushSubscriptions();
      const subs = settings.quietWhileOnDesktop && this.#presence ? this.#presence.recipients(all) : all;
      if (subs.length < all.length) this.#log(`push ${n.kind}: ${all.length - subs.length} of ${all.length} devices skipped, Switchboard is in use`);
      await Promise.all(subs.map(async sub => {
        try {
          if ((await sender.send(sub, payload)) === 'gone') this.#store.deletePushSubscription(sub.endpoint);
        } catch (e) {
          this.#log(`push to ${new URL(sub.endpoint).host} failed: ${(e as Error).message}`);
        }
      }));
    } catch (e) {
      this.#log(`push skipped: ${(e as Error).message}`);
    }
  }
}
