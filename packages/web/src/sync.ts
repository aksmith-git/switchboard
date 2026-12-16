import { signalCat } from './companion/catSignal.ts';
import type { LiveMessage } from '@switchboard/protocol';
import { ApiError, type Api } from './api.ts';
import {
  applyLive, withoutTask, withoutThread, withPendingApprovals, withTaskList, withTaskPage, withTasks, withThread, withThreadPage, withThreads,
  type Gap, type Store,
} from './store.ts';

/** GET /api/tasks answers at most this many tasks (MAX_TASKS in the coordinator's API). */
const MAX_TASKS = 1000;

// Keeps the store in step with the coordinator: a full refresh on every hello (first connect and each reconnect),
// catching up every opened log from its last seq; live messages applied as they come; a fetch for every gap. Each
// stream is fetched by one request at a time. Tested with a fake API (sync.test.ts).

export class Sync {
  readonly #api: Api;
  readonly #store: Store;
  readonly #inflight = new Map<string, Promise<void>>();
  readonly #again = new Set<string>();
  readonly #onError: (e: unknown) => void;
  /** Per refresh in flight: the approvals that arrived live meanwhile, newer than its pending list. */
  readonly #arriving = new Set<Set<string>>();
  #hadHello = false;
  #loadedOffline = false;

  constructor(o: { api: Api; store: Store; onError?: (e: unknown) => void }) {
    this.#api = o.api;
    this.#store = o.store;
    this.#onError = o.onError ?? (() => {});
  }

  /** A live message. On hello, everything is fetched again. */
  onLive(m: LiveMessage): void {
    if (m.kind === 'hello') { this.#hadHello = true; this.#later(this.refresh()); return; }
    if (m.kind === 'cat') { signalCat(m.emote); return; }
    if (m.kind === 'approval') for (const ids of this.#arriving) ids.add(m.approval.id);
    let gaps: Gap[] = [];
    this.#store.set(s => { const r = applyLive(s, m); gaps = r.gaps; return r.state; });
    for (const g of gaps) this.#later(g.kind === 'threads' ? this.#once('threads', () => this.#threads()) : g.kind === 'thread' ? this.#pageThread(g.id) : this.#pageTask(g.id));
    // An event for a log whose first page is still on its way is not kept (the log is not in the store yet), and that
    // page may have been read before the event: fetch once more after it, or a task that then waits for an approval
    // would show neither the tool call nor the card.
    if (m.kind === 'task_event' && this.#inflight.has(`task:${m.taskId}`)) this.#later(this.#pageTask(m.taskId));
    if (m.kind === 'thread_event' && this.#inflight.has(`thread:${m.threadId}`)) this.#later(this.#pageThread(m.threadId));
  }

  /**
   * The live connection dropped. Before the first hello this is an offline start: what the API answers is loaded
   * once (with no network, the service worker answers with the last saved copy), so the app opens on the last known
   * threads and tasks instead of an empty screen. After a hello, the next hello refreshes.
   */
  onDisconnected(): Promise<void> {
    if (this.#hadHello || this.#loadedOffline) return Promise.resolve();
    this.#loadedOffline = true;
    const p = this.refresh();
    this.#later(p);
    return p.catch(() => {});
  }

  async refresh(): Promise<void> {
    const api = this.#api;
    // Every task, for the tree. Its failure must not hold up the rest, so it is awaited after the rest is applied.
    const tasks = this.#once('tasks', () => this.#allTasks()).then(() => null, (e: unknown) => e);
    const arrived = new Set<string>();
    this.#arriving.add(arrived);
    const [machines, , pending, usage, settings, groups] = await Promise.all([
      api.machines(), this.#once('threads', () => this.#threads()), api.pendingApprovals(), api.usage(), api.settings(), api.groups(),
    ]).finally(() => this.#arriving.delete(arrived));
    this.#store.set(s => withPendingApprovals({ ...s, machines: [...machines].sort((a, b) => a.name.localeCompare(b.name)), usage, settings, groups }, pending, arrived));
    // A failed /api/tasks is reported after the catch-up below, so the open logs are never left behind.
    const tasksError = await tasks;
    const s = this.#store.get();
    // Every opened log, and every log whose first page is still on its way (it may predate what the hello missed).
    const opened = (logs: Record<string, unknown>, prefix: string) => new Set([
      ...Object.keys(logs), ...[...this.#inflight.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)),
    ]);
    // A 404 is a thread or task deleted while this device was away: it is dropped, and the refresh goes on. (A task's
    // thread that went is already gone with the thread list above.)
    await Promise.all([
      ...[...opened(s.threadLogs, 'thread:')].map(id => this.#pageThread(id).catch(e => this.#dropIfGone(e, id))),
      ...[...opened(s.taskLogs, 'task:')].map(id => this.#once(`task-info:${id}`, async () => {
        const t = await api.task(id);
        this.#store.set(st => withTasks(st, [t]));
      }).then(() => this.#pageTask(id)).catch(e => this.#dropIfGone(e, null, id))),
    ]);
    if (tasksError) throw tasksError;
  }

  /** Drops a deleted thread, or a deleted task, on a 404; any other error is thrown again. */
  #dropIfGone(e: unknown, threadId: string | null, taskId?: string): void {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
    this.#store.set(s => {
      const next = threadId ? withoutThread(s, threadId) : s;
      return taskId === undefined ? next : withoutTask(next, taskId);
    });
  }

  /** Opens a thread: its info and tasks, then its events (all of them the first time, else the ones after lastSeq). */
  async openThread(id: string): Promise<void> {
    await this.#once(`thread-info:${id}`, async () => {
      const { thread, tasks } = await this.#api.thread(id);
      this.#store.set(s => withTasks(withThread(s, thread), tasks));
    });
    await this.#pageThread(id);
  }

  async openTask(id: string): Promise<void> {
    await this.#once(`task-info:${id}`, async () => {
      const t = await this.#api.task(id);
      this.#store.set(s => withTasks(s, [t]));
    });
    await this.#pageTask(id);
  }

  /** GET /api/tasks. A coordinator from before plan 6 answers 404: the tree then shows the tasks of opened threads. */
  async #allTasks(): Promise<void> {
    try {
      const tasks = await this.#api.tasks();
      this.#store.set(s => withTaskList(s, tasks, MAX_TASKS));
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
    }
  }

