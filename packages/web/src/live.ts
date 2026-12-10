import type { ClientPresence, LiveMessage } from '@switchboard/protocol';

// The live connection to /ws: a plain WebSocket that reconnects with backoff. It reports "online" on the server's
// hello (the caller then catches up through REST) and "reconnecting" when the socket closes. Tested with a fake socket
// and fake timers (live.test.ts).

export interface SocketLike {
  readonly readyState: number;
  onopen: (() => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}

export interface LiveOptions {
  url: string;
  onMessage: (m: LiveMessage) => void;
  onStatus: (s: 'online' | 'reconnecting') => void;
  open?: (url: string) => SocketLike;
  /** Waits before each reconnect attempt; the last one repeats. */
  delays?: readonly number[];
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

const OPEN = 1;

export class LiveConnection {
  readonly #o: Required<LiveOptions>;
  #socket: SocketLike | null = null;
  #timer: unknown = null;
  #attempt = 0;
  #stopped = true;

  constructor(o: LiveOptions) {
    this.#o = {
      open: url => new WebSocket(url) as unknown as SocketLike,
      delays: [500, 1000, 2000, 5000, 10_000],
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: t => clearTimeout(t as ReturnType<typeof setTimeout>),
      ...o,
    };
  }

  start(): void {
    this.#stopped = false;
    this.#connect();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer !== null) this.#o.clearTimer(this.#timer);
    this.#timer = null;
    const s = this.#socket;
    this.#socket = null;
    s?.close();
  }

  /** The page came back (visible again, or the network returned): reconnect at once if the socket is not open. */
  wake(): void {
    if (this.#stopped || this.#socket?.readyState === OPEN) return;
    if (this.#timer !== null) this.#o.clearTimer(this.#timer);
    this.#timer = null;
    this.#attempt = 0;
    this.#connect();
  }

  /** Sends to the coordinator if the socket is open; false when it is not. */
  send(m: ClientPresence): boolean {
    const s = this.#socket;
    if (!s || s.readyState !== OPEN) return false;
    try { s.send(JSON.stringify(m)); return true; } catch { return false; }
  }

  #connect(): void {
    const old = this.#socket;
    if (old) { old.onclose = null; old.close(); }
    const s = this.#o.open(this.#o.url);
    this.#socket = s;
    s.onmessage = e => {
      let m: LiveMessage;
      try { m = JSON.parse(String(e.data)) as LiveMessage; } catch { return; }
      if (m.kind === 'hello') { this.#attempt = 0; this.#o.onStatus('online'); }
      this.#o.onMessage(m);
    };
    s.onclose = () => {
      if (this.#socket !== s || this.#stopped) return;
      this.#socket = null;
      this.#o.onStatus('reconnecting');
      const delays = this.#o.delays;
      const wait = delays[Math.min(this.#attempt, delays.length - 1)];
      this.#attempt++;
      this.#timer = this.#o.setTimer(() => { this.#timer = null; this.#connect(); }, wait);
    };
    s.onerror = () => { s.close(); };
  }
}

/** ws:// or wss:// for /ws on this page's host. */
export const liveUrl = (loc: { protocol: string; host: string }): string => `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/ws`;
