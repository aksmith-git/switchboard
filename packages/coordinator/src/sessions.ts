import {
  IMPORT_MESSAGES, type Effort, type ImportResult, type ImportSessionsBody, type SessionAgent, type SessionInfo, type SessionMessage,
  type SessionOrigin, type SessionSummary, type Source, type TaskInfo, type TaskMode,
} from '@switchboard/protocol';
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

function outdated(machine: string): ApiError {
  return new ApiError(409, 'conflict', `the ${machine}'s runner is too old to import Codex sessions; update it and restart the runner`);
}

/** "Claude Code in VS Code", "the Codex CLI", "the Codex desktop app": where a session came from, for the task's notice. */
export function sourceLabel(agent: SessionAgent, origin: SessionOrigin | null): string {
  const name = agent === 'codex' ? 'Codex' : 'Claude Code';
  switch (origin) {
    case 'vscode': return `${name} in VS Code`;
    case 'cli': return `the ${name} CLI`;
    case 'app': return `the ${name} desktop app`;
    case 'sdk': return agent === 'codex' ? 'Codex (exec)' : 'Claude Code (Switchboard or a script)';
    default: return name;
  }
}

/** The most of a Codex conversation given to Claude: the newest messages that fit. */
export const CODEX_CONTEXT_MAX = 200_000;

/** What Claude is given before the first message of an imported Codex session: its conversation, newest kept. */
export function codexContext(messages: readonly SessionMessage[], origin: SessionOrigin | null, lastActivity: string | null): string {
  const lines: string[] = [];
  let size = 0;
  let left = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const line = `${m.role === 'user' ? 'User' : 'Codex'}${m.timestamp ? ` (${m.timestamp})` : ''}:\n${m.text}`;
    if (size + line.length > CODEX_CONTEXT_MAX) { left = i + 1; break; }
    lines.unshift(line);
    size += line.length + 2;
  }
  return [
    `This task was imported from a conversation the user had with Codex (OpenAI's coding agent) in this project (${sourceLabel('codex', origin)}${lastActivity ? `, last active ${lastActivity}` : ''}). `
      + 'You are Claude, picking up that work. The conversation is below as background: Codex\'s tool calls and their output are not included, '
      + 'so check the files rather than assume its changes were made. The user\'s new message follows it.',
    left ? `(The ${left} earlier message${left === 1 ? ' is' : 's are'} left out.)` : '',
    '<imported_codex_conversation>',
    lines.join('\n\n'),
    '</imported_codex_conversation>',
  ].filter(Boolean).join('\n\n');
}

/** Existing Claude Code sessions on the machines (CLI, VS Code or Switchboard): list, preview, continue as a task. */
export class SessionService {
  readonly #o: SessionServiceOptions;

  constructor(o: SessionServiceOptions) {
    this.#o = o;
  }

