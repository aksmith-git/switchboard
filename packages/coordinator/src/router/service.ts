import { createHash, randomBytes } from 'node:crypto';
import { pickRouterMachine, routerSkip, skipText, type RouterCandidate, type SpawnResult, type TaskInfo, type TaskMode, type ThreadEventBody, type ThreadInfo } from '@switchboard/protocol';
import type { Bus, TaskOutcome, TaskOutcomeKind } from '../bus.ts';
import { looksLikeLoginError, oneLine } from '../claude/events.ts';
import { clip, denyLine, parseLine, userLine } from '../claude/lines.ts';
import { ApiError } from '../errors.ts';
import type { Machines } from '../machines/registry.ts';
import { readSettings } from '../push.ts';
import { threadStream, type QueuedMessage, type RouterPatch, type Store } from '../store/store.ts';
import { ProcChannel } from '../tasks/channel.ts';
import { KeyedMutex } from '../tasks/mutex.ts';
import { routerNote, withNote } from '../uploads/message.ts';
import type { Attachments } from '../uploads/service.ts';
import type { UsageMonitor } from '../usage.ts';
import { DEFAULT_OWNER, type Owner } from '../owner.ts';
import { buildRouterPrompt } from './prompt.ts';
import { readProjectIndex, type ProjectIndex } from './projectIndex.ts';

export interface RouterServiceOptions {
  store: Store;
  bus: Bus;
  machines: Machines;
  usage: UsageMonitor;
  attachments: Attachments;
  model: string | null;
  /** The owner's project index file, read on each router start; null = none. */
  projectIndexFile?: string | null;
  /** Where router sessions reach the MCP server, one address or one per machine; set before the first message. */
  mcpUrl: RouterMcpUrl | null;
  maxAutoHandoffs: number;
  maxTasksPerMachine: number;
  idleStopMs: number;
  /** How often routers on a fallback machine are checked for going back to the default (default 20 s). */
  sweepMs?: number;
  initTimeoutMs?: number;
  stopGraceMs?: number;
  /** Who the router works for (default "the user"). */
  owner?: Owner;
  log?: (message: string) => void;
}

/** What the message the router is working on allows. */
export interface RouterTurn {
  allowBypass: boolean;
  forcedMachine: string | null;
  /** Tasks started, handed off or resumed since the user's last message. */
  starts: number;
}

type Ending = 'idle' | 'restart';

const notice = (owner: Owner): Partial<Record<TaskOutcomeKind, string>> => ({
  turn_done: 'finished its turn',
  needs_you: `is waiting for ${owner.name} (an approval or a question)`,
  failed: 'failed',
  interrupted: 'was interrupted: its process was lost',
  paused: 'paused at the usage limit',
  expired: 'expired before its machine came back',
});

/** Held notices kept per thread while its router is not running: the newest. */
export const MAX_HELD = 10;

/**
 * The queue with its leading held notices folded into the message after them (sent as one, so the router does not take
 * a turn for each); with nothing after them, they go as one notice.
 */
export function mergeHeld(queue: readonly QueuedMessage[]): QueuedMessage[] {
  let n = 0;
  while (n < queue.length && queue[n].hold) n++;
  if (n === 0) return [...queue];
  const notes = queue.slice(0, n).map(m => m.text).join('\n\n');
  const next = queue[n];
  if (!next) return [{ text: notes, kind: 'notice', allowBypass: false, forcedMachine: null }];
  return [{ ...next, text: `${notes}\n\n${next.text}` }, ...queue.slice(n + 1)];
}

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

/** Where a router reaches the MCP server: one address for every machine, or one per machine (null: none there). */
export type RouterMcpUrl = string | ((machine: string) => string | null);

