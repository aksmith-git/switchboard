import { z } from 'zod';
import {
  AgentSchema, EffortSchema, MachineName, ModelAlias, ProjectName, START_TASK_TOOL, TaskModeSchema, Title, type StartTaskRequest, type TaskInfo, type TaskState,
} from '@switchboard/protocol';
import { oneLine } from '../claude/events.ts';
import { ApiError } from '../errors.ts';
import type { Machines } from '../machines/registry.ts';
import { DEFAULT_OWNER, type Owner } from '../owner.ts';
import type { Store, TaskRow } from '../store/store.ts';
import { tool, type McpTool, type ToolContext } from '../router/mcp.ts';
import type { SharedFiles } from '../shares/service.ts';
import type { ThreadService } from '../threads.ts';
import type { TaskService } from './service.ts';

// The task MCP server (/mcp/task): what a task's Claude may do to Switchboard itself. Each process has its own token,
// which names its task, so the tools only ever touch that task, its thread and the tasks it started. The runner allows
// these tools up front (TASK_MCP_TOOLS), and the coordinator allows them when an older runner asks, so they never raise
// Claude Code's permission card; start_task and share_file outside the project open Switchboard's own card instead.

/** The task MCP server's instructions. */
export function taskInstructions(owner: Owner = DEFAULT_OWNER): string {
  return `Switchboard shows this Claude Code task as a tab in one of ${owner.name}'s threads. Rename the task or the thread `
    + `only when ${owner.name} asks for it. When you make a file ${owner.name} should see (a report, an image, a build, an export), `
    + 'call share_file with its path (a file you copy into the share folder, ~/.switchboard/share on the machine, can always be shared): it puts a card with Open and Download buttons in this task, and works from their phone. '
    + `Offer it without being asked when you have just made such a file, and use it whenever ${owner.name} (or the router on their behalf) asks you for a file or a download link. `
    + `To start another Claude Code task (on this machine or another, in this project or another), use start_task: ${owner.name} sees a card with the machine, project, mode and prompt and must approve it, `
    + `and the new task appears in this thread. Then use child_task_result (with waitSeconds) to get its result. `
    + `Never start work, threads or tasks through Switchboard's REST API (/api/…, port 7700 or the app address) with curl or scripts: `
    + `that bypasses ${owner.name}'s approval, and such calls are labelled as started by a script.`;
}

export interface TaskToolDeps {
  tasks: TaskService;
  threads: ThreadService;
  shares: SharedFiles;
  /** For start_task and the child task tools (optional, so a rename-only setup needs neither). */
  store?: Store;
  machines?: Machines;
  /** How many tasks one task may start (default 5; 0: start_task refuses) and how deep they may nest (default 2). */
  maxChildTasks?: number;
  maxTaskDepth?: number;
  /** How long start_task waits for the user's answer (default 30 min), and how often it looks. */
  approvalWaitMs?: number;
  pollMs?: number;
  /** Who the task works for, in the tool descriptions (default "the user"). */
  owner?: Owner;
}

const taskOf = (ctx: ToolContext): string => {
  if (!ctx.taskId) throw new Error('no task');
  return ctx.taskId;
};

/** States in which a task is still on its way to a result (child_task_result waits through them). */
const UNDERWAY: TaskState[] = ['queued', 'held', 'starting', 'working'];
/** child_task_result waits at most this long per call. */
export const MAX_WAIT_SECONDS = 600;
const RESULT_SNIPPET = 240;

/** How many task-started tasks lead up to this one (0: the user, a script or the router started it). */
export function taskDepth(store: Store, task: TaskRow): number {
  let depth = 0;
  const seen = new Set<string>();
  for (let t: TaskRow | null = task; t && t.source === 'task' && t.parentTaskId && !seen.has(t.id); t = store.getTask(t.parentTaskId)) {
    seen.add(t.id);
    depth++;
  }
  return depth;
}

function childSummary(t: TaskInfo, result: string | null) {
  return {
    id: t.id, title: t.title, machine: t.machine, project: t.project, state: t.state, detail: t.detail, mode: t.mode,
    lastResult: result ? oneLine(result, RESULT_SNIPPET) : null,
  };
}

