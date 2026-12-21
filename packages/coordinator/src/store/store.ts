import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type {
  ApprovalInfo, AttachmentRecord, ApprovalState, CoordinatorStats, Effort, PermissionUpdate, RouterState, SlashCommand, Source, StoredEvent, TaskInfo, TaskMode,
  TaskState, ThreadInfo, ThreadStarter, GroupInfo, ImportedFrom,
} from '@switchboard/protocol';

const THREAD_PREFIX = 'thread:';
export const threadStream = (threadId: string): string => `${THREAD_PREFIX}${threadId}`;
export const taskStream = (taskId: string): string => `task:${taskId}`;

export interface TaskRow {
  id: string;
  threadId: string;
  machine: string;
  project: string;
  title: string;
  mode: TaskMode;
  model: string | null;
  effort: Effort | null;
  state: TaskState;
  detail: string | null;
  sessionId: string | null;
  procId: string | null;
  /** The permission mode the current process was started with. */
  procMode: TaskMode | null;
  /** The last runner output seq handled for the current process (attach resumes after it). */
  procLastSeq: number;
  /** total_cost_usd last reported by the current process (it is cumulative per process). */
  procCost: number;
  resumeSessionId: string | null;
  fork: boolean;
  /** The text to send once the process has started. */
  pendingPrompt: string | null;
  /** The attachments that go with the pending prompt (already saved in the project). */
  pendingAttachments: AttachmentRecord[] | null;
  pausedUntil: string | null;
  heldUntil: string | null;
  lastAction: string | null;
  costUsd: number;
  source: Source;
  parentTaskId: string | null;
  /** Goes up each time the task's slash command list changes (TaskInfo.commandsVersion). */
  commandsVersion: number;
  /** sha256 of the current process's token for the task MCP server (/mcp/task), or null. */
  tokenHash: string | null;
  /** The session it was imported from, or null. */
  importedFrom: ImportedFrom | null;
  /** Text Claude gets before the next message it is sent, once (a Codex session's history), or null. */
  importContext: string | null;
  /** Which CLI runs it: claude, or codex (GPT). */
  agent: 'claude' | 'codex';
  lastActivity: string;
  createdAt: string;
  updatedAt: string;
}

export type NewTask =
  Pick<TaskRow, 'threadId' | 'machine' | 'project' | 'title' | 'mode' | 'model' | 'state' | 'source'>
  & Partial<Pick<TaskRow, 'effort' | 'resumeSessionId' | 'fork' | 'pendingPrompt' | 'pendingAttachments' | 'parentTaskId' | 'heldUntil' | 'detail' | 'importedFrom' | 'importContext' | 'agent'>>;

/**
 * The thread fields the user changes (undefined: unchanged; null clears group, archivedAt and the defaults), and
 * unarchivedAt: when they last brought it back from the archive (not in ThreadInfo; auto-archive reads it).
 */
export type ThreadPatch = Partial<Pick<ThreadInfo, 'title' | 'pinned' | 'group' | 'position' | 'archivedAt' | 'taskModel' | 'taskEffort' | 'startedBy'>>
  & { unarchivedAt?: string | null };

export type TaskPatch =Partial<Omit<TaskRow, 'id' | 'threadId' | 'createdAt' | 'updatedAt'>>;

export interface ApprovalRow extends Omit<ApprovalInfo, 'agentId' | 'agentName'> {
  /** The subagent that asked (ApprovalInfo.agentId, agentName), both null for the task's own requests. */
  agentId: string | null;
  agentName: string | null;
  /** The control_response line for the decision, kept until it reaches Claude. */
  response: string | null;
  sent: boolean;
  reminded: boolean;
}

export type NewApproval = Pick<ApprovalRow, 'taskId' | 'requestId' | 'kind' | 'toolName' | 'input' | 'summary' | 'reason'>
  & { suggestions?: PermissionUpdate[] | null; agentId?: string | null; agentName?: string | null };
export type ApprovalPatch = Partial<Pick<ApprovalRow, 'state' | 'note' | 'response' | 'sent' | 'reminded' | 'decidedAt'>>;

/** A message waiting for the router; notices are the coordinator's own ("[Switchboard] …"). */
export interface QueuedMessage {
  text: string;
  kind: 'user' | 'notice';
  /** The message may start tasks in Bypass mode (it came with `@pc!` / `@mac!`). */
  allowBypass: boolean;
  /** Tasks this message starts must run on this machine (an `@pc` message whose project the router picks). */
  forcedMachine: string | null;
  /** The thread's uploads sent with the message (marked sent once it reaches the router). */
  attachments?: AttachmentRecord[];
  /**
   * A notice about a task the user started directly (@pc / @mac) while the router was not running: it does not start
   * the router, and goes with the router's next message instead.
   */
  hold?: boolean;
}

