import type {
  Agent, BulkSkipReason, BulkThreadAction, BulkThreadsResult, GroupInfo, MessageResult, ThreadEventBody, ThreadInfo, ThreadStarter, UploadInfo,
} from '@switchboard/protocol';
import type { Bus } from './bus.ts';
import { oneLine } from './claude/events.ts';
import { ApiError } from './errors.ts';
import type { Machines } from './machines/registry.ts';
import { parseMessage, type ParsedMessage } from './router/prefix.ts';
import type { RouterService } from './router/service.ts';
import { readSettings } from './push.ts';
import { threadStream, type Store, type TaskRow, type ThreadPatch } from './store/store.ts';
import type { TaskService } from './tasks/service.ts';
import { DEFAULT_OWNER, type Owner } from './owner.ts';
import type { ThreadNamer } from './titles.ts';
import type { Attachments } from './uploads/service.ts';

export interface ThreadServiceOptions {
  store: Store;
  bus: Bus;
  machines: Machines;
  tasks: TaskService;
  routers: RouterService;
  attachments: Attachments;
  /** Names a thread from its first message in the background (none: it keeps the first-message title). */
  namer?: ThreadNamer;
  /** How long a delete waits for a task still starting (default 30 s). */
  deleteWaitMs?: number;
  /** Who the router works for (default "the user"). */
  owner?: Owner;
  now?: () => number;
}

/** What PATCH /api/threads/:id may change. */
export interface ThreadChanges extends Omit<ThreadPatch, 'archivedAt' | 'unarchivedAt'> { archived?: boolean }

export const NEW_THREAD_TITLE = 'New thread';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The refusals of delete() a bulk delete reports as skips (conflict: busy, or a task still starting after the wait). */
const SKIP_REASONS: Partial<Record<string, BulkSkipReason>> = {
  conflict: 'busy', offline: 'offline', not_found: 'not_found', deleting: 'deleting',
};

/** The user's messages in a thread: `@pc` / `@mac` straight to a task, everything else to the thread's router. */
export class ThreadService {
  readonly #o: ThreadServiceOptions;

  constructor(o: ThreadServiceOptions) {
    this.#o = o;
  }

