import type { CoordinatorStats, LiveMessage, MachineStatus, TaskInfo } from '@switchboard/protocol';
import { taskBusy } from './format.ts';
import { memPercent } from './metrics.ts';

// The live numbers behind the status bar and Home (plan 7, P6 and P7), beside the store: the round trip to the
// coordinator (GET /api/ping every 30 s and on every hello), its stats (GET /api/stats on every task turn_done, on
// every hello and every 60 s), a short history of each machine's CPU and memory for the sparklines, and when each
// running task started. The history and start times are pure functions (monitor.test.ts); Monitor runs the timers.

export interface Sample {
  /** The health reading it came from (the machine's lastSeen): the same reading is not added twice. */
  key: string;
  cpu: number | null;
  mem: number;
}

/** Samples kept per machine (about 10 minutes at one health reading every 30 s). */
export const HISTORY_MAX = 20;

export type History = Readonly<Record<string, readonly Sample[]>>;

/** Adds a machine's sample, keeping the last `max`; the same object when the sample is a reading already held. */
export function withSample(h: History, machine: string, sample: Sample, max = HISTORY_MAX): History {
  const list = h[machine] ?? [];
  if (list.length > 0 && list[list.length - 1].key === sample.key) return h;
  return { ...h, [machine]: [...list, sample].slice(-max) };
}

/** A machine's sample, or null while it has no stats (not online). */
export function sampleOf(m: MachineStatus): Sample | null {
  if (!m.stats) return null;
  return { key: m.lastSeen ?? `${m.stats.uptime}`, cpu: m.stats.cpu, mem: memPercent(m.stats) };
}

/** The history with every machine's current reading. */
export function withMachines(h: History, machines: readonly MachineStatus[], max = HISTORY_MAX): History {
  let next = h;
  for (const m of machines) {
    const s = sampleOf(m);
    if (s) next = withSample(next, m.name, s, max);
  }
  return next;
}

/** Per task: whether it was last seen busy, and since when (ms). */
export type BusyTrack = Readonly<Record<string, { busy: boolean; since: number | null }>>;

/**
 * When each busy task (starting, working or waiting) started. A task seen going busy started at that update; one busy
 * the first time it is seen is dated from its creation (the API has no turn start time). The same object when nothing
 * changed.
 */
export function withTasksSeen(track: BusyTrack, tasks: Iterable<TaskInfo>): BusyTrack {
  let next: Record<string, { busy: boolean; since: number | null }> | null = null;
  for (const t of tasks) {
    const was = track[t.id];
    const busy = taskBusy(t.state);
    if (was && was.busy === busy) continue;
    next ??= { ...track };
    next[t.id] = busy ? { busy, since: Date.parse(was ? t.updatedAt : t.createdAt) } : { busy, since: null };
  }
  return next ?? track;
}

export interface MonitorState {
  /** The last round trip in ms, or null (none yet, or the last ping failed). */
  rtt: number | null;
  /** When it was measured (ms). */
  pingedAt: number | null;
  stats: CoordinatorStats | null;
  history: History;
  busy: BusyTrack;
}

export interface MonitorApi {
  ping: () => Promise<unknown>;
  stats: () => Promise<CoordinatorStats>;
}

export interface MonitorOptions {
  api: MonitorApi;
  clock?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  pingEvery?: number;
  statsEvery?: number;
}

export class Monitor {
  #state: MonitorState = { rtt: null, pingedAt: null, stats: null, history: {}, busy: {} };
  readonly #listeners = new Set<() => void>();
  readonly #api: MonitorApi;
  readonly #clock: () => number;
  readonly #setTimer: (fn: () => void, ms: number) => unknown;
  readonly #clearTimer: (t: unknown) => void;
  readonly #pingEvery: number;
  readonly #statsEvery: number;
  #timers: unknown[] = [];
  #statsBusy: Promise<void> | null = null;
  #statsAgain = false;
  #pinging = false;

  constructor(o: MonitorOptions) {
    this.#api = o.api;
    this.#clock = o.clock ?? (() => performance.now());
    this.#setTimer = o.setTimer ?? ((fn, ms) => setInterval(fn, ms));
    this.#clearTimer = o.clearTimer ?? (t => clearInterval(t as ReturnType<typeof setInterval>));
    this.#pingEvery = o.pingEvery ?? 30_000;
    this.#statsEvery = o.statsEvery ?? 60_000;
  }

  get = (): MonitorState => this.#state;

  subscribe = (l: () => void): (() => void) => {
    this.#listeners.add(l);
    return () => { this.#listeners.delete(l); };
  };

  /** Starts the timers (the first ping and stats come with the first hello). */
  start(): void {
    this.stop();
    this.#timers = [
      this.#setTimer(() => { void this.ping(); }, this.#pingEvery),
      this.#setTimer(() => { void this.refreshStats(); }, this.#statsEvery),
    ];
  }

  stop(): void {
    for (const t of this.#timers) this.#clearTimer(t);
    this.#timers = [];
  }

  /** A live message: a hello (connected or reconnected) pings and fetches the stats; a finished turn fetches them. */
  onLive(m: LiveMessage): void {
    if (m.kind === 'hello') { void this.ping(); void this.refreshStats(); }
    else if (m.kind === 'task_event' && m.event.body.type === 'turn_done') void this.refreshStats();
  }

  /** The machines changed: their readings go into the history. */
  onMachines(machines: readonly MachineStatus[]): void {
    this.#set(s => {
      const history = withMachines(s.history, machines);
      return history === s.history ? s : { ...s, history };
    });
  }

  /** The tasks changed: busy tasks keep their start time. */
  onTasks(tasks: Iterable<TaskInfo>): void {
    this.#set(s => {
      const busy = withTasksSeen(s.busy, tasks);
      return busy === s.busy ? s : { ...s, busy };
    });
  }

  /** Measures the round trip; a failed ping clears it. One at a time. */
  async ping(): Promise<void> {
    if (this.#pinging) return;
    this.#pinging = true;
    const t0 = this.#clock();
    try {
      await this.#api.ping();
      const t1 = this.#clock();
      this.#set(s => ({ ...s, rtt: Math.max(0, Math.round(t1 - t0)), pingedAt: Date.now() }));
    } catch {
      this.#set(s => (s.rtt === null ? s : { ...s, rtt: null }));
    } finally {
      this.#pinging = false;
    }
  }

  /** Fetches the stats. Asked again while one is on its way, it fetches once more after it. Failures keep the last. */
  refreshStats(): Promise<void> {
    if (this.#statsBusy) { this.#statsAgain = true; return this.#statsBusy; }
    const run = async () => {
      do {
        this.#statsAgain = false;
        try {
          const stats = await this.#api.stats();
          this.#set(s => ({ ...s, stats }));
        } catch { /* offline or an old coordinator: keep the last */ }
      } while (this.#statsAgain);
    };
    this.#statsBusy = run().finally(() => { this.#statsBusy = null; });
    return this.#statsBusy;
  }

  #set(update: (s: MonitorState) => MonitorState): void {
    const next = update(this.#state);
    if (next === this.#state) return;
    this.#state = next;
    for (const l of this.#listeners) l();
  }
}
