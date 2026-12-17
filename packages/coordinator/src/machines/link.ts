import { EventEmitter } from 'node:events';
import { Readable, Transform } from 'node:stream';
import WebSocket from 'ws';
import type {
  ErrorCode, ExitEvent, HealthInfo, HelloResult, OutEvent, RunnerMessage, RunnerRequest, SessionEvent, ShareRegistered, UploadWritten,
} from '@switchboard/protocol';
import { LINK_MAX_PAYLOAD } from '@switchboard/protocol';

const UPLOAD_IDLE_MS = 60_000;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A runner request without its id (the link numbers requests itself). */
export type RunnerCall = DistributiveOmit<RunnerRequest, 'id'>;
export type LinkState = 'connecting' | 'online' | 'offline' | 'incompatible' | 'unauthorized';
export type LinkErrorCode = ErrorCode | 'offline' | 'timeout';

export class LinkError extends Error {
  readonly code: LinkErrorCode;

  constructor(code: LinkErrorCode, message: string) {
    super(message);
    this.name = 'LinkError';
    this.code = code;
  }
}

export interface LinkOptions {
  name: string;
  /** ws://host:port of the runner, no path. */
  url: string;
  token: string;
  protocolVersion: number;
  heartbeatMs?: number;
  requestTimeoutMs?: number;
  backoff?: { minMs: number; maxMs: number };
  /** How long to wait before trying again after the runner refused the coordinator (a wrong token or name). */
  refusedRetryMs?: number;
  /**
   * How long to wait before trying an incompatible runner again (a protocol mismatch). Short, because that is the state
   * between deploying the coordinator and restarting a runner that runs from a checkout (the PC).
   */
  incompatibleRetryMs?: number;
}

interface Pending { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
interface Refusal { state: 'incompatible' | 'unauthorized'; detail: string }

/**
 * One WebSocket to one runner: hello, numbered request/reply, a ping heartbeat, and reconnection with backoff.
 * 'ready' fires after every successful hello, so subscribers can re-attach to their processes.
 */
export class MachineLink extends EventEmitter<{ state: [LinkState]; ready: []; out: [OutEvent]; exit: [ExitEvent]; session: [SessionEvent] }> {
  readonly name: string;
  readonly #url: string;
  readonly #token: string;
  readonly #protocolVersion: number;
  readonly #heartbeatMs: number;
  readonly #requestTimeoutMs: number;
  readonly #backoff: { minMs: number; maxMs: number };
  readonly #refusedRetryMs: number;
  readonly #incompatibleRetryMs: number;
  #ws: WebSocket | null = null;
  #state: LinkState = 'offline';
  #detail: string | null = null;
  #hello: HelloResult | null = null;
  #pending = new Map<string, Pending>();
  #n = 0;
  #attempt = 0;
  #alive = false;
  #heartbeat: NodeJS.Timeout | null = null;
  #silence: NodeJS.Timeout | null = null;
  #retry: NodeJS.Timeout | null = null;
  #refusal: Refusal | null = null;
  #stopped = true;

  constructor(opts: LinkOptions) {
    super();
    this.setMaxListeners(500);
    this.name = opts.name;
    this.#url = opts.url.replace(/\/+$/, '');
    this.#token = opts.token;
    this.#protocolVersion = opts.protocolVersion;
    this.#heartbeatMs = opts.heartbeatMs ?? 15_000;
    this.#requestTimeoutMs = opts.requestTimeoutMs ?? 30_000;
    this.#backoff = opts.backoff ?? { minMs: 1000, maxMs: 30_000 };
    this.#refusedRetryMs = opts.refusedRetryMs ?? 5 * 60_000;
    this.#incompatibleRetryMs = opts.incompatibleRetryMs ?? 30_000;
  }