  /**
   * A new thread, or with reuseEmpty the newest untitled thread with no messages and no tasks when there is one (renamed
   * to `title` if one is given). Every client hears of it as a live `thread` message. startedBy script: a REST call made
   * it without the web app's client header (it is listed apart, and only reuses an empty thread a script made).
   */
  create(title: string | undefined, reuseEmpty = false, startedBy: ThreadStarter = 'user'): { thread: ThreadInfo; created: boolean } {
    const { store } = this.#o;
    const empty = reuseEmpty ? store.emptyThread(NEW_THREAD_TITLE, startedBy) : null;
    if (empty) {
      if (title !== undefined && title !== empty.title) store.patchThread(empty.id, { title });
      return { thread: this.#publish(empty.id), created: false };
    }
    return { thread: this.#publish(store.createThread(title ?? NEW_THREAD_TITLE, startedBy).id), created: true };
  }

  /** The user renames a thread (the ⋯ menu); every client hears of it as a live `thread` message. */
  rename(threadId: string, title: string): ThreadInfo {
    return this.patch(threadId, { title });
  }

  /**
   * Changes the thread's title, pin, group, archive or task defaults. updatedAt stays, so the list does not reorder.
   * archived: true keeps the time of an earlier archive; archiving never stops anything. Unarchiving records the time,
   * so auto-archive leaves the thread for another autoArchiveDays.
   * workStatus is the user's own word on the work (active, parked or done) and stops or starts nothing. A parked
   * thread always has a next step: parking needs one, and it and the day to look again go when the thread is active
   * or done again. 400 for a parked thread without a next step, or a next step or day on a thread that is not parked.
   */
  patch(threadId: string, body: ThreadChanges): ThreadInfo {
    const { store } = this.#o;
    const thread = this.#need(threadId);
    const { archived, ...rest } = body;
    const patch: ThreadPatch = { ...rest };
    if (archived === true) patch.archivedAt = thread.archivedAt ?? this.#nowIso();
    if (archived === false) {
      patch.archivedAt = null;
      if (thread.archivedAt) patch.unarchivedAt = this.#nowIso();
    }
    const status = patch.workStatus ?? thread.workStatus;
    if (status === 'parked') {
      if ((patch.nextStep ?? thread.nextStep) === null) throw new ApiError(400, 'bad_request', 'parking a thread needs its next step (nextStep)');
    } else {
      if (patch.nextStep !== undefined || (patch.reviewOn ?? null) !== null) {
        throw new ApiError(400, 'bad_request', 'nextStep and reviewOn are only for a parked thread (workStatus: "parked")');
      }
      if (thread.workStatus === 'parked') { patch.nextStep = null; patch.reviewOn = null; }
    }
    // A thread that changes list (a group, the pinned section) has no place in the new one: it comes first there.
    if ((patch.group !== undefined && patch.group !== thread.group) || (patch.pinned !== undefined && patch.pinned !== thread.pinned)) patch.position = null;
    store.patchThread(threadId, patch);
    if (typeof patch.group === 'string') this.#publishGroups();
    return this.#publish(threadId);
  }

  /** Renames a group on every thread in it (to null ungroups them and deletes it); answers the threads it changed. */
  renameGroup(from: string, to: string | null): ThreadInfo[] {
    const changed = this.#o.store.renameGroup(from, to).map(id => this.#publish(id));
    this.#publishGroups();
    return changed;
  }

  /** The user's groups in order. */
  groups(): GroupInfo[] {
    return this.#o.store.listGroups();
  }

  /** Makes a group (nothing happens when it exists); answers the groups. Every client gets a live `groups`. */
  createGroup(name: string): GroupInfo[] {
    this.#o.store.createGroup(name);
    return this.#publishGroups();
  }

  /** Deletes a group: its threads stay, ungrouped. Answers the threads it changed. */
  deleteGroup(name: string): ThreadInfo[] {
    return this.renameGroup(name, null);
  }

  /** The named groups go first, in this order. */
  orderGroups(names: readonly string[]): GroupInfo[] {
    this.#o.store.orderGroups(names);
    return this.#publishGroups();
  }

  /** Puts threads in this order within their list (positions 1, 2, 3…); answers the threads it changed. */
  orderThreads(ids: readonly string[]): ThreadInfo[] {
    return this.#o.store.orderThreads(ids).map(id => this.#publish(id));
  }

  /**
   * Deletes a thread with its tasks, their events and approvals. Refused (409) while a task is starting, working or
   * waiting, or the router is busy, unless stop is set: then they are stopped first. Idle processes are always ended.
   * Claude's own session files on the machines stay. Every client gets a live `thread_deleted`.
   */
  async delete(threadId: string, stop: boolean): Promise<void> {
    const { store, bus, tasks, routers, attachments } = this.#o;
    const thread = this.#need(threadId);
    if (tasks.isDeleting(threadId)) throw new ApiError(409, 'deleting', 'this thread is already being deleted');
    const all = store.listTasks({ threadId });
    const busy = all.filter(t => t.state === 'starting' || t.state === 'working' || t.state === 'waiting');
    const routerBusy = thread.routerState === 'starting' || thread.routerState === 'working';
    if (!stop && (busy.length > 0 || routerBusy)) {
      const what = [busy.length > 0 ? `${busy.length} running task${busy.length === 1 ? '' : 's'}` : '', routerBusy ? 'a busy router' : '']
        .filter(Boolean).join(' and ');
      throw new ApiError(409, 'conflict', `the thread has ${what}; stop ${busy.length + (routerBusy ? 1 : 0) === 1 ? 'it' : 'them'} first, or delete with stop`);
    }
    this.#needReachable(threadId);
    tasks.beginDelete(threadId);
    let routerRemoved = false;
    let deleted = false;
    try {
      // The checks that can fail come before the router is touched: tasks still starting answer, every machine is online.
      const waitMs = this.#o.deleteWaitMs ?? 30_000;
      for (const t of store.listTasks({ threadId, states: ['starting'] })) await tasks.settle(t.id, waitMs);
      this.#needReachable(threadId);
      routerRemoved = true;
      // Listed again after the waits above (nothing new can be created in the thread while it is being deleted).
      const final = store.listTasks({ threadId });
      // The router and the tasks end together: each live claude takes a second or two to exit once its stdin closes,
      // so one after another a thread with a router and two idle tasks took over six seconds. All of them are waited
      // for; the first failure then fails the delete (and the router is restored below).
      const ends = await Promise.allSettled([routers.remove(threadId), ...final.map(t => tasks.end(t.id, waitMs))]);
      const failed = ends.find(r => r.status === 'rejected');
      if (failed) throw failed.reason;
      const uploads = store.threadUploads(threadId);
      store.tx(() => {
        store.deleteThread(threadId);
        store.audit('thread_delete', 'user', `${thread.title} (${final.length} task${final.length === 1 ? '' : 's'})`);
      });
      deleted = true;
      bus.publish({ kind: 'thread_deleted', threadId });
      // The rows went with the thread; this removes their files (best effort: it logs what it cannot delete).
      attachments.remove(uploads);
    } finally {
      // A delete that failed part way leaves the thread as it was: its router takes messages again.
      if (routerRemoved) {
        if (deleted) routers.forget(threadId);
        else routers.restore(threadId);
      }
      tasks.endDelete(threadId);
    }
  }

  /**
   * Archives, unarchives or deletes many threads (POST /api/threads/bulk). Archiving and unarchiving stop nothing and
   * tell every client about each thread that changed. Deletes run one at a time through delete(), with its checks and
   * its rollback; a thread it refuses is skipped with the reason, and the rest go on.
   */
  async bulk(action: BulkThreadAction, ids: string[], stop: boolean): Promise<BulkThreadsResult> {
    const { store, tasks } = this.#o;
    const result: BulkThreadsResult = { done: [], skipped: [] };
    for (const id of new Set(ids)) {
      const thread = UUID.test(id) ? store.getThread(id) : null;
      if (!thread) { result.skipped.push({ id, reason: 'not_found' }); continue; }
      if (tasks.isDeleting(id)) { result.skipped.push({ id, reason: 'deleting' }); continue; }
      if (action === 'delete') {
        try {
          await this.delete(id, stop);
          result.done.push(id);
        } catch (e) {
          const reason = e instanceof ApiError ? SKIP_REASONS[e.code] : undefined;
          if (!reason) throw e;
          result.skipped.push({ id, reason });
        }
        continue;
      }
      // Archiving again keeps the first time; nothing changes, so no live message.
      if ((action === 'archive') !== (thread.archivedAt !== null)) this.patch(id, { archived: action === 'archive' });
      result.done.push(id);
    }
    return result;
  }

  /** 409 offline when the thread's router or one of its tasks has a process on a machine that is offline. */
  #needReachable(threadId: string): void {
    const { store, tasks, routers } = this.#o;
    const away = [routers.unreachable(threadId), ...store.listTasks({ threadId }).filter(t => tasks.unreachable(t.id)).map(t => t.machine)]
      .filter(m => m !== null);
    if (away.length > 0) {
      throw new ApiError(409, 'offline', `the ${away[0]} is offline and this thread still has a process there; try again when it is back`);
    }
  }

  /** Archives threads idle for the Settings' autoArchiveDays with nothing running (pinned ones never); answers their ids. */
  autoArchive(): string[] {
    const { store } = this.#o;
    const days = readSettings(store).autoArchiveDays;
    if (days === 0) return [];
    const now = (this.#o.now ?? Date.now)();
    const ids = store.archivableThreads(new Date(now - days * 86_400_000).toISOString());
    const at = new Date(now).toISOString();
    for (const id of ids) {
      store.patchThread(id, { archivedAt: at });
      this.#publish(id);
    }
    return ids;
  }

  /**
   * project: the project an `@pc …` message is for (the body's `project`, or `@pc/<project>` in the text). With no machine
   * prefix, the one machine that has the project is meant. A known project starts or uses a task in that project.
   * uploadIds: the thread's uploads sent with the message (to the task, or to the router with their ids listed).
   * agent: for a message to a machine, the AI its task runs on (the latest task there on that AI, or a new one); absent,
   * the latest task whatever its AI. A message to the router cannot have one.
   */
  async post(
    threadId: string, text: string, ifOffline: 'refuse' | 'hold', project?: string, uploadIds: string[] = [], source: 'user' | 'script' = 'user',
    agent?: Agent,
  ): Promise<MessageResult> {
    const { store, routers, attachments } = this.#o;
    const thread = this.#need(threadId);
    if (this.#o.tasks.isDeleting(threadId)) throw new ApiError(409, 'deleting', 'this thread is being deleted');
    const parsed = this.#target(text, project, uploadIds.length > 0);
    if (agent && parsed.target === 'router') {
      throw new ApiError(400, 'bad_request', `${agent === 'codex' ? 'GPT' : 'The AI'} is chosen for a task: start the message with @ and a machine`);
    }
    const uploads = uploadIds.length ? attachments.resolve(threadId, uploadIds) : [];
    const firstTitle = thread.title === NEW_THREAD_TITLE ? oneLine(parsed.text.trim() || uploads.map(u => u.name).join(', '), 60) : null;
    store.tx(() => {
      store.appendEvent<ThreadEventBody>(threadStream(threadId), {
        type: 'user_message', text: text.trim(), target: parsed.target === 'machine' ? parsed.machine : null,
        bypass: parsed.target === 'machine' && parsed.bypass,
        ...(parsed.target === 'machine' && parsed.project ? { project: parsed.project } : {}),
        ...(uploads.length ? { attachments: uploads } : {}),
        ...(source === 'script' ? { source } : {}),
      });
      // The event above already stamped the thread as active (Store.appendEvent).
      if (firstTitle !== null) store.renameThread(threadId, firstTitle, false);
      // Writing in an archived thread brings it back.
      if (thread.archivedAt) store.patchThread(threadId, { archivedAt: null, unarchivedAt: this.#nowIso() });
    });
    if (thread.archivedAt) this.#publish(threadId);
    // The first message's start is the title until a short one is made from it, without waiting for it.
    if (firstTitle !== null) this.#o.namer?.name(threadId, parsed.text, firstTitle);

    if (parsed.target === 'router') {
      // A script's message is not the user's: the router is told, so it does not take it as their word.
      const owner = this.#o.owner ?? DEFAULT_OWNER;
      const from = source === 'script'
        ? `[Switchboard] This message came from a script (an API call made without the Switchboard app), not from ${owner.name} in the app.\n\n`
        : '';
      await routers.send(threadId, {
        text: from + parsed.text, kind: 'user', allowBypass: false, forcedMachine: null, ...(uploads.length ? { attachments: uploads } : {}),
      });
      return { target: 'router' };
    }
    if (parsed.project) return this.#toProject(threadId, parsed.machine, parsed.project, parsed.bypass, parsed.text, ifOffline, uploads, source, agent);
    return this.#toMachine(threadId, parsed.machine, parsed.bypass, parsed.text, ifOffline, uploads, source, agent);
  }

  /** Where a message goes, checked before anything is recorded: a 400 leaves no trace in the thread. */
  #target(text: string, project: string | undefined, hasFiles: boolean): ParsedMessage {
    const { machines } = this.#o;
    const parsed = parseMessage(text, machines.names(), hasFiles);
    if (project === undefined) {
      if (parsed.target === 'machine' && parsed.project) this.#needProject(parsed.machine, parsed.project);
      return parsed;
    }
    if (parsed.target === 'router') {
      const on = machines.names().filter(m => machines.hasProject(m, project));
      if (on.length === 0) throw new ApiError(400, 'unknown_project', `no machine has a project called "${project}"`);
      if (on.length > 1) {
        throw new ApiError(400, 'bad_request', `"${project}" is on the ${on.join(' and the ')}; start the message with @${on[0]} or @${on[1]}`);
      }
      return { target: 'machine', machine: on[0], bypass: false, project, text: parsed.text };
    }
    if (parsed.project && parsed.project !== project) {
      throw new ApiError(400, 'bad_request', `the message says @${parsed.machine}/${parsed.project} but its project is "${project}"`);
    }
    this.#needProject(parsed.machine, project);
    return { ...parsed, project };
  }

  #needProject(machine: string, project: string): void {
    if (!this.#o.machines.hasProject(machine, project)) {
      throw new ApiError(400, 'unknown_project', `the ${machine} has no project called "${project}"`);
    }
  }

  /** A message for a project: the thread's latest task there (unless it expired), or a new task in it. */
  async #toProject(
    threadId: string, machine: string, project: string, bypass: boolean, text: string, ifOffline: 'refuse' | 'hold', uploads: UploadInfo[],
    source: 'user' | 'script', agent: Agent | undefined,
  ): Promise<MessageResult> {
    const { store, tasks } = this.#o;
    const uploadIds = uploads.map(u => u.id);
    const latest = store.listTasks({ threadId, machine }).filter(t => t.project === project && onAgent(t, agent)).at(-1);
    if (latest && latest.state !== 'expired') {
      if (bypass && latest.mode !== 'bypass') await tasks.setMode(latest.id, 'bypass', source);
      return { target: 'task', task: await tasks.message(latest.id, text, source, uploadIds) };
    }
    const task = await tasks.create({
      threadId, machine, project, prompt: text, mode: bypass ? 'bypass' : 'auto', ifOffline, source, uploadIds, ...(agent ? { agent } : {}),
    });
    return { target: 'task', task };
  }

  /** A message for a machine: its latest task in the thread, a new task in the project it surely means, or the router picks. */
  async #toMachine(
    threadId: string, machine: string, bypass: boolean, text: string, ifOffline: 'refuse' | 'hold', uploads: UploadInfo[],
    source: 'user' | 'script', agent: Agent | undefined,
  ): Promise<MessageResult> {
    const { machines, tasks, routers } = this.#o;
    const uploadIds = uploads.map(u => u.id);
    const current = this.#currentTask(threadId, machine, agent);
    if (current) {
      if (bypass && current.mode !== 'bypass') await tasks.setMode(current.id, 'bypass', source);
      return { target: 'task', task: await tasks.message(current.id, text, source, uploadIds) };
    }
    const project = this.#pickProject(threadId, machine);
    if (project) {
      const task = await tasks.create({
        threadId, machine, project, prompt: text, mode: bypass ? 'bypass' : 'auto', ifOffline, source, uploadIds, ...(agent ? { agent } : {}),
      });
      return { target: 'task', task };
    }
    const projects = machines.status(machine).projects;
    const owner = this.#o.owner ?? DEFAULT_OWNER;
    await routers.send(threadId, {
      kind: 'user', allowBypass: bypass, forcedMachine: machine, ...(uploads.length ? { attachments: uploads } : {}),
      text: `[Switchboard] ${owner.Name} sent this message to the ${machine}, but it is not clear which project it is for. `
        + `Projects on the ${machine}: ${projects.length ? projects.join(', ') : 'none'}. Pick the project and start the task on the `
        + `${machine} with start_task, with their message as the prompt${agent === 'codex' ? ' and agent "codex" (they chose GPT)' : ''}`
        + `${bypass ? `. Bypass is allowed: ${owner.name} used "!"` : ''}. `
        + `If you cannot tell which project, ask ${owner.name}.\n\nTheir message:\n${text}`,
    });
    return { target: 'router' };
  }

  #need(threadId: string): ThreadInfo {
    const thread = this.#o.store.getThread(threadId);
    if (!thread) throw new ApiError(404, 'not_found', 'there is no such thread');
    return thread;
  }

