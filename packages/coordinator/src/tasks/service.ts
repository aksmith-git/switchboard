import { randomBytes, randomUUID } from 'node:crypto';
import { TASK_MCP_TOOLS } from '@switchboard/protocol';
import type {
  ApprovalInfo, AttachmentRecord, BackgroundJobInfo, Effort, ImportedFrom, SessionMessage, Source, SpawnResult, SubagentInfo, TaskEventBody, TaskInfo, TaskMode, TaskState, ThreadEventBody,
} from '@switchboard/protocol';
import { ApprovalService, type Decision } from '../approvals.ts';
import type { Bus, TaskOutcomeKind } from '../bus.ts';
import { fromNames, recordTaskCommands } from '../commands.ts';
import { clipInput, looksLikeLoginError, oneLine, retryPrompt, summarizeTool, toTaskEvents } from '../claude/events.ts';
import { allowLine, clip, parseLine, userLine, type ClaudeLine } from '../claude/lines.ts';
import { ApiError } from '../errors.ts';
import { LinkError } from '../machines/link.ts';
import type { Machines } from '../machines/registry.ts';
import type { Owner } from '../owner.ts';
import { readSettings, type NotificationKind, type Notifier } from '../push.ts';
import { hashToken } from '../router/service.ts';
import { taskStream, threadStream, type Store, type TaskPatch, type TaskRow } from '../store/store.ts';
import { applyJobs } from '../backgroundJobs.ts';
import { applyBackground, endedNotice, runningCount, withoutEnded } from '../subagents.ts';
import { isLive, messageAction, nextState, threadWorthy, type TaskTrigger } from '../taskState.ts';
import { taskNote, withNote } from '../uploads/message.ts';
import type { Attachments } from '../uploads/service.ts';
import { limitHit, type UsageMonitor } from '../usage.ts';
import { ProcChannel } from './channel.ts';
import { KeyedMutex } from './mutex.ts';

export interface TaskServiceOptions {
  /** How Claude is told about the user (approvals, retries). */
  owner?: Owner;
  store: Store;
  bus: Bus;
  machines: Machines;
  notifier: Notifier;
  usage: UsageMonitor;
  attachments: Attachments;
  maxTasksPerMachine: number;
  idleStopMs: number;
  heldTaskMs: number;
  reminderMs?: number;
  initTimeoutMs?: number;
  stopGraceMs?: number;
  /** How long after a result to wait for Claude to start the turn of a message still counted (default 3 s). */
  turnSettleMs?: number;
  /** How long deleting a task waits for it to finish starting (default 30 s). */
  deleteWaitMs?: number;
  defaultModel?: string | null;
  /** Where a task on this machine reaches the task MCP server (/mcp/task), or null: that task gets no rename tools. */
  mcpUrl?: TaskMcpUrl | null;
  now?: () => number;
  log?: (message: string) => void;
}

/** Where a task on a machine reaches the task MCP server, or null when it cannot. */
export type TaskMcpUrl = (machine: string) => string | null;

export interface CreateTask {
  threadId: string;
  /** Absent: Claude Code. 'codex': GPT through the Codex CLI (a runner with the 'agents' feature). */
  agent?: 'claude' | 'codex';
  machine: string;
  project: string;
  /** Absent: the task waits as asleep and the first message starts it (continuing a session without a prompt). */
  prompt?: string;
  title?: string;
  mode: TaskMode;
  /** Absent: the thread's taskModel, then the machine's default (Settings), then the Settings taskModel, then the config's defaultModel, then Claude's default. */
  model?: string;
  /** Absent: the thread's taskEffort, then the Settings taskEffort, then Claude's default. */
  effort?: Effort;
  ifOffline: 'refuse' | 'hold';
  source: Source;
  /** Continue this existing session (plan 3: existing sessions and handoffs). */
  resumeSessionId?: string;
  fork?: boolean;
  parentTaskId?: string;
  /** Uploads of this thread to save in the project and send with the prompt. */
  uploadIds?: string[];
  /**
   * An imported session (SessionService.import): its messages go in the task's transcript first, marked imported, with
   * notices before and after; context (a Codex session's history) goes to Claude with the first message. Needs no prompt.
   */
  imported?: { from: ImportedFrom; messages: SessionMessage[]; before: string; after: string; context?: string };
}

/** Why the coordinator ended a process; decides the state when its exit arrives. */
type Ending = { why: 'stop' | 'idle' | 'restart' } | { why: 'fail'; detail: string };
type After = Array<() => void>;

const OUTCOMES: Partial<Record<TaskState, TaskOutcomeKind>> = {
  idle: 'turn_done', waiting: 'needs_you', failed: 'failed', interrupted: 'interrupted', paused: 'paused', stopped: 'stopped', expired: 'expired',
};
const PUSHES: Partial<Record<TaskState, NotificationKind>> = {
  idle: 'turn_done', failed: 'failed', interrupted: 'interrupted', paused: 'paused', expired: 'expired',
};
/** Transitions that tell nobody: a start with nothing to send, a message that never arrived. */
const QUIET: TaskTrigger[] = ['ready', 'undelivered'];

function apiError(e: unknown): unknown {
  if (e instanceof LinkError) {
    if (e.code === 'offline' || e.code === 'timeout' || e.code === 'proc_exited') return new ApiError(409, 'offline', e.message);
    if (e.code === 'unknown_project') return new ApiError(400, 'unknown_project', e.message);
    return new ApiError(502, 'internal', e.message);
  }
  return e;
}

/** Task lifecycles: create, schedule, start, follow the output, approvals, messages, stop, mode, resume, recovery. */
export class TaskService {
  readonly approvals: ApprovalService;
  readonly #o: TaskServiceOptions;
  readonly #channels = new Map<string, ProcChannel>();
  readonly #ending = new Map<string, Ending>();
  /**
   * Messages sent to Claude that have no result yet. Only a guide: Claude folds a message sent while a tool runs into
   * the running turn (one result for both), and starts turns of its own (docs/notes/claude-cli.md).
   */
  readonly #outstanding = new Map<string, number>();
  /** Tasks whose result left messages counted: idle unless Claude starts another turn before the timer fires. */
  readonly #settleTimers = new Map<string, NodeJS.Timeout>();
  /** Tasks recovered in 'starting': their prompt is sent once their channel attaches. */
  readonly #recovering = new Set<string>();
  /** Tasks whose Claude said it is compacting (/compact) and has not said it is done. */
  readonly #compacting = new Set<string>();
  readonly #idleTimers = new Map<string, NodeJS.Timeout>();
  /** Each live process's subagents (subagents.ts): only in memory, so a restarted coordinator starts with none. */
  readonly #subagents = new Map<string, SubagentInfo[]>();
  /** Each live process's running background jobs (backgroundJobs.ts), in memory like the subagents. */
  readonly #jobs = new Map<string, BackgroundJobInfo[]>();
  readonly #holdTimers = new Map<string, NodeJS.Timeout>();
  readonly #mutex = new KeyedMutex();
  /** Threads being deleted: nothing new starts in them, and their queued tasks wait. */
  readonly #deleting = new Set<string>();
  #stopped = false;
  /** Tasks being deleted on their own (DELETE /api/tasks/:id): messages and resumes get 409 deleting, and they never start. */
  readonly #deletingTasks = new Set<string>();
  /** Where tasks reach the task MCP server (rename_task, rename_thread); settable, as the address may come later. */
  mcpUrl: TaskMcpUrl | null;