  get state(): LinkState { return this.#state; }
  get detail(): string | null { return this.#detail; }
  get hello(): HelloResult | null { return this.#hello; }

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#connect();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#retry) clearTimeout(this.#retry);
    this.#retry = null;
    const ws = this.#ws;
    if (ws && ws.readyState !== WebSocket.CLOSED) {
      await new Promise<void>(resolve => { ws.once('close', () => resolve()); ws.terminate(); });
    }
    this.#setState('offline');
  }

  /** Drops the connection (used by the heartbeat and by tests); the link reconnects by itself. */
  terminate(): void {
    this.#ws?.terminate();
  }

  request<T>(call: RunnerCall): Promise<T> {
    if (this.#state !== 'online') {
      return Promise.reject(new LinkError('offline', `${this.name} is ${this.#state === 'connecting' ? 'reconnecting' : 'offline'}`));
    }
    return this.#send<T>(call);
  }

  async fetchHealth(): Promise<HealthInfo> {
    const res = await fetch(`${this.#url.replace(/^ws/, 'http')}/health`, {
      headers: { authorization: `Bearer ${this.#token}` }, signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new LinkError('internal', `health check failed: HTTP ${res.status}`);
    return (await res.json()) as HealthInfo;
  }

  /** What the runner said it can do in its hello (plan 9: 'uploads'). */
  features(): string[] { return this.#hello?.features ?? []; }

  /** PUT /uploads: streams a file into a project on this machine. */
  async putUpload(project: string, name: string, body: Readable): Promise<UploadWritten> {
    if (this.#state !== 'online') throw new LinkError('offline', `${this.name} is offline`);
    const url = `${this.#url.replace(/^ws/, 'http')}/uploads?${new URLSearchParams({ project, name })}`;
    // Aborts when no chunk has passed for a minute (not a total timeout: big files take long).
    const ctl = new AbortController();
    let idle = setTimeout(() => ctl.abort(), UPLOAD_IDLE_MS);
    const guard = new Transform({
      transform(chunk, _e, done) { clearTimeout(idle); idle = setTimeout(() => ctl.abort(), UPLOAD_IDLE_MS); done(null, chunk); },
    });
    body.on('error', e => guard.destroy(e));
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'PUT', headers: { authorization: `Bearer ${this.#token}` }, signal: ctl.signal,
        body: Readable.toWeb(body.pipe(guard)) as ReadableStream, duplex: 'half',
      } as RequestInit & { duplex: 'half' });
    } catch (e) {
      const code = ((e as Error).cause as { code?: string } | undefined)?.code;
      const why = ctl.signal.aborted ? 'no data moved for a minute' : `${(e as Error).message}${code ? ` (${code})` : ''}`;
      throw new LinkError('internal', `upload to ${this.name} failed: ${why}`);
    } finally {
      clearTimeout(idle);
    }
    if (!res.ok) {
      const why = await res.json().catch(() => null) as { error?: string } | null;
      throw new LinkError('internal', why?.error ?? `HTTP ${res.status}`);
    }
    return (await res.json()) as UploadWritten;
  }

  /** POST /shares: the runner checks a task's file (a path in its project) and answers its id for it; throws LinkError. */
  async registerShare(project: string, path: string): Promise<ShareRegistered> {
    if (this.#state !== 'online') throw new LinkError('offline', `${this.name} is offline`);
    const res = await this.#shareFetch(`/shares?${new URLSearchParams({ project, path })}`, 'POST');
    return (await res.json()) as ShareRegistered;
  }

  /** GET /shares/<id>: the shared file's bytes (the caller streams res.body); throws LinkError with the runner's reason. */
  fetchShare(runnerId: string, project: string, signal?: AbortSignal): Promise<Response> {
    if (this.#state !== 'online') return Promise.reject(new LinkError('offline', `${this.name} is offline`));
    return this.#shareFetch(`/shares/${runnerId}?${new URLSearchParams({ project })}`, 'GET', signal);
  }

  async #shareFetch(path: string, method: 'GET' | 'POST', signal?: AbortSignal): Promise<Response> {
    let res: Response;
    try {
      res = await fetch(`${this.#url.replace(/^ws/, 'http')}${path}`, {
        method, headers: { authorization: `Bearer ${this.#token}` }, signal: signal ?? AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw new LinkError('internal', `${this.name} did not answer: ${(e as Error).message}`);
    }
    if (!res.ok) {
      const why = await res.json().catch(() => null) as { error?: string } | null;
      throw new LinkError('internal', why?.error ?? `HTTP ${res.status}`);
    }
    return res;
  }

  #setState(state: LinkState, detail: string | null = null): void {
    if (this.#state === state && this.#detail === detail) return;
    this.#state = state;
    this.#detail = detail;
    this.emit('state', state);
  }

  #connect(): void {
    this.#retry = null;
    if (this.#stopped) return;
    this.#refusal = null;
    this.#setState('connecting');
    const ws = new WebSocket(`${this.#url}/v1`, {
      headers: { authorization: `Bearer ${this.#token}` }, handshakeTimeout: 10_000, maxPayload: LINK_MAX_PAYLOAD,
    });
    this.#ws = ws;
    ws.on('open', () => { void this.#onOpen(ws); });
    ws.on('message', raw => this.#onMessage(raw.toString()));
    ws.on('pong', () => { this.#alive = true; });
    ws.on('error', err => {
      const m = /Unexpected server response: (\d+)/.exec(err.message);
      if (m && (m[1] === '401' || m[1] === '403')) {
        this.#refusal = { state: 'unauthorized', detail: `the ${this.name} runner refused the coordinator (HTTP ${m[1]}): check its token and allowedCaller` };
      }
    });
    ws.on('close', code => this.#onClose(ws, code));
  }

  async #onOpen(ws: WebSocket): Promise<void> {
    try {
      const hello = await this.#send<HelloResult>({ op: 'hello', protocolVersion: this.#protocolVersion });
      if (hello.machine !== this.name) {
        this.#refusal = { state: 'incompatible', detail: `the runner at ${this.#url} says it is "${hello.machine}", not "${this.name}"` };
        ws.terminate();
        return;
      }
      this.#hello = hello;
      this.#attempt = 0;
      this.#alive = true;
      this.#heartbeat = setInterval(() => {
        if (this.#alive) { this.#alive = false; ws.ping(); return; }
        if (!this.#silence) this.#confirmSilence(ws);
      }, this.#heartbeatMs);
      this.#setState('online');
      this.emit('ready');
    } catch (e) {
      if (e instanceof LinkError && e.code === 'version_mismatch') {
        this.#refusal = { state: 'incompatible', detail: `update the ${this.name} runner: ${e.message}` };
      }
      ws.terminate();
    }
  }

  /**
   * No pong since the last ping. That alone does not mean the runner is gone: timers run before socket reads, so when
   * this process's own event loop was blocked (a slow synchronous spawn on Windows, a busy machine, waking from sleep)
   * the heartbeat fires with the pong still waiting unread. So the link waits a short grace period first, and ends the
   * socket only if the grace timer ran on time (the loop was free to read a pong) and still no pong came.
   */
  #confirmSilence(ws: WebSocket): void {
    const grace = Math.max(50, Math.round(this.#heartbeatMs / 5));
    const armed = performance.now();
    this.#silence = setTimeout(() => {
      this.#silence = null;
      if (this.#alive || this.#ws !== ws) return;
      if (performance.now() - armed > grace * 2) { this.#confirmSilence(ws); return; }
      ws.terminate();
    }, grace);
  }

  #onMessage(text: string): void {
    let m: RunnerMessage;
    try { m = JSON.parse(text) as RunnerMessage; } catch { return; }
    if (m.t === 'reply') {
      const p = this.#pending.get(m.id);
      if (!p) return;
      this.#pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.ok) p.resolve(m.result);
      else p.reject(new LinkError(m.error.code, m.error.message));
    } else if (m.t === 'out') this.emit('out', m);
    else if (m.t === 'exit') this.emit('exit', m);
    else if (m.t === 'session') this.emit('session', m);
  }

  #send<T>(call: RunnerCall): Promise<T> {
    const ws = this.#ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new LinkError('offline', `${this.name} is offline`));
    const id = `c${++this.#n}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new LinkError('timeout', `${this.name} did not answer ${call.op} in time`));
      }, this.#requestTimeoutMs);
      this.#pending.set(id, { resolve: v => resolve(v as T), reject, timer });
      ws.send(JSON.stringify({ id, ...call }));
    });
  }

  #onClose(ws: WebSocket, code: number): void {
    if (this.#ws !== ws) return;
    this.#ws = null;
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    this.#heartbeat = null;
    if (this.#silence) clearTimeout(this.#silence);
    this.#silence = null;
    for (const p of this.#pending.values()) {
      clearTimeout(p.timer);
      p.reject(new LinkError('offline', `the connection to ${this.name} dropped`));
    }
    this.#pending.clear();
    if (this.#stopped) { this.#setState('offline'); return; }
    if (code === 4001 && !this.#refusal) this.#refusal = { state: 'incompatible', detail: `update the ${this.name} runner (protocol version mismatch)` };
    if (this.#refusal) {
      this.#setState(this.#refusal.state, this.#refusal.detail);
      const wait = this.#refusal.state === 'incompatible' ? this.#incompatibleRetryMs : this.#refusedRetryMs;
      this.#retry = setTimeout(() => this.#connect(), wait);
      return;
    }
    this.#setState('offline');
    const delay = Math.min(this.#backoff.maxMs, this.#backoff.minMs * 2 ** this.#attempt);
    this.#attempt++;
    this.#retry = setTimeout(() => this.#connect(), delay);
  }
}
