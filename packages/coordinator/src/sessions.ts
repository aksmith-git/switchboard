import type { Effort, SessionInfo, SessionMessage, SessionSummary, Source, TaskInfo, TaskMode } from '@switchboard/protocol';
import { oneLine } from './claude/events.ts';
import { ApiError } from './errors.ts';
import { LinkError } from './machines/link.ts';
import type { Machines } from './machines/registry.ts';
import type { Store } from './store/store.ts';
import type { TaskService } from './tasks/service.ts';

/** A session whose file changed this recently is probably open somewhere else (spec section 7). */
export const OPEN_ELSEWHERE_MS = 2 * 60_000;

export interface ContinueSession {
  machine: string;
  project: string;
  sessionId: string;
  fork: boolean;
  prompt?: string;
  threadId?: string;
  mode: TaskMode;
  model?: string;
  effort?: Effort;
  source: Source;
}

export interface SessionServiceOptions {
  store: Store;
  machines: Machines;
  tasks: TaskService;
  now?: () => number;
}

function apiError(e: unknown): unknown {
  if (!(e instanceof LinkError)) return e;
  if (e.code === 'unknown_session') return new ApiError(404, 'not_found', e.message);
  if (e.code === 'unknown_project') return new ApiError(400, 'unknown_project', e.message);
  if (e.code === 'offline' || e.code === 'timeout') return new ApiError(409, 'offline', e.message);
  return new ApiError(502, 'internal', e.message);
}

/** Existing Claude Code sessions on the machines (CLI, VS Code or Switchboard): list, preview, continue as a task. */
export class SessionService {
  readonly #o: SessionServiceOptions;

  constructor(o: SessionServiceOptions) {
    this.#o = o;
  }

  async list(machine: string, project: string): Promise<SessionInfo[]> {
    const link = this.#ready(machine, project);
    const sessions = await link.request<SessionSummary[]>({ op: 'listSessions', project }).catch(e => { throw apiError(e); });
    const now = (this.#o.now ?? Date.now)();
    return sessions.map(s => ({ ...s, machine, project, openElsewhere: now - Date.parse(s.lastActivity) < OPEN_ELSEWHERE_MS }));
  }

  async preview(machine: string, project: string, sessionId: string, limit: number): Promise<SessionMessage[]> {
    const link = this.#ready(machine, project);
    return link.request<SessionMessage[]>({ op: 'readSession', project, sessionId, limit }).catch(e => { throw apiError(e); });
  }

  /** Fork (default) or resume in place, as a task in the given thread or a new one named after the session. */
  async continue(c: ContinueSession): Promise<TaskInfo> {
    const found = (await this.list(c.machine, c.project)).find(s => s.sessionId === c.sessionId);
    if (!found) await this.preview(c.machine, c.project, c.sessionId, 1);
    const title = oneLine(found?.title ?? 'Continued session', 80);
    const threadId = c.threadId ?? this.#o.store.createThread(title).id;
    return this.#o.tasks.create({
      threadId, machine: c.machine, project: c.project, prompt: c.prompt, title, mode: c.mode, model: c.model, effort: c.effort,
      ifOffline: 'refuse', source: c.source, resumeSessionId: c.sessionId, fork: c.fork,
    });
  }

  #ready(machine: string, project: string) {
    const { machines } = this.#o;
    const link = machines.link(machine);
    if (!machines.isOnline(machine)) throw new ApiError(409, 'offline', `the ${machine} is offline`);
    if (!machines.hasProject(machine, project)) throw new ApiError(400, 'unknown_project', `the ${machine} has no project called "${project}"`);
    return link;
  }
}