  #nowIso(): string {
    return new Date((this.#o.now ?? Date.now)()).toISOString();
  }

  #publishGroups(): GroupInfo[] {
    const groups = this.#o.store.listGroups();
    this.#o.bus.publish({ kind: 'groups', groups });
    return groups;
  }

  #publish(threadId: string): ThreadInfo {
    const thread = this.#o.store.getThread(threadId)!;
    this.#o.bus.publish({ kind: 'thread', thread });
    return thread;
  }

  /** The thread's latest task on the machine (on that AI, when one is given), unless it expired (a new message then starts a new task). */
  #currentTask(threadId: string, machine: string, agent?: Agent): TaskRow | null {
    const latest = this.#o.store.listTasks({ threadId, machine }).filter(t => onAgent(t, agent)).at(-1);
    return latest && latest.state !== 'expired' ? latest : null;
  }

  /** The project of the thread's latest task that the machine also has, or the machine's only project. */
  #pickProject(threadId: string, machine: string): string | null {
    const projects = this.#o.machines.status(machine).projects;
    const used = this.#o.store.listTasks({ threadId }).reverse().find(t => projects.includes(t.project));
    if (used) return used.project;
    return projects.length === 1 ? projects[0] : null;
  }
}

/** A task runs on the AI asked for (any, when none is). */
const onAgent = (t: TaskRow, agent: Agent | undefined): boolean => !agent || (t.agent ?? 'claude') === agent;