  /**
   * Newest first. Without opts: the newest 50 Claude Code sessions (Recent sessions and the router). With opts (the
   * Import screen): Codex's too and up to opts.limit, from a runner that has 'import-sessions'; an older runner gives
   * its Claude Code sessions only.
   */
  async list(machine: string, project: string, opts?: { agents: SessionAgent[]; limit: number }): Promise<SessionInfo[]> {
    const link = this.#ready(machine, project);
    const wide = opts && link.features().includes('import-sessions');
    const sessions = await link.request<SessionSummary[]>({ op: 'listSessions', project, ...(wide ? { agents: opts.agents, limit: opts.limit } : {}) })
      .catch(e => { throw apiError(e); });
    const now = (this.#o.now ?? Date.now)();
    return sessions.map(s => ({ ...s, machine, project, openElsewhere: now - Date.parse(s.lastActivity) < OPEN_ELSEWHERE_MS }));
  }

  async preview(machine: string, project: string, sessionId: string, limit: number, agent: SessionAgent = 'claude'): Promise<SessionMessage[]> {
    const link = this.#ready(machine, project);
    if (agent === 'codex' && !link.features().includes('import-sessions')) throw outdated(machine);
    return link.request<SessionMessage[]>({ op: 'readSession', project, sessionId, limit, ...(agent === 'codex' ? { agent } : {}) })
      .catch(e => { throw apiError(e); });
  }

  /**
   * Imports sessions as resting tasks (the Import screen), one per session, into the given thread or a new one. Each
   * task's transcript starts with the session's last messages, so nothing runs (and no usage is spent) until the user
   * sends a message. A Claude Code session then continues as a fork, so its file is never changed; a Codex session
   * becomes a new Claude session that gets the history with that first message. All sessions are read before anything
   * is made, so a session that cannot be read leaves no thread or task behind.
   */
  async import(body: ImportSessionsBody & { source: Source }): Promise<ImportResult> {
    const { machine, project } = body;
    const link = this.#ready(machine, project);
    if (body.sessions.some(s => s.agent === 'codex') && !link.features().includes('import-sessions')) throw outdated(machine);
    if (body.threadId) this.#needThread(body.threadId);
    const known = new Map((await this.list(machine, project, { agents: ['claude', 'codex'], limit: 500 })).map(s => [`${s.agent ?? 'claude'}:${s.sessionId}`, s]));
    const seen = new Set<string>();
    const wanted = body.sessions.filter(s => { const k = `${s.agent}:${s.sessionId}`; if (seen.has(k)) return false; seen.add(k); return true; });
    const read: Array<{ sessionId: string; agent: SessionAgent; info: SessionInfo | null; messages: SessionMessage[] }> = [];
    for (const s of wanted) {
      const info = known.get(`${s.agent}:${s.sessionId}`) ?? null;
      const messages = await this.preview(machine, project, s.sessionId, IMPORT_MESSAGES, s.agent);
      read.push({ ...s, info, messages });
    }
    const titleOf = (r: { agent: SessionAgent; info: SessionInfo | null; messages: SessionMessage[] }) => oneLine(r.info?.title && r.info.title !== '(untitled)' ? r.info.title
      : r.messages.find(m => m.role === 'user')?.text ?? (r.agent === 'codex' ? 'Imported Codex chat' : 'Imported chat'), 80);
    const threadId = body.threadId ?? this.#o.store.createThread(read.length === 1 ? titleOf(read[0]) : 'Imported chats').id;
    const tasks: TaskInfo[] = [];
    for (const r of read) {
      const origin = r.info?.origin ?? null;
      const from = { agent: r.agent, sessionId: r.sessionId, origin, messages: r.messages.length };
      const where = sourceLabel(r.agent, origin);
      const shown = r.messages.length === IMPORT_MESSAGES ? `its last ${IMPORT_MESSAGES} messages` : `${r.messages.length} message${r.messages.length === 1 ? '' : 's'}`;
      const codex = r.agent === 'codex';
      tasks.push(await this.#o.tasks.create({
        threadId, machine, project, title: titleOf(r), mode: body.mode, model: body.model, effort: body.effort, ifOffline: 'refuse', source: body.source,
        ...(codex ? {} : { resumeSessionId: r.sessionId, fork: true }),
        imported: {
          from, messages: r.messages,
          before: `Imported from ${where}: ${shown}.`,
          after: codex
            ? 'End of the imported conversation. Your next message starts a Claude session that is given this conversation first; the Codex session is not changed.'
            : 'End of the imported conversation. Your next message continues it as a fork; the original session is not changed.',
          ...(codex ? { context: codexContext(r.messages, origin, r.info?.lastActivity ?? null) } : {}),
        },
      }));
    }
    return { threadId, tasks };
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

  #needThread(threadId: string): void {
    if (!this.#o.store.getThread(threadId)) throw new ApiError(404, 'not_found', 'there is no such thread');
    if (this.#o.tasks.isDeleting(threadId)) throw new ApiError(409, 'deleting', 'this thread is being deleted');
  }

  #ready(machine: string, project: string) {
    const { machines } = this.#o;
    const link = machines.link(machine);
    if (!machines.isOnline(machine)) throw new ApiError(409, 'offline', `the ${machine} is offline`);
    if (!machines.hasProject(machine, project)) throw new ApiError(400, 'unknown_project', `the ${machine} has no project called "${project}"`);
    return link;
  }
}