export interface RouterRow {
  threadId: string;
  state: RouterState;
  detail: string | null;
  /** The machine whose runner hosts the current or last router process. */
  machine: string | null;
  sessionId: string | null;
  procId: string | null;
  procLastSeq: number;
  procCost: number;
  /** sha256 of the current process's MCP token. */
  tokenHash: string | null;
  queue: QueuedMessage[];
  costUsd: number;
  lastActivity: string;
  updatedAt: string;
}

export type RouterPatch = Partial<Omit<RouterRow, 'threadId' | 'updatedAt'>>;

/** changed: Claude's system/commands_changed (names, descriptions, hints) · init: only the names its init listed. */
export type CommandOrigin = 'changed' | 'init';
export interface StoredCommands { commands: SlashCommand[]; origin: CommandOrigin }

export interface UploadRow { id: string; threadId: string; name: string; mime: string; size: number; createdAt: string; sent: boolean }

export interface SharedFileRow {
  id: string; taskId: string; threadId: string; machine: string; project: string; runnerId: string;
  name: string; mime: string; size: number; createdAt: string; expiresAt: string;
}

export interface AuditRow { id: number; at: string; action: string; source: Source; machine: string | null; taskId: string | null; detail: string }

type Row = Record<string, unknown>;

const snake = (k: string): string => k.replace(/[A-Z]/g, c => '_' + c.toLowerCase());
const camel = (k: string): string => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

function fromDb(row: Row, booleans: string[] = [], json: string[] = []): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    const key = camel(k);
    if (booleans.includes(key)) out[key] = v === 1;
    else if (json.includes(key) && typeof v === 'string') out[key] = JSON.parse(v);
    else out[key] = v;
  }
  return out;
}

/** A thread row: startedBy only when a script made it (absent means the user). */
function threadFrom(row: Row): ThreadInfo {
  const { startedBy, ...rest } = fromDb(row, ['pinned']);
  return (startedBy === 'script' ? { ...rest, startedBy } : rest) as unknown as ThreadInfo;
}

function toDb(v: unknown): SQLInputValue {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number' || typeof v === 'string') return v;
  return JSON.stringify(v);
}

const TASK_COLUMNS = new Set([
  'machine', 'project', 'title', 'mode', 'model', 'effort', 'state', 'detail', 'sessionId', 'procId', 'procMode', 'procLastSeq',
  'procCost', 'resumeSessionId', 'fork', 'pendingPrompt', 'pendingAttachments', 'pausedUntil', 'heldUntil', 'lastAction', 'costUsd', 'source',
  'parentTaskId', 'commandsVersion', 'tokenHash', 'lastActivity', 'updatedAt', 'importedFrom', 'importContext', 'agent',
]);
/** The task columns kept as JSON. */
const TASK_JSON = ['pendingAttachments', 'importedFrom'];
/** ThreadPatch field → its column. */
const THREAD_COLUMNS: Record<keyof ThreadPatch, string> = {
  title: 'title', pinned: 'pinned', group: '"group"', position: 'position', archivedAt: 'archived_at', taskModel: 'task_model', taskEffort: 'task_effort',
  startedBy: 'started_by', unarchivedAt: 'unarchived_at',
};
const APPROVAL_COLUMNS = new Set(['state', 'note', 'response', 'sent', 'reminded', 'decidedAt']);
const ROUTER_COLUMNS = new Set([
  'state', 'detail', 'machine', 'sessionId', 'procId', 'procLastSeq', 'procCost', 'tokenHash', 'queue', 'costUsd', 'lastActivity',
]);
const APPROVAL_SELECT = 'select a.*, t.thread_id from approvals a join tasks t on t.id = a.task_id';