  constructor(o: TaskServiceOptions) {
    this.#o = o;
    this.mcpUrl = o.mcpUrl ?? null;
    this.approvals = new ApprovalService({
      store: o.store, bus: o.bus, notifier: o.notifier, reminderMs: o.reminderMs, owner: o.owner,
      send: (taskId, line) => {
        const ch = this.#channels.get(taskId);
        return ch ? ch.send(line) : Promise.reject(new Error('the task has no running process'));
      },
    });
    o.machines.on('online', name => this.#drain(name));
  }

  /** The task whose current process holds this MCP token, or null. */
  taskForToken(token: string): TaskRow | null {
    return this.#o.store.taskByTokenHash(hashToken(token));
  }

  info(taskId: string): TaskInfo {
    return this.withSubagents(this.#o.store.taskInfo(this.#need(taskId)));
  }

  /** The task with its process's subagents, when it has any (they are not stored). */
  withSubagents(info: TaskInfo): TaskInfo {
    const list = this.#subagents.get(info.id);
    const jobs = this.#jobs.get(info.id);
    return { ...info, ...(list?.length ? { subagents: list } : {}), ...(jobs?.length ? { backgroundJobs: jobs } : {}) };
  }

  // ---- threads being deleted ----

  /**
   * The thread is being deleted: new tasks, messages, resumes and continued sessions into it get 409 deleting, and its
   * queued tasks do not start. False when it already is.
   */
  beginDelete(threadId: string): boolean {
    if (this.#deleting.has(threadId)) return false;
    this.#deleting.add(threadId);
    return true;
  }

  /** The delete finished or failed; a thread that is still there starts its queued tasks again. */
  endDelete(threadId: string): void {
    if (!this.#deleting.delete(threadId)) return;
    for (const m of new Set(this.#o.store.listTasks({ threadId, states: ['queued', 'held'] }).map(t => t.machine))) this.#drain(m);
  }

  isDeleting(threadId: string): boolean {
    return this.#deleting.has(threadId);
  }

  #refuseDeleting(threadId: string, taskId?: string): void {
    if (this.#deleting.has(threadId)) throw new ApiError(409, 'deleting', 'this thread is being deleted');
    if (taskId !== undefined && this.#deletingTasks.has(taskId)) throw new ApiError(409, 'deleting', 'this task is being deleted');
  }

  // ---- commands ----

  async create(c: CreateTask): Promise<TaskInfo> {
    const { store, machines } = this.#o;
    const thread = store.getThread(c.threadId);
    if (!thread) throw new ApiError(404, 'not_found', 'there is no such thread');
    this.#refuseDeleting(c.threadId);
    const settings = readSettings(store);
    machines.link(c.machine);
    if (!machines.hasProject(c.machine, c.project)) {
      throw new ApiError(400, 'unknown_project', `the ${c.machine} has no project called "${c.project}"`);
    }
    const online = machines.isOnline(c.machine);
    const gpt = c.agent === 'codex';
    if (gpt && online && !machines.link(c.machine).features().includes('agents')) {
      throw new ApiError(400, 'bad_request', `the ${c.machine} runs an older Switchboard that cannot run GPT tasks: update it there first`);
    }
    const uploads = c.uploadIds?.length ? this.#o.attachments.resolve(c.threadId, c.uploadIds) : [];
    // Files without a prompt still make a message, so the task starts with them.
    const prompt = c.prompt ?? (uploads.length ? '' : undefined);
    const resting = prompt === undefined;
    if (!resting && !online && c.ifOffline === 'refuse') throw new ApiError(409, 'offline', `the ${c.machine} is offline`);
    if (uploads.length && !online) throw new ApiError(409, 'offline', `the ${c.machine} is offline; files can only go to a machine that is online`);
    const records = await this.#o.attachments.saveTo(c.machine, c.project, uploads);
    if (records.length) {
      // The thread may have gone while the files were copied.
      this.#refuseDeleting(c.threadId);
      if (!store.getThread(c.threadId)) throw new ApiError(404, 'not_found', 'there is no such thread');
    }
    const title = c.title?.trim()
      || (prompt?.trim() ? oneLine(prompt, 80) : uploads.length ? oneLine(uploads.map(u => u.name).join(', '), 80) : 'Continued session');
    const task = store.tx(() => {
      const t = store.insertTask({
        threadId: c.threadId, machine: c.machine, project: c.project, title, mode: c.mode,
        // The defaults are Claude's models and efforts: a GPT task takes only what it is given (else the account's default).
        model: gpt ? c.model ?? null : c.model ?? thread.taskModel ?? settings.machineDefaults[c.machine]?.model ?? settings.taskModel ?? this.#o.defaultModel ?? null,
        effort: gpt ? c.effort ?? null : c.effort ?? thread.taskEffort ?? settings.machineDefaults[c.machine]?.effort ?? settings.taskEffort ?? null, state: resting ? 'asleep' : online ? 'queued' : 'held',
        detail: resting ? 'send a message to continue this session' : online ? null : `waiting for the ${c.machine} to come online`,
        source: c.source, resumeSessionId: c.resumeSessionId, fork: c.fork, pendingPrompt: prompt,
        pendingAttachments: records.length ? records : null, parentTaskId: c.parentTaskId,
        importedFrom: c.imported?.from ?? null, importContext: c.imported?.context ?? null,
        ...(c.agent === 'codex' ? { agent: 'codex' as const } : {}),
        heldUntil: resting || online ? undefined : new Date(this.#now() + this.#o.heldTaskMs).toISOString(),
      });
      if (c.imported) {
        const stream = taskStream(t.id);
        store.appendEvent<TaskEventBody>(stream, { type: 'notice', text: c.imported.before });
        for (const m of c.imported.messages) {
          const sentAt = m.timestamp ? { sentAt: m.timestamp } : {};
          store.appendEvent<TaskEventBody>(stream, m.role === 'user'
            ? { type: 'user_message', text: m.text, source: 'user', imported: true, ...sentAt }
            : { type: 'assistant_text', text: m.text, imported: true, ...sentAt });
        }
        store.appendEvent<TaskEventBody>(stream, { type: 'notice', text: c.imported.after });
      }
      if (prompt !== undefined) {
        store.appendEvent<TaskEventBody>(taskStream(t.id), {
          type: 'user_message', text: prompt, source: c.source, ...(records.length ? { attachments: records } : {}),
        });
      }
      store.appendEvent<ThreadEventBody>(threadStream(c.threadId), {
        type: 'task_created', taskId: t.id, machine: c.machine, project: c.project, title, source: c.source,
      });
      store.audit('task_start', c.source, `${c.machine}/${c.project}: ${title}${c.mode === 'bypass' ? ' (bypass)' : ''}`, { machine: c.machine, taskId: t.id });
      return t;
    });
    this.#publishTask(task.id);
    if (resting) return this.info(task.id);
    if (online) this.#drain(c.machine);
    else this.#armHold(task);
    return this.info(task.id);
  }

  /** A message to the task: straight to the live process, or resume the session first. */
  async message(taskId: string, text: string, source: Source, uploadIds: string[] = []): Promise<TaskInfo> {
    // The files are copied before the task's lock is taken: a big copy must not hold up a stop, or a settle timer that
    // fires meanwhile (queued behind the lock, it would end the turn of this very message once it is sent).
    let records: AttachmentRecord[] = [];
    if (uploadIds.length) {
      const before = this.#checkMessage(this.#need(taskId));
      const { attachments } = this.#o;
      records = await attachments.saveTo(before.machine, before.project, attachments.resolve(before.threadId, uploadIds));
    }
    return this.#mutex.run(taskId, async () => {
      let task = this.#checkMessage(this.#need(taskId));
      const action = messageAction(task.state);
      if (action === 'send' && task.procMode !== null && task.procMode !== task.mode && (task.state === 'idle' || task.state === 'paused')) {
        await this.#endProcess(task, 'restart');
        task = this.#need(taskId);
      }
      this.#clearIdle(taskId);
      this.#o.store.tx(() => {
        this.#o.store.appendEvent<TaskEventBody>(taskStream(taskId), {
          type: 'user_message', text, source, ...(records.length ? { attachments: records } : {}),
        });
        this.#o.store.updateTask(taskId, { lastActivity: this.#nowIso() });
        // A message in a task is use of its thread: it goes to the top of the list.
        this.#o.store.touchThread(task.threadId);
      });
      const thread = this.#o.store.getThread(task.threadId);
      if (thread) this.#o.bus.publish({ kind: 'thread', thread });
      if (messageAction(task.state) === 'send') {
        await this.#sendUserText(taskId, text, records);
      } else {
        this.#o.store.updateTask(taskId, { pendingPrompt: text, pendingAttachments: records.length ? records : null });
        this.#transition(taskId, 'queued', null);
        this.#drain(task.machine);
      }
      return this.info(taskId);
    });
  }

  /** Refuses a message the task cannot take now: its thread is being deleted, it is starting, or its machine is offline. */
  #checkMessage(task: TaskRow): TaskRow {
    this.#refuseDeleting(task.threadId, task.id);
    if (messageAction(task.state) === 'refuse') {
      throw new ApiError(409, 'conflict', task.state === 'starting' ? 'the task is still starting; try again in a moment' : 'the task has not started yet');
    }
    if (!this.#o.machines.isOnline(task.machine)) throw new ApiError(409, 'offline', `the ${task.machine} is offline`);
    return task;
  }

  /** Interrupt, then end the process (the runner forces it after the grace time). A queued or held task just stops. */
  async stop(taskId: string, source: Source): Promise<TaskInfo> {
    return this.#mutex.run(taskId, async () => {
      const task = this.#need(taskId);
      if (task.state === 'queued' || task.state === 'held') {
        this.#clearHold(taskId);
        this.#o.store.audit('task_stop', source, task.title, { machine: task.machine, taskId });
        this.#transition(taskId, 'stopped', null);
        return this.info(taskId);
      }
      if (!isLive(task.state)) return this.info(taskId);
      const ch = this.#channels.get(taskId);
      if (!ch) throw new ApiError(409, 'conflict', 'the task is still starting; try again in a moment');
      if (!this.#o.machines.isOnline(task.machine)) {
        throw new ApiError(409, 'offline', `the ${task.machine} is offline; the task keeps running until it is back`);
      }
      this.#o.store.audit('task_stop', source, task.title, { machine: task.machine, taskId });
      this.#ending.set(taskId, { why: 'stop' });
      await ch.control({ subtype: 'interrupt' }, 5000).catch(() => {});
      try {
        await ch.kill(this.#stopGraceMs());
      } catch (e) {
        this.#ending.delete(taskId);
        throw apiError(e);
      }
      return this.info(taskId);
    });
  }

  /** Whether the task's process is alive on a machine that is offline now (it cannot be ended from here). */
  unreachable(taskId: string): boolean {
    const t = this.#need(taskId);
    return isLive(t.state) && !this.#o.machines.isOnline(t.machine);
  }

  /**
   * Ends whatever the task has running before its thread is deleted: a queued or held task just stops, a live process is
   * interrupted and ended. A task still starting is waited for until its process answers (at most waitMs).
   */
  async end(taskId: string, waitMs = 30_000): Promise<void> {
    await this.settle(taskId, waitMs);
    const t = this.#o.store.getTask(taskId);
    if (!t) return;
    if (t.state === 'queued' || t.state === 'held' || isLive(t.state)) await this.stop(taskId, 'user');
  }

  /** Waits while the task is starting and its process has not answered yet (409 conflict after waitMs). */
  async settle(taskId: string, waitMs = 30_000): Promise<void> {
    const deadline = this.#now() + waitMs;
    for (;;) {
      const t = this.#o.store.getTask(taskId);
      if (!t || t.state !== 'starting' || this.#channels.has(taskId)) return;
      if (this.#now() > deadline) throw new ApiError(409, 'conflict', `the task "${t.title}" is still starting; try again in a moment`);
      await new Promise(r => setTimeout(r, 100));
    }
  }

  /**
   * Deletes one task from its thread (its ⋯ menu): its transcript, approvals and command list go; Claude's session file
   * stays on the machine and the cost ledger keeps its turns. Refused with 409 conflict while it is starting, working or
   * waiting, unless stop is set: then it is stopped first (a task still starting is waited for, up to deleteWaitMs).
   * 409 offline when its process is on a machine that is offline; 409 deleting while it or its thread is being deleted.
   * The thread records a task_deleted event, so every client drops the task, and the router no longer lists it.
   */
  async delete(taskId: string, stop: boolean): Promise<void> {
    const { store } = this.#o;
    const task = this.#need(taskId);
    this.#refuseDeleting(task.threadId);
    if (this.#deletingTasks.has(taskId)) throw new ApiError(409, 'deleting', 'this task is already being deleted');
    if (!stop && (task.state === 'starting' || task.state === 'working' || task.state === 'waiting')) {
      throw new ApiError(409, 'conflict', 'the task is still running; stop it first, or delete it with stop');
    }
    if (this.unreachable(taskId)) {
      throw new ApiError(409, 'offline', `the ${task.machine} is offline and this task still has a process there; try again when it is back`);
    }
    this.#deletingTasks.add(taskId);
    try {
      // Queued and held tasks just stop; a live process (idle ones included) is interrupted and ended.
      await this.end(taskId, this.#o.deleteWaitMs ?? 30_000);
      const removed = store.tx(() => {
        const t = store.getTask(taskId);
        // Its thread was deleted meanwhile: nothing is left to remove.
        if (!t || !store.getThread(t.threadId)) return null;
        store.deleteTask(taskId);
        store.appendEvent<ThreadEventBody>(threadStream(t.threadId), { type: 'task_deleted', taskId, title: t.title });
        store.audit('task_delete', 'user', `${t.machine}/${t.project}: ${t.title}`, { machine: t.machine, taskId });
        return t;
      });
      if (!removed) return;
      // The process ended above; its exit (now or later) finds no task and cleans up its channel.
      this.#clearIdle(taskId);
      this.#clearSettle(taskId);
      this.#clearHold(taskId);
      this.#outstanding.delete(taskId);
      this.#recovering.delete(taskId);
      this.#compacting.delete(taskId);
      this.#subagents.delete(taskId);
      this.#jobs.delete(taskId);
      const thread = store.getThread(removed.threadId);
      if (thread) this.#o.bus.publish({ kind: 'thread', thread });
      this.#drain(removed.machine);
    } finally {
      this.#deletingTasks.delete(taskId);
    }
  }

  /** Recorded now; a live process is restarted in the new mode when the next message comes (never mid-turn). */
  async setMode(taskId: string, mode: TaskMode, source: Source): Promise<TaskInfo> {
    return this.#mutex.run(taskId, async () => {
      const task = this.#need(taskId);
      if (task.mode === mode) return this.info(taskId);
      this.#o.store.tx(() => {
        this.#o.store.updateTask(taskId, { mode });
        this.#o.store.appendEvent<TaskEventBody>(taskStream(taskId), { type: 'mode', mode, source });
        if (isLive(task.state) && task.procMode !== mode) {
          this.#o.store.appendEvent<TaskEventBody>(taskStream(taskId), {
            type: 'notice', text: `${mode === 'bypass' ? 'Bypass' : 'Auto'} mode applies from the next message; Claude restarts with it then.`,
          });
        }
        this.#o.store.audit(`mode_${mode}`, source, task.title, { machine: task.machine, taskId });
      });
      this.#publishTask(taskId);
      return this.info(taskId);
    });
  }

  /**
   * A live process switches at once (Claude's set_model control request; null = its default model); otherwise the model
   * is stored and the next process starts with it.
   */
  async setModel(taskId: string, model: string | null, source: Source): Promise<TaskInfo> {
    return this.#mutex.run(taskId, async () => {
      const task = this.#need(taskId);
      if (task.model === model) return this.info(taskId);
      const ch = this.#channels.get(taskId);
      const live = isLive(task.state) && ch !== undefined && !ch.exited;
      if (task.state === 'starting') throw new ApiError(409, 'conflict', 'the task is still starting; try again in a moment');
      if (live) {
        if (!this.#o.machines.isOnline(task.machine)) throw new ApiError(409, 'offline', `the ${task.machine} is offline`);
        try {
          await ch.control(model ? { subtype: 'set_model', model } : { subtype: 'set_model' }, 10_000);
        } catch (e) {
          throw e instanceof LinkError ? apiError(e) : new ApiError(409, 'conflict', `Claude did not change the model: ${(e as Error).message}`);
        }
      }
      this.#o.store.tx(() => {
        this.#o.store.updateTask(taskId, { model });
        // A live process: Claude's own echo ("Set model to …") is the notice.
        if (!live) {
          this.#o.store.appendEvent<TaskEventBody>(taskStream(taskId), {
            type: 'notice', text: `Model set to ${model ?? "Claude's default model"}; it applies when the task next starts.`,
          });
        }
        this.#o.store.audit('task_model', source, `${task.title}: ${model ?? 'default'}`, { machine: task.machine, taskId });
      });
      this.#publishTask(taskId);
      return this.info(taskId);
    });
  }

  /** Effort only applies when Claude starts, so it is stored for the task's next process (null = Claude's default). */
  async setEffort(taskId: string, effort: Effort | null, source: Source): Promise<TaskInfo> {
    return this.#mutex.run(taskId, async () => {
      const task = this.#need(taskId);
      if (task.effort === effort) return this.info(taskId);
      const live = isLive(task.state);
      const name = effort ?? "Claude's default";
      this.#o.store.tx(() => {
        this.#o.store.updateTask(taskId, { effort });
        this.#o.store.appendEvent<TaskEventBody>(taskStream(taskId), {
          type: 'notice', text: `Effort set to ${name}; it applies when the task next starts${live ? ' (this process keeps its effort)' : ''}.`,
        });
        this.#o.store.audit('task_effort', source, `${task.title}: ${effort ?? 'default'}`, { machine: task.machine, taskId });
      });
      this.#publishTask(taskId);
      return this.info(taskId);
    });
  }

  /** The user renames a task (its ⋯ menu). */
  rename(taskId: string, title: string): TaskInfo {
    this.#need(taskId);
    this.#o.store.updateTask(taskId, { title });
    this.#publishTask(taskId);
    return this.info(taskId);
  }

  /** Resume a resting task (asleep, stopped, interrupted, failed, expired), optionally with a message. */
  async resume(taskId: string, prompt: string | undefined, source: Source): Promise<TaskInfo> {
    if (prompt !== undefined) return this.message(taskId, prompt, source);
    return this.#mutex.run(taskId, async () => {
      const task = this.#need(taskId);
      this.#refuseDeleting(task.threadId, task.id);
      if (messageAction(task.state) !== 'resume') return this.info(taskId);
      if (!this.#o.machines.isOnline(task.machine)) throw new ApiError(409, 'offline', `the ${task.machine} is offline`);
      this.#transition(taskId, 'queued', null);
      this.#drain(task.machine);
      return this.info(taskId);
    });
  }

  /** "Retry with approval" on an auto_blocked event. */
  async retryBlocked(taskId: string, seq: number): Promise<TaskInfo> {
    this.#need(taskId);
    const event = this.#o.store.readEvents<TaskEventBody>(taskStream(taskId), seq - 1, 1)[0];
    if (!event || event.seq !== seq || event.body.type !== 'auto_blocked') {
      throw new ApiError(400, 'bad_request', 'that event is not a blocked action');
    }
    return this.message(taskId, retryPrompt(event.body.summary, this.#o.owner), 'user');
  }

  async decide(approvalId: string, d: Decision, source: Source): Promise<ApprovalInfo> {
    const row = await this.approvals.decide(approvalId, d, source);
    const task = this.#o.store.getTask(row.taskId);
    if (task?.state === 'waiting' && this.approvals.pendingCount(task.id) === 0) this.#transition(task.id, 'approvals_cleared', null);
    return this.approvals.info(row);
  }

  /**
   * A task wants to share a file outside its project (the share_file tool): an approval card like any permission
   * request, answered here instead of in Claude's process (its decision is never sent to Claude). Resolves true when
   * the user allows it; false when they deny it, or the task's process ends first. Waits at most waitMs (default 30 min).
   */
  async askToShare(taskId: string, what: { path: string; name?: string; size: number }, waitMs = 30 * 60_000, pollMs = 500): Promise<boolean> {
    return (await this.askUser(taskId, 'mcp__switchboard__share_file', { path: what.path, ...(what.name ? { name: what.name } : {}), size: what.size },
      'This file is outside the task\'s project, so it needs your OK to be shared.', waitMs, pollMs)).allowed;
  }

  /**
   * An approval card on the task for one of its Switchboard tools (share_file outside the project, start_task), answered
   * here: the decision never goes to Claude's process. Resolves true when the user allows it; false when they deny it,
   * the task's process ends first, or waitMs passes (the card is then cancelled). note: what the user typed with a No.
   */
  async askUser(
    taskId: string, toolName: string, input: Record<string, unknown>, reason: string, waitMs = 30 * 60_000, pollMs = 500,
  ): Promise<{ allowed: boolean; note: string | null }> {
    const task = this.#need(taskId);
    const prefix = toolName.replace(/^mcp__switchboard__/, '').replace(/_/g, '-');
    const row = this.approvals.open(task, `${prefix}-${randomUUID()}`, {
      subtype: 'can_use_tool', toolName, toolUseId: null, description: null, suggestions: null, input, decisionReason: reason,
      agentId: null,
    });
    if (!row) return { allowed: false, note: null };
    this.#o.store.updateApproval(row.id, { sent: true });
    this.#transition(taskId, 'approval_opened', null);
    this.approvals.announce(row, this.#o.store.getTask(taskId) ?? task);
    const until = Date.now() + waitMs;
    for (;;) {
      const now = this.#o.store.getApproval(row.id);
      if (!now || now.state !== 'pending') return { allowed: now?.state === 'allowed', note: now?.note ?? null };
      if (Date.now() >= until) {
        this.approvals.cancel(taskId, row.requestId);
        const t = this.#o.store.getTask(taskId);
        if (t?.state === 'waiting' && this.approvals.pendingCount(taskId) === 0) this.#transition(taskId, 'approvals_cleared', null);
        return { allowed: false, note: null };
      }
      await new Promise(r => setTimeout(r, pollMs));
    }
  }

  /** After a (re)start: reattach to every live process, re-arm timers. Call before machines.start(). */
  recover(): void {
    const { store } = this.#o;
    for (const t of store.listTasks({ states: ['starting', 'working', 'waiting', 'idle', 'paused'] })) {
      if (!t.procId) {
        this.#transition(t.id, 'failed', 'the coordinator restarted while the task was starting');
        continue;
      }
      if (t.state === 'starting') this.#recovering.add(t.id);
      if (t.state === 'working' || t.state === 'waiting') this.#outstanding.set(t.id, 1);
      this.#openChannel(t);
      if (t.state === 'idle' || t.state === 'paused') this.#armIdle(t.id);
    }
    for (const t of store.listTasks({ states: ['held'] })) this.#armHold(t);
    this.approvals.rearm();
  }

  shutdown(): void {
    this.#stopped = true;
    for (const t of [...this.#idleTimers.values(), ...this.#holdTimers.values(), ...this.#settleTimers.values()]) clearTimeout(t);
    this.#idleTimers.clear();
    this.#holdTimers.clear();
    this.#settleTimers.clear();
    for (const ch of this.#channels.values()) ch.close();
    this.#channels.clear();
    this.approvals.stop();
  }

  // ---- scheduling and starting ----

  /** Starts queued and held tasks while the machine has free running slots. */
  #drain(machine: string): void {
    if (this.#stopped || !this.#o.machines.isOnline(machine)) return;
    const { store } = this.#o;
    let free = this.#o.maxTasksPerMachine - store.listTasks({ machine, states: ['starting', 'working', 'waiting'] }).length;
    for (const t of store.listTasks({ machine, states: ['queued', 'held'] })) {
      if (this.#deleting.has(t.threadId) || this.#deletingTasks.has(t.id)) continue;
      if (free > 0) {
        free--;
        this.#start(t.id);
      } else {
        this.#transition(t.id, 'queued', `waiting for a slot on the ${machine}`);
      }
    }
  }

  #start(taskId: string): void {
    this.#clearHold(taskId);
    if (!this.#transition(taskId, 'spawned', null)) return;
    this.#spawn(taskId).catch(e => this.#startFailed(taskId, e));
  }

  async #spawn(taskId: string): Promise<void> {
    const task = this.#need(taskId);
    const link = this.#o.machines.link(task.machine);
    const resumeSessionId = task.sessionId ?? task.resumeSessionId ?? undefined;
    const fork = task.sessionId === null && task.fork;
    // Each process gets its own token for the task MCP server (only its hash is kept); a runner without the task-mcp
    // feature would refuse the field, so it gets none and the task runs without the rename tools.
    if (task.agent === 'codex' && !link.features().includes('agents')) {
      throw new Error(`the ${task.machine} runs an older Switchboard that cannot run GPT tasks: update it there first`);
    }
    const mcpUrl = link.features().includes('task-mcp') ? (this.mcpUrl?.(task.machine) ?? null) : null;
    const token = mcpUrl ? randomBytes(32).toString('hex') : null;
    this.#o.store.updateTask(taskId, { tokenHash: token ? hashToken(token) : null });
    const res = await link.request<SpawnResult>({
      op: 'spawn', kind: 'task', project: task.project, mode: task.mode,
      ...(resumeSessionId ? { resumeSessionId } : {}), ...(fork ? { fork: true } : {}), ...(task.model ? { model: task.model } : {}),
      ...(task.effort ? { effort: task.effort } : {}), ...(mcpUrl && token ? { mcp: { url: mcpUrl, token } } : {}),
      ...(task.agent === 'codex' ? { agent: 'codex' as const } : {}),
    });
    if (!this.#o.store.getTask(taskId)) {
      // Its thread was deleted while the runner started Claude: nothing follows this process, so it is ended now.
      await link.request({ op: 'kill', procId: res.procId, graceMs: this.#stopGraceMs() })
        .catch(e => this.#log(`task ${taskId}: could not end the process of a deleted task: ${(e as Error).message}`));
      return;
    }
    const started = this.#o.store.updateTask(taskId, {
      procId: res.procId, sessionId: res.sessionId, procMode: task.mode, procLastSeq: 0, procCost: 0, lastActivity: this.#nowIso(),
    });
    this.#publishTask(taskId);
    const ch = this.#openChannel(started);
    await ch.attach();
    await ch.control({ subtype: 'initialize' }, this.#o.initTimeoutMs ?? 90_000);
    await this.#finishStart(taskId);
  }

  /** The process is up: send the pending prompt, or go idle if there is none. */
  async #finishStart(taskId: string): Promise<void> {
    this.#recovering.delete(taskId);
    const task = this.#need(taskId);
    if (task.state !== 'starting') return;
    const prompt = task.pendingPrompt;
    if (prompt === null) {
      this.#transition(taskId, 'ready', null);
      this.#armIdle(taskId);
      return;
    }
    const records = task.pendingAttachments ?? [];
    this.#o.store.updateTask(taskId, { pendingPrompt: null, pendingAttachments: null });
    try {
      await this.#sendUserText(taskId, prompt, records);
    } catch (e) {
      this.#o.store.updateTask(taskId, { pendingPrompt: prompt, pendingAttachments: records.length ? records : null });
      throw e;
    }
  }

  #startFailed(taskId: string, e: unknown): void {
    try {
      const task = this.#o.store.getTask(taskId);
      if (!task || task.state !== 'starting') return;
      const detail = `${task.agent === 'codex' ? 'GPT (Codex)' : 'Claude'} did not start: ${e instanceof Error ? e.message : String(e)}`;
      const ch = this.#channels.get(taskId);
      if (ch && !ch.exited) {
        this.#ending.set(taskId, { why: 'fail', detail });
        ch.kill(this.#stopGraceMs()).catch(() => {});
        return;
      }
      this.#transition(taskId, 'failed', detail);
      this.#drain(task.machine);
    } catch (err) {
      this.#log(`start failure handling failed: ${(err as Error).message}`);
    }
  }

  /** Sends a message to Claude: the text with the attachments' note, and the inline files as blocks before it. */
  async #sendUserText(taskId: string, text: string, records: AttachmentRecord[] = []): Promise<void> {
    const ch = this.#channels.get(taskId);
    if (!ch) throw new ApiError(409, 'offline', 'the task has no running process');
    const { attachments } = this.#o;
    // An imported Codex session's history goes before the first message only (it is cleared once that is sent).
    const context = this.#o.store.getTask(taskId)?.importContext ?? null;
    const body = withNote(text, taskNote(records));
    const line = userLine(context ? `${context}\n\n${body}` : body, attachments.blocks(records));
    // This message gets a turn (and a result) of its own; the settle timer would wrongly end it.
    this.#clearSettle(taskId);
    this.#outstanding.set(taskId, (this.#outstanding.get(taskId) ?? 0) + 1);
    // A new message: the subagents that ended in earlier turns leave the task view.
    const kept = withoutEnded(this.#subagents.get(taskId) ?? []);
    if (kept) this.#subagents.set(taskId, kept);
    this.#transition(taskId, 'turn_started', null);
    if (kept) this.#publishTask(taskId);
    try {
      await ch.send(line);
    } catch (e) {
      const left = Math.max(0, (this.#outstanding.get(taskId) ?? 1) - 1);
      this.#outstanding.set(taskId, left);
      if (left === 0) this.#transition(taskId, 'undelivered', 'the message could not be delivered');
      throw apiError(e);
    }
    if (records.length) attachments.markSent(records);
    if (context) this.#o.store.updateTask(taskId, { importContext: null });
  }

  async #endProcess(task: TaskRow, why: 'idle' | 'restart'): Promise<void> {
    const ch = this.#channels.get(task.id);
    if (!ch) return;
    this.#ending.set(task.id, { why });
    try {
      await ch.kill(this.#stopGraceMs());
    } catch (e) {
      this.#ending.delete(task.id);
      throw apiError(e);
    }
  }

  // ---- following a process ----

  #openChannel(task: TaskRow): ProcChannel {
    this.#channels.get(task.id)?.close();
    const ch = new ProcChannel(this.#o.machines.link(task.machine), task.procId!, task.procLastSeq);
    this.#channels.set(task.id, ch);
    ch.on('line', (seq, line) => this.#onLine(task.id, seq, line));
    ch.on('exit', (e, lost) => this.#onExit(task.id, e.code, e.signal, e.stderrTail, lost));
    ch.on('attached', () => {
      this.approvals.resendUnsent(task.id).catch(() => {});
      if (this.#recovering.has(task.id)) this.#finishStart(task.id).catch(e => this.#startFailed(task.id, e));
    });
    return ch;
  }

  #onLine(taskId: string, seq: number, line: string): void {
    try {
      const parsed = parseLine(line);
      const { store, bus } = this.#o;
      if (parsed.kind === 'text_delta') {
        const task = store.getTask(taskId);
        if (task) bus.publish({ kind: 'task_delta', taskId, threadId: task.threadId, text: parsed.text });
        return;
      }
      const after: After = [];
      let changed = false;
      store.tx(() => {
        const task = store.getTask(taskId);
        if (!task) return;
        for (const e of toTaskEvents(parsed)) store.appendEvent<TaskEventBody>(taskStream(taskId), e);
        const patch: TaskPatch = { procLastSeq: seq, lastActivity: this.#nowIso() };
        changed = this.#applyLine(task, parsed, patch, after);
        store.updateTask(taskId, patch);
      });
      for (const f of after) f();
      if (changed) this.#publishTask(taskId);
    } catch (e) {
      this.#log(`task ${taskId}: could not handle line ${seq}: ${(e as Error).message}`);
    }
  }

  /** The task-level effects of one line, inside its transaction. Returns whether the task card changed. */
  #applyLine(task: TaskRow, line: ClaudeLine, patch: TaskPatch, after: After): boolean {
    switch (line.kind) {
      case 'init': {
        // Every turn opens with init: a message still counted after the last result has its turn now.
        this.#clearSettle(task.id);
        // Init's names stand in for the command list until commands_changed brings the full one.
        const commands = line.slashCommands !== null && recordTaskCommands(this.#o.store, task, fromNames(line.slashCommands), 'init');
        if (!line.sessionId || line.sessionId === task.sessionId) return commands;
        patch.sessionId = line.sessionId;
        return true;
      }
      case 'commands':
        return recordTaskCommands(this.#o.store, task, line.commands, 'changed');
      case 'background': {
        const jobs = applyJobs(this.#jobs.get(task.id) ?? [], line.event);
        if (jobs) after.push(() => { if (jobs.length) this.#jobs.set(task.id, jobs); else this.#jobs.delete(task.id); });
        const change = applyBackground(this.#subagents.get(task.id) ?? [], line.event, this.#nowIso());
        if (!change) return jobs !== null;
        if (change.ended) this.#o.store.appendEvent<TaskEventBody>(taskStream(task.id), { type: 'notice', text: endedNotice(change.ended) });
        after.push(() => this.#subagents.set(task.id, change.list));
        return true;
      }
      case 'status': {
        // /compact: "Compacting…" while Claude says so, "Compacted" when its next status says it is done.
        const compacting = line.status === 'compacting';
        if (compacting === this.#compacting.has(task.id)) return false;
        if (compacting) this.#compacting.add(task.id);
        else this.#compacting.delete(task.id);
        this.#o.store.appendEvent<TaskEventBody>(taskStream(task.id), { type: 'notice', text: compacting ? 'Compacting…' : 'Compacted' });
        return false;
      }
      case 'assistant': {
        this.#clearSettle(task.id);
        const began = this.#selfStarted(task, after);
        const tool = line.blocks.findLast(b => b.type === 'tool_use');
        if (tool?.type !== 'tool_use') return began;
        patch.lastAction = summarizeTool(tool.name, tool.input);
        return true;
      }
      case 'rate_limit': {
        after.push(() => this.#o.usage.update(task.machine, line.info));
        const until = limitHit(line.info);
        if (!until) return false;
        patch.pausedUntil = until;
        this.#transitionIn(task, 'rate_limited', `usage limit reached; it resets at ${until}`, after);
        return true;
      }
      case 'can_use_tool': {
        // Switchboard's own task tools never need Claude Code's permission: start_task and share_file outside the project
        // ask on their own card. A runner from before a tool was added does not allow it up front, so it is allowed here.
        if (TASK_MCP_TOOLS.includes(line.request.toolName)) {
          const reply = allowLine(line.requestId, line.request.input);
          after.push(() => { this.#channels.get(task.id)?.send(reply).catch(() => {}); });
          return false;
        }
        const agent = line.request.agentId ? this.#subagents.get(task.id)?.find(s => s.id === line.request.agentId) : undefined;
        const row = this.approvals.open(task, line.requestId, line.request, agent?.description ?? null);
        if (!row) return false;
        this.#transitionIn(task, 'approval_opened', null, after);
        after.push(() => this.approvals.announce(row, this.#o.store.getTask(task.id) ?? task));
        return true;
      }
      case 'control_cancel': {
        const row = this.approvals.cancel(task.id, line.requestId);
        if (!row) return false;
        after.push(() => this.#o.bus.publish({ kind: 'approval', approval: this.approvals.info(row) }));
        if (this.approvals.pendingCount(task.id) === 0) this.#transitionIn(this.#o.store.getTask(task.id)!, 'approvals_cleared', null, after);
        return true;
      }
      case 'result':
        this.#applyResult(task, line, patch, after);
        return true;
      default:
        return false;
    }
  }

  #applyResult(task: TaskRow, r: Extract<ClaudeLine, { kind: 'result' }>, patch: TaskPatch, after: After): void {
    const { store } = this.#o;
    // A /compact that ends with its turn, without a status line saying it is done, still reads "Compacted".
    if (this.#compacting.delete(task.id)) store.appendEvent<TaskEventBody>(taskStream(task.id), { type: 'notice', text: 'Compacted' });
    const total = r.totalCostUsd ?? task.procCost;
    const turnCost = Math.max(0, total - task.procCost);
    patch.procCost = total;
    patch.costUsd = Math.round((task.costUsd + turnCost) * 1e6) / 1e6;
    store.appendEvent<TaskEventBody>(taskStream(task.id), {
      type: 'turn_done', result: clip(r.result), isError: r.isError, costUsd: Math.round(turnCost * 1e6) / 1e6, durationMs: r.durationMs,
    });
    store.recordTurnCost(task.id, Math.round(turnCost * 1e6) / 1e6);
    for (const d of r.denials) {
      store.appendEvent<TaskEventBody>(taskStream(task.id), {
        type: 'auto_blocked', toolName: d.toolName, toolUseId: d.toolUseId, summary: summarizeTool(d.toolName, d.input), input: clipInput(d.input),
      });
    }
    const summary = oneLine(r.result, 200) || (r.isError ? 'The turn ended with an error' : 'Done');
    patch.lastAction = summary;
    if (r.isError && looksLikeLoginError(r.result)) after.push(() => this.#o.machines.markNeedsLogin(task.machine));
    const left = Math.max(0, (this.#outstanding.get(task.id) ?? 1) - 1);
    this.#outstanding.set(task.id, left);
    // The coordinator is ending the process: no idle.
    if (this.#ending.has(task.id)) return;
    // Messages still counted: Claude starts their turn at once (init within milliseconds), or it folded them into this
    // one. Idle unless a turn starts before the settle timer fires.
    if (left > 0) {
      after.push(() => this.#armSettle(task.id));
      return;
    }
    const fresh = store.getTask(task.id)!;
    if (this.#transitionIn(fresh, 'turn_done', fresh.state === 'paused' ? fresh.detail : summary, after)) {
      after.push(() => {
        this.#armIdle(task.id);
        this.#drain(task.machine);
      });
    }
  }

  /**
   * Claude writes while the task is idle: a turn it started on its own (a background task finished). Working until
   * that turn's result, which brings idle back with its summary. Not on init: whether control requests such as
   * set_model send one on an idle process is unprobed, and working with no result coming would stick.
   */
  #selfStarted(task: TaskRow, after: After): boolean {
    if (task.state !== 'idle' || this.#ending.has(task.id)) return false;
    if (!this.#transitionIn(task, 'turn_started', null, after)) return false;
    this.#outstanding.set(task.id, 1);
    after.push(() => this.#clearIdle(task.id));
    return true;
  }

  #onExit(taskId: string, code: number | null, signal: string | null, stderrTail: string, lost: boolean): void {
    try {
      this.#channels.get(taskId)?.close();
      this.#channels.delete(taskId);
      this.#clearIdle(taskId);
      this.#clearSettle(taskId);
      this.#outstanding.delete(taskId);
      this.#recovering.delete(taskId);
      this.#compacting.delete(taskId);
      this.#subagents.delete(taskId);
      this.#jobs.delete(taskId);
      const ending = this.#ending.get(taskId);
      this.#ending.delete(taskId);
      const task = this.#o.store.getTask(taskId);
      if (!task) return;
      let trigger: TaskTrigger;
      let detail: string | null = null;
      if (ending?.why === 'stop') trigger = 'stopped';
      else if (ending?.why === 'idle' || ending?.why === 'restart') trigger = 'ended';
      else if (ending?.why === 'fail') { trigger = 'failed'; detail = ending.detail; }
      else if (lost) { trigger = 'lost'; detail = `the ${task.machine} runner lost the process (it restarted, or the machine rebooted)`; }
      else if (code === 0) trigger = 'ended';
      else if (code === null) { trigger = 'lost'; detail = `Claude was killed${signal ? ` (${signal})` : ''}`; }
      else {
        trigger = 'failed';
        const tail = stderrTail.trim().split('\n').slice(-5).join('\n');
        detail = `Claude exited with code ${code}${tail ? `: ${clip(tail, 500)}` : ''}`;
        // A model this machine's account cannot use, set as the machine's default: say where it came from.
        const fromDefault = task.model !== null && readSettings(this.#o.store).machineDefaults[task.machine]?.model === task.model;
        if (fromDefault && /model/i.test(tail)) detail += ` (the model is the ${task.machine}'s default in Settings; its account or plan may not offer it)`;
      }
      const after: After = [];
      this.#o.store.tx(() => {
        for (const row of this.approvals.cancelAll(taskId)) {
          after.push(() => this.#o.bus.publish({ kind: 'approval', approval: this.approvals.info(row) }));
        }
        this.#transitionIn(this.#o.store.getTask(taskId)!, trigger, detail, after);
      });
      for (const f of after) f();
      this.#publishTask(taskId);
      this.#drain(task.machine);
    } catch (e) {
      this.#log(`task ${taskId}: could not handle its exit: ${(e as Error).message}`);
    }
  }

  // ---- states ----

  #transition(taskId: string, trigger: TaskTrigger, detail: string | null): boolean {
    const before = this.#o.store.getTask(taskId);
    if (!before) return false;
    const after: After = [];
    const applied = this.#o.store.tx(() => this.#transitionIn(before, trigger, detail, after));
    for (const f of after) f();
    const now = this.#o.store.getTask(taskId)!;
    if (applied && (now.state !== before.state || now.detail !== before.detail)) this.#publishTask(taskId);
    return applied;
  }

  /** Applies a trigger inside a transaction: state, events, thread line; effects (outcome, push) go to `after`. */
  #transitionIn(task: TaskRow, trigger: TaskTrigger, detail: string | null, after: After): boolean {
    const next = nextState(task.state, trigger);
    if (next === null) return false;
    if (next === task.state && detail === task.detail) return true;
    const patch: TaskPatch = { state: next, detail };
    if (next !== 'paused') patch.pausedUntil = null;
    if (next !== 'held') patch.heldUntil = null;
    this.#o.store.updateTask(task.id, patch);
    if (next !== task.state) {
      this.#o.store.appendEvent<TaskEventBody>(taskStream(task.id), { type: 'state', state: next, detail });
      if (threadWorthy(next)) {
        this.#o.store.appendEvent<ThreadEventBody>(threadStream(task.threadId), { type: 'task_state', taskId: task.id, state: next, detail });
      }
      // A task that needs the user brings its thread back from the archive.
      if (next === 'waiting' && this.#o.store.getThread(task.threadId)?.archivedAt) {
        this.#o.store.patchThread(task.threadId, { archivedAt: null, unarchivedAt: this.#nowIso() });
        after.push(() => {
          const thread = this.#o.store.getThread(task.threadId);
          if (thread) this.#o.bus.publish({ kind: 'thread', thread });
        });
      }
      if (!QUIET.includes(trigger)) after.push(() => this.#effects(task.id, next, detail));
    }
    return true;
  }

  /** Tells the router (bus outcome) and the user's phone (push) about a state worth knowing. */
  #effects(taskId: string, state: TaskState, detail: string | null): void {
    try {
      const task = this.#o.store.getTask(taskId);
      // A task being deleted tells nobody that it stopped.
      if (!task || this.#deletingTasks.has(taskId)) return;
      const outcome = OUTCOMES[state];
      if (outcome) this.#o.bus.outcome({ kind: outcome, task: this.#o.store.taskInfo(task), summary: detail ?? '' });
      const push = PUSHES[state];
      if (push) {
        void this.#o.notifier.notify({
          kind: push, title: `${task.machine.toUpperCase()} · ${task.title}`, body: detail ?? state, url: `/tasks/${task.id}`, tag: `task-${task.id}`,
        });
      }
    } catch (e) {
      this.#log(`task ${taskId}: ${(e as Error).message}`);
    }
  }

  // ---- timers ----

  #armIdle(taskId: string): void {
    this.#clearIdle(taskId);
    if (this.#stopped) return;
    this.#idleTimers.set(taskId, setTimeout(() => {
      this.#idleTimers.delete(taskId);
      this.#mutex.run(taskId, async () => {
        const task = this.#o.store.getTask(taskId);
        if (!task || (task.state !== 'idle' && task.state !== 'paused')) return;
        // Background subagents or jobs still at work: ending the process would end them. Claude starts a turn when they finish.
        if (runningCount(this.#subagents.get(taskId)) > 0 || (this.#jobs.get(taskId)?.length ?? 0) > 0) {
          this.#armIdle(taskId);
          return;
        }
        await this.#endProcess(task, 'idle');
      }).catch(() => {});
    }, this.#o.idleStopMs));
  }

  #clearIdle(taskId: string): void {
    const t = this.#idleTimers.get(taskId);
    if (t) clearTimeout(t);
    this.#idleTimers.delete(taskId);
  }

  /** A result left messages counted and no turn has started since: Claude folded them in, so the turn is done. */
  #armSettle(taskId: string): void {
    this.#clearSettle(taskId);
    if (this.#stopped) return;
    this.#settleTimers.set(taskId, setTimeout(() => {
      this.#settleTimers.delete(taskId);
      this.#mutex.run(taskId, async () => {
        const task = this.#o.store.getTask(taskId);
        if (!task || task.state !== 'working' || this.#ending.has(taskId) || !this.#channels.has(taskId)) return;
        this.#outstanding.set(taskId, 0);
        // lastAction is the last result's summary: any line that would change it starts a turn and clears this timer.
        if (this.#transition(taskId, 'turn_done', task.lastAction)) {
          this.#armIdle(taskId);
          this.#drain(task.machine);
        }
      }).catch(e => this.#log(`task ${taskId}: ${(e as Error).message}`));
    }, this.#o.turnSettleMs ?? 3000));
  }

  #clearSettle(taskId: string): void {
    const t = this.#settleTimers.get(taskId);
    if (t) clearTimeout(t);
    this.#settleTimers.delete(taskId);
  }

  #armHold(task: TaskRow): void {
    this.#clearHold(task.id);
    if (this.#stopped || !task.heldUntil) return;
    this.#holdTimers.set(task.id, setTimeout(() => {
      this.#holdTimers.delete(task.id);
      try {
        const t = this.#o.store.getTask(task.id);
        if (t?.state === 'held') this.#transition(task.id, 'expired', `the ${t.machine} did not come back in time`);
      } catch {
        // The store was closed during shutdown.
      }
    }, Math.max(0, Date.parse(task.heldUntil) - this.#now())));
  }

  #clearHold(taskId: string): void {
    const t = this.#holdTimers.get(taskId);
    if (t) clearTimeout(t);
    this.#holdTimers.delete(taskId);
  }

  // ---- helpers ----

  #need(taskId: string): TaskRow {
    const t = this.#o.store.getTask(taskId);
    if (!t) throw new ApiError(404, 'not_found', 'there is no such task');
    return t;
  }

  #publishTask(taskId: string): void {
    try {
      const t = this.#o.store.getTask(taskId);
      if (t) this.#o.bus.publish({ kind: 'task', task: this.withSubagents(this.#o.store.taskInfo(t)) });
    } catch {
      // The store was closed during shutdown.
    }
  }

  #now(): number {
    return (this.#o.now ?? Date.now)();
  }

  #nowIso(): string {
    return new Date(this.#now()).toISOString();
  }

  #stopGraceMs(): number {
    return this.#o.stopGraceMs ?? 10_000;
  }

  #log(message: string): void {
    (this.#o.log ?? (() => {}))(message);
  }
}
