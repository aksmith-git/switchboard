import type { ClientPresence, DeviceKind } from '@switchboard/protocol';

// This client's presence for the coordinator (no pushes go out while any client is in use: coordinator
// src/presence.ts). Sent on /ws on every (re)connect, when the push subscription changes, and while the user uses the app
// at most every REPORT_EVERY_MS. "Used" means a touch, click, mouse move, key or wheel, or bringing the app to the
// front. A phone or tablet with the app in front counts as used the whole time (inFront): the user may be reading it
// without touching it. A desktop tab merely left open (the computer asleep, or the user away from it) stops counting once the
// coordinator's window passes. A phone or tablet whose app goes to the background says so at once ("away"), so pushes
// resume without waiting for that window (iOS suspends a backgrounded home-screen app without closing its socket). A
// desktop does not: its tab can be hidden behind the editor the user is working in.

/** The most often an "in use" report goes out while the user keeps using the app. */
export const REPORT_EVERY_MS = 30_000;

/** How often main.tsx calls inFront while the page is visible (often enough that reports keep to REPORT_EVERY_MS). */
export const IN_FRONT_EVERY_MS = 10_000;

/** A touch-only screen whose short side is at least this many CSS px is a tablet (iPad mini: 744; phones: under 450). */
export const TABLET_MIN_SIDE = 600;

/**
 * A touch-only screen is a phone, or a tablet when it is big (an iPad without a trackpad); anything with a hovering
 * pointer is a desktop (an iPad with a trackpad too).
 */
export const deviceKind = (touchOnly: boolean, shortSide: number): DeviceKind =>
  !touchOnly ? 'desktop' : shortSide >= TABLET_MIN_SIDE ? 'tablet' : 'phone';

export const TOUCH_ONLY_QUERY = '(hover: none) and (pointer: coarse)';

export interface PresenceOptions {
  device: DeviceKind;
  /** Sends on the live socket; false when it is not open (the report is then tried again later). */
  send: (p: ClientPresence) => boolean;
  now?: () => number;
}

export class PresenceReporter {
  readonly #o: Required<PresenceOptions>;
  #endpoint: string | null = null;
  /** When the user last used the app, and when an "in use" report last went out (-Infinity: never). */
  #usedAt = -Infinity;
  #sentAt = -Infinity;

  constructor(o: PresenceOptions) {
    this.#o = { now: Date.now, ...o };
  }

  /** The socket (re)connected: say who this is, and whether the user was using it just now. */
  connected(): void {
    const now = this.#o.now();
    this.#report(now - this.#usedAt < REPORT_EVERY_MS);
  }

  /** The user used the app: report it unless a report went out in the last REPORT_EVERY_MS. */
  used(): void {
    const now = this.#o.now();
    this.#usedAt = now;
    if (now - this.#sentAt >= REPORT_EVERY_MS) this.#report(true);
  }

  /**
   * Called every IN_FRONT_EVERY_MS while the page is visible. A phone or tablet with the app in front counts as in use
   * (reported at most every REPORT_EVERY_MS); iOS stops the timer once the app goes to the background. A desktop tab
   * merely open does not count.
   */
  inFront(): void {
    if (this.#o.device !== 'desktop') this.used();
  }

  /**
   * The app went to the background (page hidden). A phone or tablet tells the coordinator it is not in use any more, and
   * the next use reports at once. A desktop changes nothing.
   */
  hidden(): void {
    if (this.#o.device === 'desktop') return;
    this.#usedAt = -Infinity;
    this.#sentAt = -Infinity;
    this.#o.send({ kind: 'presence', device: this.#o.device, endpoint: this.#endpoint, active: false, away: true });
  }

  /** This browser's push subscription changed (turned on or off in Settings). */
  setEndpoint(endpoint: string | null): void {
    if (endpoint === this.#endpoint) return;
    this.#endpoint = endpoint;
    this.#report(false);
  }

  #report(active: boolean): void {
    const sent = this.#o.send({ kind: 'presence', device: this.#o.device, endpoint: this.#endpoint, active });
    if (sent && active) this.#sentAt = this.#o.now();
  }
}