export function buildTaskTools(d: TaskToolDeps): McpTool[] {
  const { name } = d.owner ?? DEFAULT_OWNER;
  /** start_task calls waiting for the user's answer, per asking task (they count against maxChildTasks). */
  const asking = new Map<string, number>();
  const need = <T>(v: T | undefined): T => {
    if (v === undefined) throw new ApiError(500, 'internal', 'starting tasks is not set up on this coordinator');
    return v;
  };
  const self = (ctx: ToolContext): TaskRow => {
    const t = need(d.store).getTask(taskOf(ctx));
    if (!t) throw new ApiError(404, 'not_found', 'this task no longer exists');
    return t;
  };
  const children = (store: Store, parent: TaskRow) =>
    store.listTasks({ threadId: parent.threadId }).filter(t => t.source === 'task' && t.parentTaskId === parent.id);
  const ownChild = (ctx: ToolContext, id: string): TaskRow => {
    const store = need(d.store);
    const t = store.getTask(id);
    if (!t || t.source !== 'task' || t.parentTaskId !== taskOf(ctx)) throw new ApiError(404, 'not_found', `task ${id} is not one this task started`);
    return t;
  };
  return [
    tool({
      name: 'rename_task',
      description: `Renames this task (its tab title in Switchboard). Only when ${name} asks for a new name.`,
      input: z.strictObject({ title: Title }),
      run: ({ title }, ctx) => ({ title: d.tasks.rename(taskOf(ctx), title).title }),
    }),
    tool({
      name: 'rename_thread',
      description: `Renames the Switchboard thread this task belongs to (its title in the thread list). Only when ${name} `
        + 'asks for a new name.',
      input: z.strictObject({ title: Title }),
      run: ({ title }, ctx) => ({ title: d.threads.rename(ctx.threadId, title).title }),
    }),
    tool({
      name: 'share_file',
      description: `Hands a file on this machine to ${name} in Switchboard: a card with Open and Download buttons appears in this `
        + 'task\'s chat, and the answer is its link (valid for 7 days). The file stays where it is and is read from there when '
        + `${name} taps it. Use it for files you created that ${name} should look at or keep, not for every file you touch. `
        + 'The path is absolute or relative to the project; it must be a regular file of at most 100 MB, not a secret (.env, keys, '
        + `.git, .ssh), and inside the share folder (~/.switchboard/share on this machine, C:\\Users\\<user>\\.switchboard\\share on Windows: always allowed, any project, shared at once), the project or the temp folder (shared at once) or the Downloads folder (${name} is asked first). `
        + 'Attachments in .switchboard/uploads can be shared too. A file in any other protected place (secrets, .git, the rest of .switchboard) is refused: copy it into the share folder and share the copy (put files you want to hand over there).',
      input: z.strictObject({
        path: z.string().min(1).max(4096).describe('The file: absolute, or relative to the project folder'),
        name: z.string().min(1).max(200).optional().describe('A display name for the card (default: the file name)'),
      }),
      run: async ({ path, name: displayName }, ctx) => {
        const l = await d.shares.share(taskOf(ctx), path, displayName);
        return { link: l.url, downloadLink: l.downloadUrl, name: l.name, size: l.size, expiresAt: l.expiresAt };
      },
    }),
    tool({
      name: 'start_task',
      description: `Starts another Claude Code task, in this thread, after ${name} approves it: they see a card with the machine, `
        + 'project, mode and prompt, and this call waits for their answer (up to 30 minutes). The answer is the new task (its id) '
        + 'or why it did not start. The prompt must be complete instructions: the new task knows nothing of this conversation. '
        + 'mode "bypass" only when this task runs in Bypass itself; a task can never give a new task more permission than it has. '
        + `model and effort only when ${name} asks for them. agent "codex" runs it with GPT through the Codex CLI on that machine, only when ${name} asks for GPT; `
        + 'the card says which. A task may start a few tasks, and tasks it starts cannot nest deeply. '
        + 'Use child_task_result to wait for and read its result. Never use the REST API to start work instead.',
      input: z.strictObject({
        machine: MachineName.describe('The machine to run it on'),
        project: ProjectName.describe('A project name on that machine'),
        prompt: z.string().trim().min(1).max(100_000).describe('Complete instructions for the new task'),
        title: z.string().trim().min(1).max(200).optional().describe('A short tab title'),
        mode: TaskModeSchema.default('auto'),
        model: ModelAlias.optional(),
        effort: EffortSchema.optional(),
        agent: AgentSchema.optional().describe('claude (default) or codex: GPT through the Codex CLI'),
      }),
      run: async (a, ctx) => {
        const store = need(d.store);
        const machines = need(d.machines);
        const parent = self(ctx);
        const max = d.maxChildTasks ?? 5;
        const maxDepth = d.maxTaskDepth ?? 2;
        if (max === 0) throw new ApiError(403, 'forbidden', 'starting tasks from a task is turned off on this Switchboard');
        const depth = taskDepth(store, parent) + 1;
        if (depth > maxDepth) {
          throw new ApiError(403, 'forbidden', `this task was itself started by a task, ${depth - 1} deep; tasks may nest only ${maxDepth} deep. Do the work here, or ask ${name}.`);
        }
        const started = children(store, parent).length + (asking.get(parent.id) ?? 0);
        if (started >= max) {
          throw new ApiError(409, 'conflict', `this task has started (or asked to start) ${started} tasks, the limit; ask ${name} to start more themselves`);
        }
        if (a.mode === 'bypass' && parent.mode !== 'bypass') {
          throw new ApiError(403, 'forbidden', 'this task runs in Auto mode, so a task it starts cannot run in Bypass; use mode "auto"');
        }
        machines.link(a.machine);
        if (!machines.hasProject(a.machine, a.project)) {
          throw new ApiError(400, 'unknown_project', `the ${a.machine} has no project called "${a.project}"`);
        }
        if (!machines.isOnline(a.machine)) throw new ApiError(409, 'offline', `the ${a.machine} is offline`);
        const gpt = a.agent === 'codex';
        const request: StartTaskRequest = {
          ...(gpt ? { agent: 'codex' as const } : {}),
          machine: a.machine, project: a.project, mode: a.mode, prompt: a.prompt,
          ...(a.title ? { title: a.title } : {}), ...(a.model ? { model: a.model } : {}), ...(a.effort ? { effort: a.effort } : {}),
          parent: { id: parent.id, title: parent.title, machine: parent.machine, project: parent.project, mode: parent.mode },
          depth,
        };
        const reason = `This task wants to start a new ${gpt ? 'GPT (Codex)' : 'Claude'} task on the ${a.machine}, in ${a.project}, `
          + (a.mode === 'bypass' ? 'in Bypass mode: it would run every command without asking you.' : 'in Auto mode.');
        asking.set(parent.id, (asking.get(parent.id) ?? 0) + 1);
        let answer: { allowed: boolean; note: string | null };
        try {
          answer = await d.tasks.askUser(parent.id, START_TASK_TOOL, request as unknown as Record<string, unknown>, reason, d.approvalWaitMs, d.pollMs);
        } finally {
          const n = (asking.get(parent.id) ?? 1) - 1;
          if (n > 0) asking.set(parent.id, n);
          else asking.delete(parent.id);
        }
        if (!answer.allowed) {
          return {
            started: false, why: `${name} did not approve it (or did not answer in time). Do not try another way.`,
            ...(answer.note ? { note: answer.note } : {}),
          };
        }
        // The task may have changed while the card waited: it is gone, or no longer in Bypass.
        const now = store.getTask(parent.id);
        if (!now) throw new ApiError(404, 'not_found', 'this task no longer exists');
        if (a.mode === 'bypass' && now.mode !== 'bypass') {
          throw new ApiError(403, 'forbidden', 'this task left Bypass mode while the card waited, so the new task cannot run in Bypass');
        }
        const child = await d.tasks.create({
          threadId: now.threadId, machine: a.machine, project: a.project, prompt: a.prompt, title: a.title, mode: a.mode,
          model: a.model, effort: a.effort, ifOffline: 'refuse', source: 'task', parentTaskId: now.id, ...(gpt ? { agent: 'codex' as const } : {}),
        });
        return { started: true, ...childSummary(child, null), note: 'call child_task_result with its id (and waitSeconds) for its result' };
      },
    }),
    tool({
      name: 'child_tasks',
      description: 'The tasks this task started with start_task: their state and a snippet of their last result.',
      input: z.strictObject({}),
      run: (_a, ctx) => {
        const store = need(d.store);
        return children(store, self(ctx)).map(t => childSummary(d.tasks.info(t.id), store.lastTurnResult(t.id)));
      },
    }),
    tool({
      name: 'child_task_result',
      description: 'The state and final reply of the last turn of a task this task started. waitSeconds (up to 600) waits while '
        + `it is queued, starting or working; call again to keep waiting. A state of "waiting" means it needs ${name}.`,
      input: z.strictObject({ taskId: z.uuid(), waitSeconds: z.number().int().min(0).max(MAX_WAIT_SECONDS).default(0) }),
      run: async ({ taskId, waitSeconds }, ctx) => {
        const store = need(d.store);
        let t = ownChild(ctx, taskId);
        const until = Date.now() + waitSeconds * 1000;
        while (UNDERWAY.includes(t.state) && Date.now() < until) {
          await new Promise(r => setTimeout(r, d.pollMs ?? 500));
          const fresh = store.getTask(taskId);
          if (!fresh) throw new ApiError(404, 'not_found', 'the task was deleted');
          t = fresh;
        }
        const result = store.lastTurnResult(t.id);
        return {
          id: t.id, title: t.title, state: t.state, detail: t.detail, done: !UNDERWAY.includes(t.state),
          result: result ?? (UNDERWAY.includes(t.state) ? `(no result yet; it is ${t.state})` : null),
        };
      },
    }),
    tool({
      name: 'stop_child_task',
      description: 'Stops a task this task started.',
      input: z.strictObject({ taskId: z.uuid() }),
      run: async ({ taskId }, ctx) => {
        const t = await d.tasks.stop(ownChild(ctx, taskId).id, 'task');
        return { id: t.id, state: t.state };
      },
    }),
  ];
}
