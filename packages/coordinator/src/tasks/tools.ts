import { z } from 'zod';
import { Title } from '@switchboard/protocol';
import { DEFAULT_OWNER, type Owner } from '../owner.ts';
import { tool, type McpTool, type ToolContext } from '../router/mcp.ts';
import type { SharedFiles } from '../shares/service.ts';
import type { ThreadService } from '../threads.ts';
import type { TaskService } from './service.ts';

// The task MCP server (/mcp/task): what a task's Claude may do to Switchboard itself. Each process has its own token,
// which names its task, so the tools only ever touch that task and its thread. The runner allows these tools up front
// (runner commandLine.ts TASK_MCP_TOOLS), so they never raise a permission card.

/** The task MCP server's instructions. */
export function taskInstructions(owner: Owner = DEFAULT_OWNER): string {
  return `Switchboard shows this Claude Code task as a tab in one of ${owner.name}'s threads. Rename the task or the thread `
    + `only when ${owner.name} asks for it. When you make a file ${owner.name} should see (a report, an image, a build, an export), `
    + 'call share_file with its path (a file you copy into the share folder, ~/.switchboard/share on the machine, can always be shared): it puts a card with Open and Download buttons in this task, and works from their phone. '
    + `Offer it without being asked when you have just made such a file, and use it whenever ${owner.name} (or the router on their behalf) asks you for a file or a download link.`;
}

export interface TaskToolDeps {
  tasks: TaskService;
  threads: ThreadService;
  shares: SharedFiles;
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
  ];
}