/** One router session per thread: a dontAsk Claude with only the Switchboard MCP tools, fed one message at a time. */
export class RouterService {
  mcpUrl: RouterMcpUrl | null;
  readonly #o: RouterServiceOptions;
  readonly #owner: Owner;
  readonly #channels = new Map<string, ProcChannel>();
  readonly #turns = new Map<string, RouterTurn>();
  readonly #ending = new Map<string, Ending>();
  /** Routers recovered while starting: ended once their channel attaches (their initialize state is unknown). */
  readonly #restartOnAttach = new Set<string>();
  readonly #stopping = new Set<string>();
  /** Threads deleted (or being deleted): their routers take nothing more. */
  readonly #removed = new Set<string>();
  /** What remove() took from a router, for restore() when the delete does not complete. */
  readonly #saved = new Map<string, { queue: QueuedMessage[]; tokenHash: string | null }>();
  readonly #idleTimers = new Map<string, NodeJS.Timeout>();
  readonly #mutex = new KeyedMutex();
  /** The message each router is working on, until its turn ends well: put back when a failover restarts it on another machine. */
  readonly #inflight = new Map<string, QueuedMessage>();
  /** Routers already moved once for this turn (a second failure is the user's to see). */
  readonly #movedForTurn = new Set<string>();
  /** What a router that moved says to its new session about the thread so far, sent with its next message. */
  readonly #context = new Map<string, string>();
  readonly #sweeper: NodeJS.Timeout;
  #stopped = false;

  constructor(o: RouterServiceOptions) {
    this.#o = o;
    this.#owner = o.owner ?? DEFAULT_OWNER;
    this.mcpUrl = o.mcpUrl;
    o.bus.on('outcome', outcome => this.#onOutcome(outcome));
    // Messages that waited while the router's machine was away (for example a runner restart) go out when it returns.
    o.machines.on('online', () => {
      for (const r of o.store.listRouters(['none', 'idle', 'asleep', 'failed'])) if (r.queue.length > 0) this.#pump(r.threadId);
      this.#failBack();
    });
    // A router that moved to another machine goes back when the default machine is usable again, at a safe point.
    this.#sweeper = setInterval(() => this.#failBack(), o.sweepMs ?? 20_000);
    this.#sweeper.unref();
  }

  /** The thread whose router holds this MCP token, or null. */
  threadForToken(token: string): string | null {
    const r = this.#o.store.routerByTokenHash(hashToken(token));
    return r && r.procId ? r.threadId : null;
  }

  turn(threadId: string): RouterTurn {
    let t = this.#turns.get(threadId);
    if (!t) {
      t = { allowBypass: false, forcedMachine: null, starts: 0 };
      this.#turns.set(threadId, t);
    }
    return t;
  }

  /** Throws when the router may not start a task on this machine in this mode now (start_task, handoff, resume_session). */
  checkStart(threadId: string, machine: string, mode: TaskMode): void {
    const t = this.turn(threadId);
    if (t.forcedMachine && machine !== t.forcedMachine) {
      throw new ApiError(400, 'bad_request', `${this.#owner.Name} sent this message to the ${t.forcedMachine}: start the task there`);
    }
    if (mode === 'bypass' && !t.allowBypass) {
      throw new ApiError(403, 'forbidden', `Bypass mode needs ${this.#owner.name} to ask for it with "!" (for example @${machine}!); use mode "auto"`);
    }
    if (t.starts >= this.#o.maxAutoHandoffs) {
      throw new ApiError(409, 'conflict', `you have started ${t.starts} tasks for this message, the limit; ask ${this.#owner.name} before starting more`);
    }
  }

  countStart(threadId: string): void {
    this.turn(threadId).starts++;
  }

  /** Queues a message for the thread's router and starts or wakes the router when it is free. */
  async send(threadId: string, message: QueuedMessage): Promise<void> {
    if (this.#removed.has(threadId)) return;
    await this.#mutex.run(threadId, async () => {
      const r = this.#o.store.getRouter(threadId);
      this.#update(threadId, { queue: [...(r?.queue ?? []), message], lastActivity: this.#o.store.nowIso() });
    });
    this.#pump(threadId);
  }

