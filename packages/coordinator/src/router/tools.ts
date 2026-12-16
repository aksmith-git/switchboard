import { z } from 'zod';
import { AgentSchema, Attachments, CatEmoteSchema, EffortSchema, MachineName, ModelAlias, ProjectName, TaskModeSchema, Title, type TaskInfo } from '@switchboard/protocol';
import { oneLine } from '../claude/events.ts';
import { ApiError } from '../errors.ts';
import type { Bus } from '../bus.ts';
import type { Machines } from '../machines/registry.ts';
import type { SessionService } from '../sessions.ts';
import type { SharedFiles } from '../shares/service.ts';
import type { Store } from '../store/store.ts';
import type { TaskService } from '../tasks/service.ts';
import type { ThreadService } from '../threads.ts';
import { DEFAULT_OWNER, type Owner } from '../owner.ts';
import { buildBrief } from './brief.ts';
import { tool, type McpTool, type ToolContext } from './mcp.ts';
import type { RouterService } from './service.ts';

export interface RouterToolDeps {
  store: Store;
  machines: Machines;
  tasks: TaskService;
  sessions: SessionService;
  routers: RouterService;
  threads: ThreadService;
  shares: SharedFiles;
  /** Where live messages go (the cat_emote tool). Optional so a tools-only setup needs no bus. */
  bus?: Bus;
  /** Who the router works for, in the tool descriptions (default "the user"). */
  owner?: Owner;
}

const TaskId = z.uuid();
const Prompt = z.string().min(1).max(100_000);
/** A prompt or message that may be empty when it comes with attachments. */
const MessageText = z.string().max(100_000);
const hasContent = (text: string, attachments?: string[]) => text.trim().length > 0 || (attachments?.length ?? 0) > 0;
/** How much of a task's last result list_tasks shows (task_result has all of it). */
const RESULT_SNIPPET = 240;
const NEEDS_CONTENT = { message: 'give text, attachments or both' };

/** The router MCP server's instructions. */
export function routerInstructions(owner: Owner = DEFAULT_OWNER): string {
  return `Switchboard runs Claude Code tasks on ${owner.name}'s machines. Tasks start at once and run on their own; you `
    + `are told with a "[Switchboard]" message when one finishes a turn, needs ${owner.name}, fails or pauses.`;
}

function summary(t: TaskInfo) {
  return {
    id: t.id, title: t.title, machine: t.machine, project: t.project, state: t.state, detail: t.detail, lastAction: t.lastAction, mode: t.mode,
    model: t.model, effort: t.effort,
  };
}