/** All coordinator state. Synchronous (node:sqlite); 'appended' fires for each new event after its transaction commits. */
export class Store extends EventEmitter<{ appended: [string, StoredEvent<unknown>] }> {
  readonly db: DatabaseSync;
  readonly #now: () => number;
  #depth = 0;
  #outbox: Array<[string, StoredEvent<unknown>]> = [];

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    super();
    this.db = db;
    this.#now = now;
  }

  nowIso(): string {
    return new Date(this.#now()).toISOString();
  }

  /** Runs fn in one transaction (nested calls join the outer one). */
  tx<T>(fn: () => T): T {
    if (this.#depth > 0) return fn();
    this.db.exec('begin immediate');
    this.#depth++;
    let result: T;
    try {
      result = fn();
      this.db.exec('commit');
    } catch (e) {
      this.db.exec('rollback');
      this.#outbox = [];
      throw e;
    } finally {
      this.#depth--;
    }
    const out = this.#outbox;
    this.#outbox = [];
    for (const [stream, event] of out) this.emit('appended', stream, event);
    return result;
  }

  // ---- threads ----

  /** startedBy: 'script' for a thread a REST call made without the web app's client header. */
  createThread(title: string, startedBy: ThreadStarter = 'user'): ThreadInfo {
    const id = randomUUID();
    const at = this.nowIso();
    this.db.prepare('insert into threads (id, title, created_at, updated_at, started_by) values (?, ?, ?, ?, ?)')
      .run(id, title, at, at, startedBy === 'script' ? 'script' : null);
    return this.getThread(id)!;
  }

  getThread(id: string): ThreadInfo | null {
    const row = this.db.prepare(`${this.#threadSelect()} where t.id = ?`).get(id) as Row | undefined;
    return row ? (threadFrom(row)) : null;
  }

  listThreads(): ThreadInfo[] {
    return (this.db.prepare(`${this.#threadSelect()} order by t.updated_at desc, t.rowid desc`).all() as Row[])
      .map(threadFrom);
  }

  touchThread(id: string): void {
    this.db.prepare('update threads set updated_at = ? where id = ?').run(this.nowIso(), id);
  }

  /** touch: also mark the thread active (a first message names it); a rename from the menu does not reorder the list. */
  renameThread(id: string, title: string, touch = true): void {
    if (touch) this.db.prepare('update threads set title = ?, updated_at = ? where id = ?').run(title, this.nowIso(), id);
    else this.db.prepare('update threads set title = ? where id = ?').run(title, id);
  }

  /** Changes any of the thread's own fields; updatedAt stays, so the thread list does not reorder. */
  patchThread(id: string, patch: ThreadPatch): void {
    const sets: string[] = [];
    const args: SQLInputValue[] = [];
    for (const [key, column] of Object.entries(THREAD_COLUMNS)) {
      const v = (patch as Row)[key];
      if (v === undefined) continue;
      sets.push(`${column} = ?`);
      args.push(toDb(v));
    }
    if (sets.length > 0) this.db.prepare(`update threads set ${sets.join(', ')} where id = ?`).run(...args, id);
    // A group a thread is put in is one of the user's groups from then on (it goes last among them).
    if (typeof patch.group === 'string') this.createGroup(patch.group);
  }

  /** Moves every thread in group `from` to `to` (null ungroups them); returns the ids of the threads it changed. */
  renameGroup(from: string, to: string | null): string[] {
    return this.tx(() => {
      const ids = (this.db.prepare('select id from threads where "group" = ?').all(from) as Row[]).map(r => r.id as string);
      this.db.prepare('update threads set "group" = ? where "group" = ?').run(to, from);
      // The group keeps its place under its new name; renamed to a group that exists, it merges into that one.
      if (to === null) this.db.prepare('delete from thread_groups where name = ?').run(from);
      else if (to !== from) {
        if (this.#hasGroup(to)) this.db.prepare('delete from thread_groups where name = ?').run(from);
        else this.db.prepare('update thread_groups set name = ? where name = ?').run(to, from);
      }
      return ids;
    });
  }

  #hasGroup(name: string): boolean {
    return !!this.db.prepare('select 1 from thread_groups where name = ?').get(name);
  }

  /** The user's groups in order. */
  listGroups(): GroupInfo[] {
    return (this.db.prepare('select name, position from thread_groups order by position, name collate nocase').all() as Row[])
      .map(r => ({ name: r.name as string, position: r.position as number }));
  }

  /** Makes the group when it does not exist (last in order). */
  createGroup(name: string): void {
    this.db.prepare('insert or ignore into thread_groups (name, position) select ?, coalesce(max(position) + 1, 0) from thread_groups').run(name);
  }

  /** Puts the named groups first, in that order (names that are not groups are skipped); the others follow in their order. */
  orderGroups(names: readonly string[]): void {
    this.tx(() => {
      const first = names.filter((n, i) => names.indexOf(n) === i && this.#hasGroup(n));
      const rest = this.listGroups().map(g => g.name).filter(n => !first.includes(n));
      [...first, ...rest].forEach((name, i) => this.db.prepare('update thread_groups set position = ? where name = ?').run(i, name));
    });
  }

  /** Gives the threads positions 1, 2, 3… in this order (ids that are not threads are skipped); returns the ids it set. */
  orderThreads(ids: readonly string[]): string[] {
    return this.tx(() => {
      const done: string[] = [];
      for (const id of new Set(ids)) {
        const r = this.db.prepare('update threads set position = ? where id = ?').run(done.length + 1, id);
        if (r.changes > 0) done.push(id);
      }
      return done;
    });
  }

  /** Removes the thread, its router, its tasks, their approvals and every event of the thread and its tasks. */
  deleteThread(id: string): void {
    this.tx(() => {
      const taskIds = (this.db.prepare('select id from tasks where thread_id = ?').all(id) as Row[]).map(r => r.id as string);
      for (const taskId of taskIds) {
        this.db.prepare('delete from approvals where task_id = ?').run(taskId);
        this.db.prepare('delete from task_commands where task_id = ?').run(taskId);
        this.db.prepare('delete from events where stream = ?').run(taskStream(taskId));
      }
      this.db.prepare('delete from tasks where thread_id = ?').run(id);
      this.db.prepare('delete from events where stream = ?').run(threadStream(id));
      this.db.prepare('delete from routers where thread_id = ?').run(id);
      this.db.prepare('delete from uploads where thread_id = ?').run(id);
      this.db.prepare('delete from shared_files where thread_id = ?').run(id);
      this.db.prepare('delete from threads where id = ?').run(id);
    });
  }

  /** Removes one task with its approvals, its command list and its events (the cost ledger and the audit log keep it). */
  deleteTask(id: string): void {
    this.tx(() => {
      this.db.prepare('delete from approvals where task_id = ?').run(id);
      this.db.prepare('delete from task_commands where task_id = ?').run(id);
      this.db.prepare('delete from events where stream = ?').run(taskStream(id));
      this.db.prepare('delete from shared_files where task_id = ?').run(id);
      this.db.prepare('delete from tasks where id = ?').run(id);
    });
  }

  /** The newest thread still called `title`, made by startedBy, that is not archived and has no events (no messages) and no tasks. */
  emptyThread(title: string, startedBy: ThreadStarter = 'user'): ThreadInfo | null {
    const row = this.db.prepare(`${this.#threadSelect()} where t.title = ? and t.archived_at is null and coalesce(t.started_by, 'user') = ?
      and not exists (select 1 from events e where e.stream = 'thread:' || t.id)
      and not exists (select 1 from tasks k where k.thread_id = t.id)
      order by t.created_at desc, t.rowid desc limit 1`).get(title, startedBy) as Row | undefined;
    return row ? (threadFrom(row)) : null;
  }

  /**
   * Threads auto-archive may archive: not archived, not pinned, no activity since `before` and not unarchived since
   * then, no task that is queued, held, starting, working, waiting or paused, and a router that is not starting or
   * working and has nothing queued (held notices about direct tasks do not count).
   */
  archivableThreads(before: string): string[] {
    return (this.db.prepare(`select t.id from threads t left join routers r on r.thread_id = t.id
      where t.archived_at is null and t.pinned = 0 and t.updated_at < ? and (t.unarchived_at is null or t.unarchived_at < ?)
      and not exists (select 1 from tasks k where k.thread_id = t.id
        and k.state in ('queued', 'held', 'starting', 'working', 'waiting', 'paused'))
      and (r.thread_id is null or (r.state not in ('starting', 'working') and (select count(*) from json_each(r.queue) q where coalesce(json_extract(q.value, '$.hold'), 0) = 0) = 0))
      order by t.updated_at`).all(before, before) as Row[]).map(r => r.id as string);
  }

  /** A finished task turn and its cost, in the ledger that outlives deleted threads. */
  recordTurnCost(taskId: string, costUsd: number): void {
    this.db.prepare('insert into turn_costs (at, task_id, cost_usd) values (?, ?, ?)').run(this.nowIso(), taskId, costUsd);
  }

  /**
   * Task turn costs and counts since the two times (ISO), from the cost ledger (deleting a thread keeps them), and how
   * many tasks are running, queued and waiting now.
   */
  stats(dayStart: string, weekStart: string): CoordinatorStats {
    const since = (at: string) => this.db.prepare(`select coalesce(sum(cost_usd), 0) as cost, count(*) as turns
      from turn_costs where at >= ?`).get(at) as { cost: number; turns: number };
    const today = since(dayStart);
    const week = since(weekStart);
    const counts = Object.fromEntries((this.db.prepare(`select state, count(*) as n from tasks
      where state in ('starting', 'working', 'queued', 'held', 'waiting') group by state`).all() as Row[]).map(r => [r.state as string, r.n as number]));
    const n = (s: string) => counts[s] ?? 0;
    const round = (x: number) => Math.round(x * 1e6) / 1e6;
    return {
      costToday: round(today.cost), costWeek: round(week.cost), turnsToday: today.turns,
      running: n('starting') + n('working'), queued: n('queued') + n('held'), waiting: n('waiting'),
    };
  }

  #threadSelect(): string {
    return `select t.id, t.title, t.created_at, t.updated_at,
      (select coalesce(max(seq), 0) from events where stream = 'thread:' || t.id) as last_seq,
      coalesce(r.state, 'none') as router_state, r.detail as router_detail,
      coalesce((select count(*) from json_each(r.queue) q where coalesce(json_extract(q.value, '$.hold'), 0) = 0), 0) as router_queued, r.machine as router_machine,
      t.pinned, t."group", t.position, t.archived_at, t.task_model, t.task_effort, t.started_by
      from threads t left join routers r on r.thread_id = t.id`;
  }

  // ---- routers ----

  getRouter(threadId: string): RouterRow | null {
    const row = this.db.prepare('select * from routers where thread_id = ?').get(threadId) as Row | undefined;
    return row ? (fromDb(row, [], ['queue']) as unknown as RouterRow) : null;
  }

  /** Creates the thread's router row on first use. */
  updateRouter(threadId: string, patch: RouterPatch): RouterRow {
    const at = this.nowIso();
    this.db.prepare(`insert or ignore into routers (thread_id, state, last_activity, updated_at) values (?, 'none', ?, ?)`)
      .run(threadId, at, at);
    const all: Row = { ...patch, updatedAt: at };
    const keys = Object.keys(all).filter(k => all[k] !== undefined);
    for (const k of keys) if (k !== 'updatedAt' && !ROUTER_COLUMNS.has(k)) throw new Error(`not a router column: ${k}`);
    this.db.prepare(`update routers set ${keys.map(k => `${snake(k)} = ?`).join(', ')} where thread_id = ?`)
      .run(...keys.map(k => toDb(all[k])), threadId);
    return this.getRouter(threadId)!;
  }

  routerByTokenHash(hash: string): RouterRow | null {
    const row = this.db.prepare('select * from routers where token_hash = ?').get(hash) as Row | undefined;
    return row ? (fromDb(row, [], ['queue']) as unknown as RouterRow) : null;
  }

  listRouters(states: RouterState[]): RouterRow[] {
    if (states.length === 0) return [];
    return (this.db.prepare(`select * from routers where state in (${states.map(() => '?').join(', ')}) order by updated_at`).all(...states) as Row[])
      .map(r => fromDb(r, [], ['queue']) as unknown as RouterRow);
  }

  // ---- events ----

  /**
   * An event on a thread's stream is activity: the thread's updatedAt becomes the event's time, the same stamp every
   * client gives it on the live thread_event, so the list order a client holds and the one it fetches never differ.
   */
  appendEvent<T>(stream: string, body: T): StoredEvent<T> {
    return this.tx(() => {
      const { next } = this.db.prepare('select coalesce(max(seq), 0) + 1 as next from events where stream = ?').get(stream) as { next: number };
      const at = this.nowIso();
      this.db.prepare('insert into events (stream, seq, at, body) values (?, ?, ?, ?)').run(stream, next, at, JSON.stringify(body));
      if (stream.startsWith(THREAD_PREFIX)) this.db.prepare('update threads set updated_at = ? where id = ?').run(at, stream.slice(THREAD_PREFIX.length));
      const event: StoredEvent<T> = { seq: next, at, body };
      this.#outbox.push([stream, event]);
      return event;
    });
  }

  readEvents<T>(stream: string, after = 0, limit = 500): StoredEvent<T>[] {
    return (this.db.prepare('select seq, at, body from events where stream = ? and seq > ? order by seq limit ?').all(stream, after, limit) as Row[])
      .map(r => ({ seq: r.seq as number, at: r.at as string, body: JSON.parse(r.body as string) as T }));
  }

  /** The result text of a task's last finished turn, or null. */
  lastTurnResult(taskId: string): string | null {
    const row = this.db.prepare(`select json_extract(body, '$.result') as result from events
      where stream = ? and json_extract(body, '$.type') = 'turn_done' order by seq desc limit 1`).get(taskStream(taskId)) as { result: string } | undefined;
    return row ? row.result : null;
  }

  /** Whether the router has sent the task a message (message_task), so it waits to hear back from a task it did not start. */
  routerMessaged(taskId: string): boolean {
    return this.db.prepare(`select 1 from events where stream = ? and json_extract(body, '$.type') = 'user_message'
      and json_extract(body, '$.source') = 'router' limit 1`).get(taskStream(taskId)) !== undefined;
  }

  lastSeq(stream: string): number {
    return (this.db.prepare('select coalesce(max(seq), 0) as n from events where stream = ?').get(stream) as { n: number }).n;
  }

  // ---- uploads ----

  insertUpload(u: Omit<UploadRow, 'createdAt' | 'sent'>): UploadRow {
    const createdAt = this.nowIso();
    this.db.prepare('insert into uploads (id, thread_id, name, mime, size, created_at) values (?, ?, ?, ?, ?, ?)')
      .run(u.id, u.threadId, u.name, u.mime, u.size, createdAt);
    return { ...u, createdAt, sent: false };
  }

  getUpload(id: string): UploadRow | null {
    const r = this.db.prepare('select * from uploads where id = ?').get(id) as Row | undefined;
    return r ? { id: r.id as string, threadId: r.thread_id as string, name: r.name as string, mime: r.mime as string,
      size: r.size as number, createdAt: r.created_at as string, sent: r.sent === 1 } : null;
  }

  markUploadsSent(ids: readonly string[]): void {
    for (const id of ids) this.db.prepare('update uploads set sent = 1 where id = ?').run(id);
  }

  threadUploads(threadId: string): string[] {
    return (this.db.prepare('select id from uploads where thread_id = ?').all(threadId) as Row[]).map(r => r.id as string);
  }

  unsentUploadsBefore(iso: string): string[] {
    return (this.db.prepare('select id from uploads where sent = 0 and created_at < ?').all(iso) as Row[]).map(r => r.id as string);
  }

  deleteUploads(ids: readonly string[]): void {
    for (const id of ids) this.db.prepare('delete from uploads where id = ?').run(id);
  }

  // ---- shared files ----

  insertSharedFile(f: Omit<SharedFileRow, 'createdAt'>): SharedFileRow {
    const createdAt = this.nowIso();
    this.db.prepare(`insert into shared_files (id, task_id, thread_id, machine, project, runner_id, name, mime, size, created_at, expires_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(f.id, f.taskId, f.threadId, f.machine, f.project, f.runnerId, f.name, f.mime, f.size, createdAt, f.expiresAt);
    return { ...f, createdAt };
  }

  getSharedFile(id: string): SharedFileRow | null {
    const r = this.db.prepare('select * from shared_files where id = ?').get(id) as Row | undefined;
    return r ? fromDb(r) as unknown as SharedFileRow : null;
  }

  deleteExpiredSharedFiles(iso: string): void {
    this.db.prepare('delete from shared_files where expires_at < ?').run(iso);
  }

  // ---- tasks ----

  insertTask(t: NewTask): TaskRow {
    const at = this.nowIso();
    const row: TaskRow = {
      id: randomUUID(), threadId: t.threadId, machine: t.machine, project: t.project, title: t.title, mode: t.mode,
      model: t.model, effort: t.effort ?? null, state: t.state, detail: t.detail ?? null, sessionId: null, procId: null, procMode: null,
      procLastSeq: 0, procCost: 0, resumeSessionId: t.resumeSessionId ?? null, fork: t.fork ?? false,
      pendingPrompt: t.pendingPrompt ?? null, pendingAttachments: t.pendingAttachments ?? null, pausedUntil: null, heldUntil: t.heldUntil ?? null, lastAction: null,
      costUsd: 0, source: t.source, parentTaskId: t.parentTaskId ?? null, commandsVersion: 0, tokenHash: null, lastActivity: at, createdAt: at, updatedAt: at,
      importedFrom: t.importedFrom ?? null, importContext: t.importContext ?? null, agent: t.agent ?? 'claude',
    };
    const keys = Object.keys(row) as Array<keyof TaskRow>;
    this.db.prepare(`insert into tasks (${keys.map(snake).join(', ')}) values (${keys.map(() => '?').join(', ')})`)
      .run(...keys.map(k => toDb(row[k])));
    return row;
  }

  getTask(id: string): TaskRow | null {
    const row = this.db.prepare('select * from tasks where id = ?').get(id) as Row | undefined;
    return row ? (fromDb(row, ['fork'], TASK_JSON) as unknown as TaskRow) : null;
  }

  taskByTokenHash(hash: string): TaskRow | null {
    const row = this.db.prepare('select * from tasks where token_hash = ?').get(hash) as Row | undefined;
    return row ? (fromDb(row, ['fork'], TASK_JSON) as unknown as TaskRow) : null;
  }

  updateTask(id: string, patch: TaskPatch): TaskRow {
    const all: Row = { ...patch, updatedAt: this.nowIso() };
    const keys = Object.keys(all).filter(k => all[k] !== undefined);
    for (const k of keys) if (!TASK_COLUMNS.has(k)) throw new Error(`not a task column: ${k}`);
    this.db.prepare(`update tasks set ${keys.map(k => `${snake(k)} = ?`).join(', ')} where id = ?`)
      .run(...keys.map(k => toDb(all[k])), id);
    return this.getTask(id)!;
  }

  listTasks(filter: { threadId?: string; machine?: string; states?: TaskState[] } = {}): TaskRow[] {
    if (filter.states && filter.states.length === 0) return [];
    const where: string[] = [];
    const args: SQLInputValue[] = [];
    if (filter.threadId) { where.push('thread_id = ?'); args.push(filter.threadId); }
    if (filter.machine) { where.push('machine = ?'); args.push(filter.machine); }
    if (filter.states) { where.push(`state in (${filter.states.map(() => '?').join(', ')})`); args.push(...filter.states); }
    const sql = `select * from tasks${where.length ? ` where ${where.join(' and ')}` : ''} order by created_at, rowid`;
    return (this.db.prepare(sql).all(...args) as Row[]).map(r => fromDb(r, ['fork'], TASK_JSON) as unknown as TaskRow);
  }

  /** Every task, newest first, at most `limit`. */
  recentTasks(limit: number): TaskRow[] {
    return (this.db.prepare('select * from tasks order by created_at desc, rowid desc limit ?').all(limit) as Row[])
      .map(r => fromDb(r, ['fork'], TASK_JSON) as unknown as TaskRow);
  }

  taskInfo(row: TaskRow): TaskInfo {
    return {
      id: row.id, threadId: row.threadId, machine: row.machine, project: row.project, title: row.title, mode: row.mode,
      model: row.model, effort: row.effort, state: row.state, detail: row.detail, sessionId: row.sessionId, procId: row.procId,
      pausedUntil: row.pausedUntil, lastAction: row.lastAction, costUsd: row.costUsd, source: row.source,
      parentTaskId: row.parentTaskId, createdAt: row.createdAt, updatedAt: row.updatedAt,
      lastSeq: this.lastSeq(taskStream(row.id)), commandsVersion: row.commandsVersion,
      ...(row.importedFrom ? { importedFrom: row.importedFrom } : {}),
      ...(row.agent === 'codex' ? { agent: 'codex' as const } : {}),
    };
  }

  // ---- approvals ----

  /** Null when this task already has an approval for the request (a replayed line). */
  insertApproval(a: NewApproval): ApprovalRow | null {
    const id = randomUUID();
    const r = this.db.prepare(`insert or ignore into approvals
      (id, task_id, request_id, kind, tool_name, input, summary, reason, suggestions, agent_id, agent_name, state, created_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`)
      .run(id, a.taskId, a.requestId, a.kind, a.toolName, JSON.stringify(a.input ?? null), a.summary, a.reason,
        a.suggestions ? JSON.stringify(a.suggestions) : null, a.agentId ?? null, a.agentName ?? null, this.nowIso());
    return Number(r.changes) === 0 ? null : this.getApproval(id);
  }

  getApproval(id: string): ApprovalRow | null {
    const row = this.db.prepare(`${APPROVAL_SELECT} where a.id = ?`).get(id) as Row | undefined;
    return row ? this.#approval(row) : null;
  }

  getApprovalByRequest(taskId: string, requestId: string): ApprovalRow | null {
    const row = this.db.prepare(`${APPROVAL_SELECT} where a.task_id = ? and a.request_id = ?`).get(taskId, requestId) as Row | undefined;
    return row ? this.#approval(row) : null;
  }

  updateApproval(id: string, patch: ApprovalPatch): ApprovalRow {
    const keys = Object.keys(patch).filter(k => (patch as Row)[k] !== undefined);
    for (const k of keys) if (!APPROVAL_COLUMNS.has(k)) throw new Error(`not an approval column: ${k}`);
    if (keys.length > 0) {
      this.db.prepare(`update approvals set ${keys.map(k => `${snake(k)} = ?`).join(', ')} where id = ?`)
        .run(...keys.map(k => toDb((patch as Row)[k])), id);
    }
    return this.getApproval(id)!;
  }

  listApprovals(filter: { state?: ApprovalState; taskId?: string; unsent?: boolean } = {}): ApprovalRow[] {
    const where: string[] = [];
    const args: SQLInputValue[] = [];
    if (filter.state) { where.push('a.state = ?'); args.push(filter.state); }
    if (filter.taskId) { where.push('a.task_id = ?'); args.push(filter.taskId); }
    if (filter.unsent) where.push('a.response is not null and a.sent = 0');
    const sql = `${APPROVAL_SELECT}${where.length ? ` where ${where.join(' and ')}` : ''} order by a.created_at, a.rowid`;
    return (this.db.prepare(sql).all(...args) as Row[]).map(r => this.#approval(r));
  }

  #approval(row: Row): ApprovalRow {
    return fromDb(row, ['sent', 'reminded'], ['input', 'suggestions']) as unknown as ApprovalRow;
  }

  // ---- push subscriptions ----

  savePushSubscription(endpoint: string, keys: { p256dh: string; auth: string }): void {
    this.db.prepare(`insert into push_subscriptions (endpoint, keys, created_at) values (?, ?, ?)
      on conflict(endpoint) do update set keys = excluded.keys`).run(endpoint, JSON.stringify(keys), this.nowIso());
  }

  deletePushSubscription(endpoint: string): void {
    this.db.prepare('delete from push_subscriptions where endpoint = ?').run(endpoint);
  }

  listPushSubscriptions(): Array<{ endpoint: string; keys: { p256dh: string; auth: string } }> {
    return (this.db.prepare('select endpoint, keys from push_subscriptions order by created_at').all() as Row[])
      .map(r => ({ endpoint: r.endpoint as string, keys: JSON.parse(r.keys as string) as { p256dh: string; auth: string } }));
  }

  // ---- audit ----

  audit(action: string, source: Source, detail: string, ref: { machine?: string | null; taskId?: string | null } = {}): void {
    this.db.prepare('insert into audit (at, action, source, machine, task_id, detail) values (?, ?, ?, ?, ?, ?)')
      .run(this.nowIso(), action, source, ref.machine ?? null, ref.taskId ?? null, detail);
  }

  listAudit(limit = 100): AuditRow[] {
    return (this.db.prepare('select * from audit order by id desc limit ?').all(limit) as Row[]).map(r => fromDb(r) as unknown as AuditRow);
  }

  // ---- slash commands ----

  /** The task's own command list, or null before its Claude has listed any. */
  taskCommands(taskId: string): StoredCommands | null {
    const row = this.db.prepare('select commands, origin from task_commands where task_id = ?').get(taskId) as Row | undefined;
    return row ? { commands: JSON.parse(row.commands as string) as SlashCommand[], origin: row.origin as CommandOrigin } : null;
  }

  /** Replaces the task's command list and bumps its commandsVersion. */
  setTaskCommands(taskId: string, list: StoredCommands): void {
    this.tx(() => {
      this.db.prepare(`insert into task_commands (task_id, commands, origin, updated_at) values (?, ?, ?, ?)
        on conflict(task_id) do update set commands = excluded.commands, origin = excluded.origin, updated_at = excluded.updated_at`)
        .run(taskId, JSON.stringify(list.commands), list.origin, this.nowIso());
      this.db.prepare('update tasks set commands_version = commands_version + 1, updated_at = ? where id = ?').run(this.nowIso(), taskId);
    });
  }

  /** The latest command list reported for a machine's project, or null. */
  projectCommands(machine: string, project: string): StoredCommands | null {
    const row = this.db.prepare('select commands, origin from project_commands where machine = ? and project = ?').get(machine, project) as Row | undefined;
    return row ? { commands: JSON.parse(row.commands as string) as SlashCommand[], origin: row.origin as CommandOrigin } : null;
  }

  setProjectCommands(machine: string, project: string, list: StoredCommands): void {
    this.db.prepare(`insert into project_commands (machine, project, commands, origin, updated_at) values (?, ?, ?, ?, ?)
      on conflict(machine, project) do update set commands = excluded.commands, origin = excluded.origin, updated_at = excluded.updated_at`)
      .run(machine, project, JSON.stringify(list.commands), list.origin, this.nowIso());
  }

  // ---- key-value ----

  getKv<T>(key: string): T | null {
    const row = this.db.prepare('select value from kv where key = ?').get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : null;
  }

  setKv(key: string, value: unknown): void {
    this.db.prepare('insert into kv (key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, JSON.stringify(value));
  }
}