  async #threads(): Promise<void> {
    const threads = await this.#api.threads();
    this.#store.set(s => withThreads(s, threads));
  }

  #pageThread(id: string): Promise<void> {
    return this.#paged(`thread:${id}`, async () => {
      const page = await this.#api.threadEvents(id, this.#store.get().threadLogs[id]?.lastSeq ?? 0);
      this.#store.set(s => withThreadPage(s, id, page));
      return this.#store.get().threadLogs[id].loaded || page.events.length === 0;
    });
  }

  #pageTask(id: string): Promise<void> {
    return this.#paged(`task:${id}`, async () => {
      const page = await this.#api.taskEvents(id, this.#store.get().taskLogs[id]?.lastSeq ?? 0);
      this.#store.set(s => withTaskPage(s, id, page));
      return this.#store.get().taskLogs[id].loaded || page.events.length === 0;
    });
  }

  /**
   * Fetches pages (step returns true when there are no more). A request for the same stream while it runs makes it
   * fetch once more afterwards, so an event that arrived during a fetch is never missed.
   */
  #paged(key: string, step: () => Promise<boolean>): Promise<void> {
    const running = this.#inflight.get(key);
    if (running) { this.#again.add(key); return running; }
    const run = async () => {
      do {
        this.#again.delete(key);
        while (!(await step())) { /* next page */ }
      } while (this.#again.has(key));
    };
    const p = run().finally(() => { this.#inflight.delete(key); this.#again.delete(key); });
    this.#inflight.set(key, p);
    return p;
  }

  /** Runs fn unless the same key is already running, in which case it waits for that run. */
  #once(key: string, fn: () => Promise<void>): Promise<void> {
    const running = this.#inflight.get(key);
    if (running) return running;
    const p = fn().finally(() => this.#inflight.delete(key));
    this.#inflight.set(key, p);
    return p;
  }

  #later(p: Promise<void>): void {
    p.catch(this.#onError);
  }
}
