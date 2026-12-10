import { z } from 'zod';
import { Title } from '@switchboard/protocol';
import { DEFAULT_OWNER, type Owner } from '../owner.ts';
import { tool, type McpTool, type ToolContext } from '../router/mcp.ts';
import type { ThreadService } from '../threads.ts';
import type { TaskService } from './service.ts';

// The task MCP server (/mcp/task): what a task's Claude may do to Switchboard itself. Each process has its own token,
// which names its task, so the tools only ever touch that task and its thread. The runner allows these tools up front
// (runner commandLine.ts TASK_MCP_TOOLS), so they never raise a permission card.

/** The task MCP server's instructions. */
export function taskInstructions(owner: Owner = DEFAULT_OWNER): string {
  return `Switchboard shows this Claude Code task as a tab in one of ${owner.name}'s threads. Rename the task or the thread `
    + `only when ${owner.name} asks for it.`;
}

export interface TaskToolDeps {
  tasks: TaskService;
  threads: ThreadService;
  /** Who the task works for, in the tool descriptions (default "the user"). */
  owner?: Owner;
}

const taskOf = (ctx: ToolContext): string => {
  if (!ctx.taskId) throw new Error('no task');
  return ctx.taskId;
};

export function buildTaskTools(d: TaskToolDeps): McpTool[] {
  const { name } = d.owner ?? DEFAULT_OWNER;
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
  ];
}
