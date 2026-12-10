import type { ClientPresence, DeviceKind } from '@switchboard/protocol';

// Where the user is: each /ws client reports its device kind, its push subscription and when they last used it. The
// Notifier asks it which push subscriptions to send to: none while Switchboard is in use on any device.

/** A client counts as in use for this long after the user last used it (clients report at most every 30 s). */
export const ACTIVE_MS = 120_000;

export interface ClientState {
  device: DeviceKind;
  endpoint: string | null;
  /** When the user last used the client (coordinator time), or null. */
  activeAt: number | null;
}

/**
 * The subscriptions a push goes to: none while Switchboard is in use on any device (the user sees it there), otherwise all
 * of them. Pushes resume as soon as every client is closed, disconnects, goes to the background (a phone or tablet), or
 * goes unused for ACTIVE_MS.
 */
export function pushRecipients<T extends { endpoint: string }>(subs: T[], clients: Iterable<ClientState>, now: number): T[] {
  return [...clients].some(c => c.activeAt !== null && now - c.activeAt < ACTIVE_MS) ? [] : subs;
}

/** The connected clients' presence, in memory (a restart starts empty: everyone gets pushes until clients report). */
export class Presence {
  readonly #clients = new Map<number, ClientState>();
  readonly #now: () => number;
  #next = 1;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** A client connected; it counts once it reports. */
  connect(): number {
    return this.#next++;
  }

  report(id: number, r: ClientPresence): void {
    const was = this.#clients.get(id);
    const activeAt = r.away ? null : r.active ? this.#now() : (was?.activeAt ?? null);
    this.#clients.set(id, { device: r.device, endpoint: r.endpoint, activeAt });
  }

  disconnect(id: number): void {
    this.#clients.delete(id);
  }

  recipients<T extends { endpoint: string }>(subs: T[]): T[] {
    return pushRecipients(subs, this.#clients.values(), this.#now());
  }
}