  /** Interrupts the router's current turn and drops its queued messages. */
  async stop(threadId: string): Promise<ThreadInfo> {
    return this.#mutex.run(threadId, async () => {
      const r = this.#o.store.getRouter(threadId);
      if (!r) return this.#need(threadId);
      this.#update(threadId, { queue: [] });
      const ch = this.#channels.get(threadId);
      if (r.state === 'working' && ch) {
        this.#stopping.add(threadId);
        await ch.control({ subtype: 'interrupt' }, 5000).catch(() => {});
      }
      this.#o.store.appendEvent<ThreadEventBody>(threadStream(threadId), { type: 'notice', text: 'Stopped the router.' });
      return this.#need(threadId);
    });
  }

  /** Whether the router's process is alive on a machine that is offline now (it cannot be ended from here). */
  unreachable(threadId: string): string | null {
    const r = this.#o.store.getRouter(threadId);
    if (!r?.procId || !r.machine || !['starting', 'working', 'idle'].includes(r.state)) return null;
    return this.#o.machines.isOnline(r.machine) ? null : r.machine;
  }

  /**
   * The thread is being deleted: drops its queue, interrupts a turn, ends the process and forgets the router. Nothing
   * reaches this thread's router afterwards (messages, task notices, exits), so its rows can be removed.
   */
  async remove(threadId: string): Promise<void> {
    this.#removed.add(threadId);
    await this.#mutex.run(threadId, async () => {
      this.#clearIdle(threadId);
      const r = this.#o.store.getRouter(threadId);
      // Its MCP token stops working at once, so the router cannot start anything more.
      if (r) {
        this.#saved.set(threadId, { queue: r.queue, tokenHash: r.tokenHash });
        this.#o.store.updateRouter(threadId, { queue: [], tokenHash: null });
      }
      const ch = this.#channels.get(threadId);
      if (ch && !ch.exited) {
        if (r?.state === 'working') await ch.control({ subtype: 'interrupt' }, 5000).catch(() => {});
        this.#ending.set(threadId, 'idle');
        try {
          await ch.kill(this.#o.stopGraceMs ?? 10_000);
        } catch (e) {
          // The process may still be alive: it stays attached, so restore() can give it back its token.
          this.#ending.delete(threadId);
          throw new ApiError(409, 'offline', `the thread's router could not be ended: ${(e as Error).message}`);
        }
      }
      ch?.close();
      this.#channels.delete(threadId);
      if (r && ch) this.#o.store.updateRouter(threadId, { state: 'asleep', detail: null, procId: null });
      this.#turns.delete(threadId);
      this.#ending.delete(threadId);
      this.#stopping.delete(threadId);
      this.#restartOnAttach.delete(threadId);
    });
  }

  /**
   * The thread's delete failed after remove(): the router takes messages again, with the queue it had (and its token,
   * when its process could not be ended). An ended process starts again, resuming the session, with the next message.
   */
  restore(threadId: string): void {
    if (!this.#removed.delete(threadId)) return;
    const saved = this.#saved.get(threadId);
    this.#saved.delete(threadId);
    const r = this.#o.store.getRouter(threadId);
    if (!saved || !r) return;
    const live = this.#channels.has(threadId);
    this.#update(threadId, { queue: [...saved.queue, ...r.queue], ...(live ? { tokenHash: saved.tokenHash } : {}) });
    if (live && r.state === 'idle') this.#armIdle(threadId);
    this.#pump(threadId);
  }

  /** The thread's delete completed: nothing will be restored. */
  forget(threadId: string): void {
    this.#saved.delete(threadId);
  }

  /** After a coordinator restart: reattach to live router processes. Call before machines.start(). */
  recover(): void {
    for (const r of this.#o.store.listRouters(['starting', 'working', 'idle'])) {
      if (!r.procId || !r.machine) {
        this.#fail(r.threadId, 'the coordinator restarted while the router was starting');
        continue;
      }
      if (r.state === 'starting') this.#restartOnAttach.add(r.threadId);
      this.#openChannel(r.threadId, r.machine, r.procId, r.procLastSeq);
      if (r.state === 'idle') this.#armIdle(r.threadId);
    }
  }

  shutdown(): void {
    this.#stopped = true;
    clearInterval(this.#sweeper);
    for (const t of this.#idleTimers.values()) clearTimeout(t);
    this.#idleTimers.clear();
    for (const ch of this.#channels.values()) ch.close();
    this.#channels.clear();
  }

  // ---- feeding the router ----

  /**
   * Sends the next queued message if the router is free, starting its process first when needed. Held notices alone
   * never start it: they wait for the next message.
   */
  #pump(threadId: string): void {
    if (this.#stopped || this.#removed.has(threadId)) return;
    this.#mutex.run(threadId, async () => {
      const r = this.#o.store.getRouter(threadId);
      if (!r || r.queue.length === 0 || r.state === 'starting' || r.state === 'working') return;
      if (r.state === 'idle' && this.#channels.has(threadId)) {
        await this.#sendNext(threadId);
        return;
      }
      if (r.queue.every(m => m.hold)) return;
      await this.#spawn(threadId);
    }).catch(e => this.#log(`router ${threadId}: ${(e as Error).message}`));
  }

  /** The project index for a router that is starting (read afresh, so edits apply); null without a usable file. Logs problems, never the text. */
  #projectIndex(): ProjectIndex | null {
    const path = this.#o.projectIndexFile;
    if (!path) return null;
    const res = readProjectIndex(path);
    if (!res.ok) {
      this.#log(`router project index not used: ${res.reason}`);
      return null;
    }
    if (res.index.truncated) this.#log(`router project index is ${res.index.chars} characters; only the first ${res.index.text.length} are used`);
    return res.index;
  }

  async #spawn(threadId: string): Promise<void> {
    const { store, machines } = this.#o;
    const r = store.getRouter(threadId)!;
    try {
      const machine = this.#routerMachine(r.machine);
      const mcpUrl = typeof this.mcpUrl === 'function' ? this.mcpUrl(machine) : this.mcpUrl;
      if (!mcpUrl) throw new Error(`the coordinator has no MCP address for a router on the ${machine} (set publicUrl)`);
      // A session lives on the machine that ran it: on another machine the router starts a new one.
      const moved = r.machine !== null && r.machine !== machine;
      const resumeSessionId = r.sessionId && !moved ? r.sessionId : null;
      if (moved) this.#announceMove(threadId, r.machine!, machine, r.sessionId !== null);
      const token = randomBytes(32).toString('hex');
      const systemPrompt = buildRouterPrompt({
        machines: machines.list(), maxAutoHandoffs: this.#o.maxAutoHandoffs, maxTasksPerMachine: this.#o.maxTasksPerMachine,
        owner: this.#owner, projectIndex: this.#projectIndex(),
      });
      this.#update(threadId, { state: 'starting', detail: null, machine });
      // Settings first (they apply from the router's next start), then the coordinator config, then Claude's default.
      const settings = readSettings(store);
      const model = settings.routerModel ?? this.#o.model;
      const effort = settings.routerEffort;
      const res = await machines.link(machine).request<SpawnResult>({
        op: 'spawn', kind: 'router', routerId: threadId, systemPrompt, mcp: { url: mcpUrl, token },
        ...(resumeSessionId ? { resumeSessionId } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}),
      });
      this.#update(threadId, { procId: res.procId, sessionId: res.sessionId, procLastSeq: 0, procCost: 0, tokenHash: hashToken(token) });
      const ch = this.#openChannel(threadId, machine, res.procId, 0);
      await ch.attach();
      await ch.control({ subtype: 'initialize' }, this.#o.initTimeoutMs ?? 90_000);
      this.#update(threadId, { state: 'idle' });
      await this.#sendNext(threadId);
    } catch (e) {
      const detail = `the router did not start: ${(e as Error).message}`;
      const ch = this.#channels.get(threadId);
      if (ch && !ch.exited) {
        this.#ending.set(threadId, 'restart');
        ch.kill(this.#o.stopGraceMs ?? 10_000).catch(() => {});
      }
      this.#fail(threadId, detail);
    }
  }

  async #sendNext(threadId: string): Promise<void> {
    const r = this.#o.store.getRouter(threadId)!;
    const [next, ...rest] = mergeHeld(r.queue);
    const ch = this.#channels.get(threadId);
    if (!ch) return;
    // Nothing to send (the queue was dropped while the process started): the idle timer ends the process in time.
    if (!next) { this.#armIdle(threadId); return; }
    const files = next.attachments ?? [];
    // A runner from before plan 9 (no 'uploads' feature) closes its link on a message over 2 MB: no blocks for its
    // router, only the note, which says the photos and PDFs were left out.
    const oldRunner = files.length > 0 && r.machine !== null && !this.#o.machines.link(r.machine).features().includes('uploads');
    let line: string;
    try {
      const note = routerNote(files, oldRunner ? r.machine! : undefined);
      const summary = this.#context.get(threadId);
      line = userLine(withNote(summary ? `${summary}\n\n${next.text}` : next.text, note), oldRunner ? [] : this.#o.attachments.blocks(files));
    } catch (e) {
      const message = (e as Error).message;
      this.#armIdle(threadId);
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        // Perhaps passing (a busy disk): the message stays first in the queue and goes with the next message.
        this.#update(threadId, { detail: `a message did not reach the router: ${message}` });
        return;
      }
      // An upload's file is gone: the message could never be sent, and would block the queue for good.
      this.#update(threadId, { queue: rest, detail: `a message could not be sent to the router: ${message}` });
      this.#o.store.appendEvent<ThreadEventBody>(threadStream(threadId), {
        type: 'notice', text: `A message could not be sent to the router: one of its files is gone (${message}).`,
      });
      return this.#sendNext(threadId);
    }
    this.#clearIdle(threadId);
    const prev = this.turn(threadId);
    this.#turns.set(threadId, next.kind === 'user'
      ? { allowBypass: next.allowBypass, forcedMachine: next.forcedMachine, starts: 0 }
      : { allowBypass: false, forcedMachine: null, starts: prev.starts });
    this.#update(threadId, { queue: rest, state: 'working', detail: null, lastActivity: this.#o.store.nowIso() });
    this.#inflight.set(threadId, next);
    try {
      await ch.send(line);
      this.#context.delete(threadId);
    } catch (e) {
      // Shutting down: the line may have reached the router, so stay working; the next coordinator reattaches.
      if (this.#stopped) return;
      this.#update(threadId, { queue: [next, ...rest], state: 'idle', detail: `a message did not reach the router: ${(e as Error).message}` });
      this.#armIdle(threadId);
      return;
    }
    if (files.length) this.#o.attachments.markSent(files);
  }

  /** The default router machine (Settings). */
  #preferred(): string | null {
    return readSettings(this.#o.store).routerMachine;
  }

  #candidate(name: string): RouterCandidate {
    const { machines, usage } = this.#o;
    const st = machines.status(name);
    return { name, routerCapable: st.routerCapable, online: machines.isOnline(name), needsLogin: st.state === 'needs_login', limited: usage.limited(name) !== null };
  }

  #candidates(): RouterCandidate[] {
    return this.#o.machines.names().map(n => this.#candidate(n));
  }

  /**
   * Where a router starts: the default machine while it is usable (online, Claude signed in, not at a usage limit),
   * else the first usable one. With no default, a router stays where it is while that machine is usable, so it does not
   * hop between machines that are both fine.
   */
  #routerMachine(current: string | null): string {
    const preferred = this.#preferred();
    const candidates = this.#candidates();
    const here = !preferred && current ? candidates.find(c => c.name === current) : undefined;
    if (here && routerSkip(here) === null) return here.name;
    const pick = pickRouterMachine(candidates, preferred);
    if (!pick.machine) {
      const name = preferred ?? candidates.find(c => c.routerCapable)?.name;
      if (!name) throw new ApiError(409, 'offline', 'no machine can host the router (set routerDir in the Mac runner config)');
      throw new ApiError(409, 'offline', `the ${name} hosts the router and it is offline`);
    }
    return pick.machine;
  }

  /** The thread's router is going to start on another machine: say so in the thread, and pass on the conversation so far. */
  #announceMove(threadId: string, from: string, to: string, hadSession: boolean): void {
    const preferred = this.#preferred();
    const skip = routerSkip(this.#candidate(from));
    let text: string;
    if (to === preferred) text = `The router moved from the ${from} to the ${to}, your default machine.`;
    else if (skip) text = `The router moved from the ${from} to the ${to}: ${skipText(from, skip)}.`;
    else text = `The router moved from the ${from} to the ${to}: ${preferred ? `the ${preferred} is the default but cannot host it now` : 'the default machine changed'}.`;
    if (hadSession) text += ' It starts a fresh conversation there and is given a summary of this thread; running tasks are not affected.';
    this.#log(`router ${threadId}: ${text}`);
    this.#o.store.appendEvent<ThreadEventBody>(threadStream(threadId), { type: 'notice', text });
    if (hadSession) this.#context.set(threadId, this.#threadSummary(threadId, from, to, this.#o.store.getRouter(threadId)?.queue[0]?.text));
  }

  /** The recent conversation of the thread, shortened, for a router session that has no memory of it. */
  #threadSummary(threadId: string, from: string, to: string, current?: string): string {
    const { store } = this.#o;
    const stream = threadStream(threadId);
    const events = store.readEvents<ThreadEventBody>(stream, Math.max(0, store.lastSeq(stream) - 60), 60);
    const lines: string[] = [];
    for (const e of events) {
      const b = e.body;
      if (b.type === 'user_message' && b.text === current && e === events.findLast(x => x.body.type === 'user_message')) continue; // the message the router is about to get
      if (b.type === 'user_message') lines.push(`${this.#owner.Name}${b.target ? ` (to the ${b.target})` : ''}: ${clip(b.text, 600)}`);
      else if (b.type === 'router_text') lines.push(`You: ${clip(b.text, 600)}`);
      else if (b.type === 'task_created') lines.push(`[task "${b.title}" (id ${b.taskId}) started on the ${b.machine}, project ${b.project}]`);
    }
    let body = '';
    for (let i = lines.length - 1; i >= 0; i--) {
      if (body.length + lines[i].length > 7000) break;
      body = `${lines[i]}\n${body}`;
    }
    return [
      `[Switchboard] This router session is new: the thread's router moved from the ${from} to the ${to}, so you do not remember earlier messages.`,
      'The thread so far, oldest first (shortened; the tasks themselves are untouched and list_tasks shows them):',
      body.trim() || '(nothing yet)',
      '--- end of the earlier conversation ---',
    ].join('\n');
  }

  /**
   * Routers idle on a machine that is no use now, or on a fallback while the default machine is usable again, end their
   * process: the next message starts them on the right machine. Only an idle router with nothing queued, so no turn is
   * cut short.
   */
  #failBack(): void {
    if (this.#stopped) return;
    let pick;
    try { pick = pickRouterMachine(this.#candidates(), this.#preferred()); } catch { return; }
    if (!pick.usable || !pick.machine) return;
    for (const r of this.#o.store.listRouters(['idle'])) {
      if (!r.machine || r.machine === pick.machine || r.queue.length > 0 || !this.#channels.has(r.threadId)) continue;
      const here = routerSkip(this.#candidate(r.machine));
      if (here === null && pick.machine !== this.#preferred()) continue;
      this.#mutex.run(r.threadId, async () => {
        const now = this.#o.store.getRouter(r.threadId);
        const ch = this.#channels.get(r.threadId);
        if (!now || now.state !== 'idle' || now.queue.length > 0 || !ch) return;
        this.#log(`router ${r.threadId}: ending its process on the ${r.machine} so the next message starts on the ${pick.machine}`);
        this.#ending.set(r.threadId, 'idle');
        await ch.kill(this.#o.stopGraceMs ?? 10_000).catch(() => { this.#ending.delete(r.threadId); });
      }).catch(() => {});
    }
  }

  // ---- following the router process ----

  #openChannel(threadId: string, machine: string, procId: string, lastSeq: number): ProcChannel {
    this.#channels.get(threadId)?.close();
    const ch = new ProcChannel(this.#o.machines.link(machine), procId, lastSeq);
    this.#channels.set(threadId, ch);
    ch.on('line', (seq, line) => this.#onLine(threadId, seq, line));
    ch.on('exit', (e, lost) => this.#onExit(threadId, e.code, e.stderrTail, lost));
    ch.on('attached', () => {
      if (this.#restartOnAttach.delete(threadId)) {
        this.#ending.set(threadId, 'restart');
        ch.kill(this.#o.stopGraceMs ?? 10_000).catch(() => {});
        return;
      }
      this.#pump(threadId);
    });
    return ch;
  }

  #onLine(threadId: string, seq: number, line: string): void {
    // Lines still count while the thread is being deleted (its row goes with the thread): a delete that fails keeps
    // the router's state true.
    try {
      const { store, bus } = this.#o;
      const parsed = parseLine(line);
      if (parsed.kind === 'text_delta') {
        bus.publish({ kind: 'thread_delta', threadId, text: parsed.text });
        return;
      }
      const r = store.getRouter(threadId);
      if (!r) return;
      const patch: RouterPatch = { procLastSeq: seq };
      let turnDone = false;
      let failOver = false;
      store.tx(() => {
        switch (parsed.kind) {
          case 'init':
            if (parsed.sessionId) patch.sessionId = parsed.sessionId;
            break;
          case 'assistant':
            for (const b of parsed.blocks) {
              if (b.type === 'text' && b.text.trim()) store.appendEvent<ThreadEventBody>(threadStream(threadId), { type: 'router_text', text: b.text });
            }
            break;
          case 'rate_limit':
            if (r.machine) this.#o.usage.update(r.machine, parsed.info);
            break;
          case 'can_use_tool':
            // dontAsk mode should never ask; refuse anything that does.
            this.#channels.get(threadId)?.send(denyLine(parsed.requestId, 'The router can only use the Switchboard tools.')).catch(() => {});
            break;
          case 'result': {
            const total = parsed.totalCostUsd ?? r.procCost;
            patch.procCost = total;
            patch.costUsd = Math.round((r.costUsd + Math.max(0, total - r.procCost)) * 1e6) / 1e6;
            patch.state = 'idle';
            const stopping = this.#stopping.delete(threadId);
            if (parsed.isError && !stopping) {
              store.appendEvent<ThreadEventBody>(threadStream(threadId), {
                type: 'notice', text: `The router's turn ended with an error: ${oneLine(parsed.result, 300) || parsed.subtype}`,
              });
              const loginError = looksLikeLoginError(parsed.result);
              if (loginError && r.machine) this.#o.machines.markNeedsLogin(r.machine);
              failOver = !!r.machine && this.#wantsFailOver(threadId, r.machine, loginError);
            } else if (!parsed.isError) {
              this.#inflight.delete(threadId);
              this.#movedForTurn.delete(threadId);
            }
            turnDone = true;
            break;
          }
          default:
            break;
        }
        this.#update(threadId, patch);
      });
      if (failOver) this.#failOver(threadId);
      else if (turnDone) {
        this.#armIdle(threadId);
        this.#pump(threadId);
      }
    } catch (e) {
      this.#log(`router ${threadId}: could not handle line ${seq}: ${(e as Error).message}`);
    }
  }

  /**
   * A turn failed because Claude is signed out on this machine or its account is at a usage limit, and another machine can
   * host the router: the message is not lost, it goes to the router on the other machine. Once per turn.
   */
  #wantsFailOver(threadId: string, machine: string, loginError: boolean): boolean {
    if (this.#movedForTurn.has(threadId) || !this.#inflight.has(threadId)) return false;
    if (!loginError && this.#o.usage.limited(machine) === null) return false;
    const pick = pickRouterMachine(this.#candidates(), this.#preferred());
    return pick.usable && pick.machine !== null && pick.machine !== machine;
  }

  /** Puts the failed turn's message back first in the queue and ends the process; its exit starts the router elsewhere. */
  #failOver(threadId: string): void {
    this.#mutex.run(threadId, async () => {
      const r = this.#o.store.getRouter(threadId);
      const msg = this.#inflight.get(threadId);
      const ch = this.#channels.get(threadId);
      if (!r || !msg || !ch) return;
      this.#movedForTurn.add(threadId);
      this.#inflight.delete(threadId);
      this.#clearIdle(threadId);
      this.#update(threadId, { queue: [msg, ...r.queue] });
      this.#ending.set(threadId, 'restart');
      await ch.kill(this.#o.stopGraceMs ?? 10_000).catch(() => { this.#ending.delete(threadId); });
    }).catch(e => this.#log(`router ${threadId}: ${(e as Error).message}`));
  }

  #onExit(threadId: string, code: number | null, stderrTail: string, lost: boolean): void {
    if (this.#removed.has(threadId)) return;
    try {
      this.#channels.get(threadId)?.close();
      this.#channels.delete(threadId);
      this.#clearIdle(threadId);
      this.#stopping.delete(threadId);
      const ending = this.#ending.get(threadId);
      this.#ending.delete(threadId);
      if (ending || (code === 0 && !lost)) {
        this.#update(threadId, { state: 'asleep', detail: null, procId: null, tokenHash: null });
        if (ending === 'restart') this.#pump(threadId);
        return;
      }
      const tail = stderrTail.trim().split('\n').slice(-3).join('\n');
      const detail = lost ? 'the runner lost the router process (it restarted, or the machine rebooted)'
        : `the router exited with code ${code ?? 'none'}${tail ? `: ${clip(tail, 300)}` : ''}`;
      this.#fail(threadId, detail);
    } catch (e) {
      this.#log(`router ${threadId}: could not handle its exit: ${(e as Error).message}`);
    }
  }

  /** The router is down; queued messages wait for the next message, which starts it again (resuming the session). */
  #fail(threadId: string, detail: string): void {
    this.#o.store.tx(() => {
      this.#update(threadId, { state: 'failed', detail, procId: null, tokenHash: null });
      this.#o.store.appendEvent<ThreadEventBody>(threadStream(threadId), { type: 'router_state', state: 'failed', detail });
    });
  }

  // ---- task outcomes ----

  /**
   * Tells the thread's router about its tasks when they finish a turn, fail or need the user: the ones it started (and
   * their handoffs), and the ones the user started directly (@pc / @mac), so it can follow up on them too. A notice about
   * a direct task does not start a router that is not running: it is held, and goes with the router's next message.
   */
  #onOutcome(o: TaskOutcome): void {
    if (this.#stopped || this.#removed.has(o.task.threadId)) return;
    const phrase = notice(this.#owner)[o.kind];
    if (!phrase) return;
    const t = o.task;
    const direct = t.source !== 'router' && !this.#o.store.routerMessaged(t.id);
    let text = `[Switchboard] Task "${t.title}" (id ${t.id}) on the ${t.machine}, project ${t.project}${direct ? `, ${this.#startedBy(t)}` : ''}, ${phrase}.`;
    if (o.kind === 'turn_done') {
      const result = this.#o.store.lastTurnResult(t.id);
      text += `\nResult:\n${result ? clip(result, 3000) : '(empty)'}`;
    } else if (o.summary) {
      text += `\n${o.summary}`;
    }
    const message: QueuedMessage = { text, kind: 'notice', allowBypass: false, forcedMachine: null };
    const done = direct ? this.#noteDirect(t.threadId, message) : this.send(t.threadId, message);
    done.catch(e => this.#log(`router ${t.threadId}: ${(e as Error).message}`));
  }

  /** Who started a task the router did not start, for its notices. */
  #startedBy(t: TaskInfo): string {
    if (t.source === 'script') return `started by a script (an API call made without the Switchboard app, not by ${this.#owner.name})`;
    if (t.source === 'task') {
      const parent = t.parentTaskId ? this.#o.store.getTask(t.parentTaskId) : null;
      return `started by ${parent ? `task "${parent.title}" (id ${parent.id})` : 'another task'} with ${this.#owner.name}'s OK`;
    }
    return `started by ${this.#owner.name} directly`;
  }

  /** A direct task's notice: sent at once to a router that is running, else held for its next message (the newest kept). */
  async #noteDirect(threadId: string, message: QueuedMessage): Promise<void> {
    const r = this.#o.store.getRouter(threadId);
    if (r && (r.state === 'starting' || r.state === 'working' || r.state === 'idle')) return this.send(threadId, message);
    await this.#mutex.run(threadId, async () => {
      const queue = this.#o.store.getRouter(threadId)?.queue ?? [];
      const held = queue.filter(m => m.hold).length;
      let drop = Math.max(0, held + 1 - MAX_HELD);
      const kept = queue.filter(m => !(m.hold && drop-- > 0));
      this.#o.store.updateRouter(threadId, { queue: [...kept, { ...message, hold: true }] });
    });
  }

  // ---- timers and helpers ----

  #armIdle(threadId: string): void {
    this.#clearIdle(threadId);
    if (this.#stopped) return;
    this.#idleTimers.set(threadId, setTimeout(() => {
      this.#idleTimers.delete(threadId);
      this.#mutex.run(threadId, async () => {
        const r = this.#o.store.getRouter(threadId);
        const ch = this.#channels.get(threadId);
        if (!r || r.state !== 'idle' || r.queue.length > 0 || !ch) return;
        this.#ending.set(threadId, 'idle');
        await ch.kill(this.#o.stopGraceMs ?? 10_000).catch(() => { this.#ending.delete(threadId); });
      }).catch(() => {});
    }, this.#o.idleStopMs));
  }

  #clearIdle(threadId: string): void {
    const t = this.#idleTimers.get(threadId);
    if (t) clearTimeout(t);
    this.#idleTimers.delete(threadId);
  }

  #update(threadId: string, patch: RouterPatch): void {
    this.#o.store.updateRouter(threadId, patch);
    try {
      const thread = this.#o.store.getThread(threadId);
      if (thread) this.#o.bus.publish({ kind: 'thread', thread });
    } catch {
      // The store was closed during shutdown.
    }
  }

  #need(threadId: string): ThreadInfo {
    const t = this.#o.store.getThread(threadId);
    if (!t) throw new ApiError(404, 'not_found', 'there is no such thread');
    return t;
  }

  #log(message: string): void {
    (this.#o.log ?? (() => {}))(message);
  }
}
