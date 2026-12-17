import type { MachineStatus, UpdateInfo } from '@switchboard/protocol';
import type { Store } from './store/store.ts';

// The update notice (issue #8, first stage: the notice only). Now and then the coordinator asks GitHub's public API for
// Switchboard's latest release and the app says when it is newer than the running version, with a link to it and to the
// README's upgrade steps. Nothing is downloaded, installed or restarted.
//
// The request: an anonymous GET with a fixed User-Agent and nothing about this install (no version, machine names or
// tokens). At most once a day after a success, once an hour after a failure, and the result is kept in the store so a
// restart does not ask again. Offline, rate limited or an odd answer: it fails quietly and keeps the last result.
// The answer is untrusted: only a plain x.y.z tag is used, and the links are built here, always to REPO on github.com.

export const REPO = 'aksmith-git/switchboard';
export const LATEST_RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`;
export const UPGRADE_URL = `https://github.com/${REPO}#upgrade`;
const KV_KEY = 'updateCheck';
const MAX_BYTES = 1_000_000;

export const releaseUrl = (version: string): string => `https://github.com/${REPO}/releases/tag/v${version}`;

/** "1.2.3" or "v1.2.3" → its numbers; anything else (pre-releases, build tags, junk) → null. */
export function parseVersion(text: unknown): [number, number, number] | null {
  if (typeof text !== 'string') return null;
  const m = /^v?(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.exec(text);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Whether version a is newer than b; false when either is not a plain x.y.z. */
export function isNewer(a: string | null, b: string | null): boolean {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return false;
}

/** The version of a GitHub "latest release" answer (a published, non-draft, non-pre-release x.y.z tag), or null. */
export function releaseVersion(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const r = body as Record<string, unknown>;
  if (r.draft !== false || r.prerelease !== false) return null;
  const v = parseVersion(r.tag_name);
  return v ? v.join('.') : null;
}

interface Cached {
  /** The last attempt (ms), successful or not. */
  triedAt: number;
  ok: boolean;
  /** The last successful check (ms) and what it found. */
  checkedAt: number | null;
  latest: string | null;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface UpdateCheckerOptions {
  store: Store;
  /** The coordinator's own version. */
  current: string;
  fetch: FetchLike;
  /** Settings' updateCheck. */
  enabled: () => boolean;
  /** After a success (default a day) and after a failure (default an hour). */
  everyMs?: number;
  retryMs?: number;
  /** The first look after start (default 5 minutes, so the switch can be turned off on a new install first). */
  firstDelayMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

export class UpdateChecker {
  readonly #o: UpdateCheckerOptions;
  readonly #now: () => number;
  #timers: NodeJS.Timeout[] = [];
  #running: Promise<void> | null = null;

  constructor(o: UpdateCheckerOptions) {
    this.#o = o;
    this.#now = o.now ?? Date.now;
  }

  start(): void {
    const tick = () => { void this.checkIfDue(); };
    const first = setTimeout(tick, this.#o.firstDelayMs ?? 5 * 60_000);
    const every = setInterval(tick, 10 * 60_000);
    first.unref();
    every.unref();
    this.#timers = [first, every];
  }

  stop(): void {
    for (const t of this.#timers) clearTimeout(t);
    this.#timers = [];
  }

  /** Asks GitHub when the switch is on and the last attempt is old enough. Never throws. */
  checkIfDue(): Promise<void> {
    if (!this.#o.enabled()) return Promise.resolve();
    const c = this.#cached();
    if (c && this.#now() - c.triedAt < (c.ok ? this.#o.everyMs ?? 86_400_000 : this.#o.retryMs ?? 3_600_000)) return Promise.resolve();
    this.#running ??= this.#check().finally(() => { this.#running = null; });
    return this.#running;
  }

  info(machines: readonly Pick<MachineStatus, 'name' | 'runnerVersion'>[]): UpdateInfo {
    const enabled = this.#o.enabled();
    const c = enabled ? this.#cached() : null;
    const latest = c?.latest ?? null;
    return {
      enabled,
      current: this.#o.current,
      latest,
      available: isNewer(latest, this.#o.current),
      releaseUrl: latest ? releaseUrl(latest) : null,
      upgradeUrl: UPGRADE_URL,
      checkedAt: c?.checkedAt ? new Date(c.checkedAt).toISOString() : null,
      machinesBehind: latest ? machines.filter(m => isNewer(latest, m.runnerVersion)).map(m => m.name) : [],
    };
  }

  async #check(): Promise<void> {
    const triedAt = this.#now();
    const prev = this.#cached();
    let latest: string | null = null;
    try {
      const res = await this.#o.fetch(LATEST_RELEASE_API, {
        method: 'GET',
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'switchboard-update-check' },
        redirect: 'error',
        credentials: 'omit',
        signal: AbortSignal.timeout(this.#o.timeoutMs ?? 10_000),
      });
      if (res.ok && Number(res.headers.get('content-length') ?? 0) <= MAX_BYTES) {
        const text = await res.text();
        if (text.length <= MAX_BYTES) latest = releaseVersion(JSON.parse(text));
      } else {
        await res.body?.cancel().catch(() => {});
      }
    } catch {
      // Offline, timed out, refused or not JSON: quietly keep the last result.
    }
    const next: Cached = latest
      ? { triedAt, ok: true, checkedAt: triedAt, latest }
      : { triedAt, ok: false, checkedAt: prev?.checkedAt ?? null, latest: prev?.latest ?? null };
    this.#o.store.setKv(KV_KEY, next);
  }

  #cached(): Cached | null {
    const c = this.#o.store.getKv<Partial<Cached>>(KV_KEY);
    if (!c || typeof c.triedAt !== 'number') return null;
    return {
      triedAt: c.triedAt, ok: c.ok === true,
      checkedAt: typeof c.checkedAt === 'number' ? c.checkedAt : null,
      latest: parseVersion(c.latest) ? c.latest! : null,
    };
  }
}