/** The tools of the Switchboard MCP server, as one router session (its thread) sees them. */
export function buildRouterTools(d: RouterToolDeps): McpTool[] {
  const { name } = d.owner ?? DEFAULT_OWNER;
  const ownTask = (ctx: ToolContext, id: string) => {
    const t = d.store.getTask(id);
    if (!t || t.threadId !== ctx.threadId) throw new ApiError(404, 'not_found', `there is no task ${id} in this thread`);
    return t;
  };
  const lastResult = (taskId: string): string | null => d.store.lastTurnResult(taskId);

  return [
    tool({
      name: 'list_machines',
      description: 'The machines: online or not, OS, running tasks, projects, and whether Claude needs signing in.',
      input: z.strictObject({}),
      run: () => d.machines.list().map(m => ({ name: m.name, state: m.state, detail: m.detail, os: m.os, busy: m.busy, projects: m.projects })),
    }),
    tool({
      name: 'share_file',
      description: `Hands ${name} a file that is on one of their machines: a card with Open and Download buttons appears in this `
        + 'thread\'s router tab, and the answer is its link (valid for 7 days). Give the machine and the file\'s path: absolute, or '
        + 'relative to project (name the project then; with no project a relative path is a file name in the machine\'s share folder). The file must be a regular file of at most 100 MB, not a secret (.env, keys, '
        + '.git, .ssh), and inside the machine\'s share folder (~/.switchboard/share, C:\\Users\\<user>\\.switchboard\\share on Windows: always allowed, no project needed), that project or the temp folder. '
        + `Put files you want to hand over in the share folder (a task can copy one there). A file anywhere else (Downloads, a protected folder) is refused: message a task on that machine and ask it to copy it into the share folder or call its own share_file. Use it only when ${name} asks for a file.`,
      input: z.strictObject({
        machine: MachineName,
        path: z.string().min(1).max(4096).describe('The file: absolute, or relative to project'),
        project: ProjectName.optional().describe('The project the file is in (needed for a relative path)'),
        name: z.string().min(1).max(200).optional().describe('A display name for the card (default: the file name)'),
      }),
      run: async ({ machine, path, project, name: displayName }, ctx) => {
        const l = await d.shares.shareFromRouter(ctx.threadId, machine, project, path, displayName);
        return { link: l.url, downloadLink: l.downloadUrl, name: l.name, size: l.size, expiresAt: l.expiresAt };
      },
    }),
    tool({
      name: 'list_projects',
      description: 'Project names per machine, or on one machine.',
      input: z.strictObject({ machine: MachineName.optional() }),
      run: ({ machine }) => (machine ? { machine, projects: d.machines.status(machine).projects } : d.machines.projects()),
    }),
    tool({
      name: 'start_task',
      description: 'Starts a Claude Code task in a project on a machine and returns its id at once. The prompt must be complete '
        + 'instructions. mode "bypass" only when the [Switchboard] message says Bypass is allowed. model (an alias such as '
        + '"haiku", "sonnet", "opus" or "fable", or a full model name) and effort ("low", "medium", "high", "xhigh" or "max") '
        + `only when ${name} asks for them; left out, their defaults apply. attachments: ids of files ${name} attached in this `
        + 'thread; they are saved in the project and the task is told where. agent "codex" runs it with GPT (OpenAI, through the '
        + `Codex CLI on that machine) instead of Claude: only when ${name} asks for GPT or Codex; its model is then a GPT model `
        + 'name, or left out for the account\'s default.',
      input: z.strictObject({
        machine: MachineName, project: ProjectName, prompt: MessageText, title: z.string().min(1).max(200).optional(), mode: TaskModeSchema.default('auto'),
        model: ModelAlias.optional(), effort: EffortSchema.optional(), attachments: Attachments.optional(), agent: AgentSchema.optional(),
      }).refine(a => hasContent(a.prompt, a.attachments), NEEDS_CONTENT),
      run: async (a, ctx) => {
        d.routers.checkStart(ctx.threadId, a.machine, a.mode);
        const task = await d.tasks.create({
          threadId: ctx.threadId, machine: a.machine, project: a.project, prompt: a.prompt, title: a.title, mode: a.mode,
          model: a.model, effort: a.effort, ifOffline: 'refuse', source: 'router', uploadIds: a.attachments, ...(a.agent === 'codex' ? { agent: 'codex' as const } : {}),
        });
        d.routers.countStart(ctx.threadId);
        return summary(task);
      },
    }),
    tool({
      name: 'message_task',
      description: 'Sends a follow-up message to a task in this thread (it resumes the task if it has stopped). attachments: ids '
        + `of files ${name} attached in this thread, saved in the task's project.`,
      input: z.strictObject({ taskId: TaskId, text: MessageText, attachments: Attachments.optional() })
        .refine(a => hasContent(a.text, a.attachments), NEEDS_CONTENT),
      run: async ({ taskId, text, attachments }, ctx) => summary(await d.tasks.message(ownTask(ctx, taskId).id, text, 'router', attachments ?? [])),
    }),
    tool({
      name: 'stop_task',
      description: 'Stops a task in this thread.',
      input: z.strictObject({ taskId: TaskId }),
      run: async ({ taskId }, ctx) => summary(await d.tasks.stop(ownTask(ctx, taskId).id, 'router')),
    }),
    tool({
      name: 'task_status',
      description: 'A task\'s state, last action and open approvals.',
      input: z.strictObject({ taskId: TaskId }),
      run: ({ taskId }, ctx) => {
        const t = ownTask(ctx, taskId);
        const approvals = d.store.listApprovals({ taskId: t.id, state: 'pending' }).map(a => ({ kind: a.kind, summary: a.summary }));
        return { ...summary(d.store.taskInfo(t)), pendingApprovals: approvals };
      },
    }),
    tool({
      name: 'list_tasks',
      description: 'The tasks of this thread: title, machine, project, state, last action and a snippet of the last result. '
        + 'Use it to find which task would know the answer to a question.',
      input: z.strictObject({}),
      run: (_a, ctx) => d.store.listTasks({ threadId: ctx.threadId }).map(t => {
        const result = lastResult(t.id);
        return { ...summary(d.store.taskInfo(t)), lastResult: result ? oneLine(result, RESULT_SNIPPET) : null };
      }),
    }),
    tool({
      name: 'task_result',
      description: 'The final reply of a task\'s last turn.',
      input: z.strictObject({ taskId: TaskId }),
      run: ({ taskId }, ctx) => {
        const t = ownTask(ctx, taskId);
        return lastResult(t.id) ?? `(no result yet; the task is ${t.state})`;
      },
    }),
    tool({
      name: 'handoff',
      description: 'Starts a task on another machine (or project) that carries on from a task in this thread, with a brief built '
        + 'from your instructions and that task\'s result. Code moves through repositories, not file copies.',
      input: z.strictObject({
        fromTaskId: TaskId, toMachine: MachineName, project: ProjectName, instructions: Prompt, mode: TaskModeSchema.default('auto'),
      }),
      run: async (a, ctx) => {
        const from = ownTask(ctx, a.fromTaskId);
        d.routers.checkStart(ctx.threadId, a.toMachine, a.mode);
        const prompt = buildBrief({
          instructions: a.instructions, from: { machine: from.machine, project: from.project, title: from.title, result: lastResult(from.id) },
        });
        const task = await d.tasks.create({
          threadId: ctx.threadId, machine: a.toMachine, project: a.project, prompt, title: `Handoff: ${oneLine(a.instructions, 70)}`,
          mode: a.mode, ifOffline: 'refuse', source: 'router', parentTaskId: from.id,
        });
        d.routers.countStart(ctx.threadId);
        d.store.audit('handoff', 'router', `${from.machine}/${from.project} → ${a.toMachine}/${a.project}`, { machine: a.toMachine, taskId: task.id });
        return summary(task);
      },
    }),
    tool({
      name: 'list_sessions',
      description: 'Existing Claude Code sessions in a project on a machine (from the CLI, VS Code or Switchboard), newest first.',
      input: z.strictObject({ machine: MachineName, project: ProjectName }),
      run: async ({ machine, project }) => (await d.sessions.list(machine, project)).map(s => ({
        sessionId: s.sessionId, title: s.title, lastActivity: s.lastActivity, openElsewhere: s.openElsewhere,
      })),
    }),
    tool({
      name: 'resume_session',
      description: 'Continues an existing session as a task in this thread. fork (the default) makes a copy with the full history, '
        + 'safe even when the session is open elsewhere; fork false resumes it in place.',
      input: z.strictObject({
        machine: MachineName, project: ProjectName, sessionId: z.uuid(), prompt: Prompt, fork: z.boolean().default(true),
        mode: TaskModeSchema.default('auto'),
      }),
      run: async (a, ctx) => {
        d.routers.checkStart(ctx.threadId, a.machine, a.mode);
        const task = await d.sessions.continue({
          machine: a.machine, project: a.project, sessionId: a.sessionId, fork: a.fork, prompt: a.prompt, threadId: ctx.threadId,
          mode: a.mode, source: 'router',
        });
        d.routers.countStart(ctx.threadId);
        return summary(task);
      },
    }),
    tool({
      name: 'rename_thread',
      description: `Renames this thread (its title in ${name}'s thread list). Only when ${name} asks for a new name.`,
      input: z.strictObject({ title: Title }),
      run: ({ title }, ctx) => ({ title: d.threads.rename(ctx.threadId, title).title }),
    }),
    tool({
      name: 'cat_emote',
      description: `Makes the companion cat in ${name}'s Switchboard app play a short clip, such as a smile. Only when ${name} asks `
        + 'for it (a smile, a wink) or to share good news. emote: "grin" (the smile), "happy", "wink" or "blep". It reaches the '
        + 'apps open right now; a cat that is asleep, alerting or reacting to a task ignores it, so do not promise he did it.',
      input: z.strictObject({ emote: CatEmoteSchema.default('grin') }),
      run: ({ emote }) => {
        if (!d.bus) throw new ApiError(500, 'internal', 'the cat is not connected');
        d.bus.publish({ kind: 'cat', emote });
        return { sent: emote, note: 'sent to the open apps; the cat plays it only if he is awake and calm' };
      },
    }),
    tool({
      name: 'rename_task',
      description: `Renames a task in this thread (its tab title). Only when ${name} asks for a new name.`,
      input: z.strictObject({ taskId: TaskId, title: Title }),
      run: ({ taskId, title }, ctx) => summary(d.tasks.rename(ownTask(ctx, taskId).id, title)),
    }),
  ];
}
