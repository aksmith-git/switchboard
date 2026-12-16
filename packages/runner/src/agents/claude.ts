import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import type { ClaudeInstall } from '../claudeLocator.ts';
import { buildClaudeArgs, buildClaudeEnv, type RouterSpec, type TaskSpec } from '../commandLine.ts';
import { RunnerError } from '../errors.ts';
import type { AgentDriver, AgentRun, StartContext } from './agent.ts';

/** Claude Code with the stream-json control protocol (docs/notes/claude-cli.md): its lines go to the log as they are. */
export class ClaudeDriver implements AgentDriver {
  readonly #locator: { get(): Promise<ClaudeInstall | null> };

  constructor(locator: { get(): Promise<ClaudeInstall | null> }) {
    this.#locator = locator;
  }

  isOwnProcess(name: string): boolean {
    return name.toLowerCase().includes('claude');
  }

  async start(ctx: StartContext): Promise<AgentRun> {
    const { input, cwd, tmpFile } = ctx;
    const claude = await this.#locator.get();
    if (!claude) throw new RunnerError('claude_not_found', 'no Claude Code install found on this machine');
    const forking = input.kind === 'task' && input.fork === true;
    const sessionId = input.resumeSessionId && !forking ? input.resumeSessionId : randomUUID();
    // The Switchboard MCP server, with the process's own token (the file is only readable by this user).
    const writeMcpConfig = (mcp: { url: string; token: string }) => {
      const file = tmpFile('mcp.json');
      writeFileSync(file, JSON.stringify({
        mcpServers: { switchboard: { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } } },
      }), { mode: 0o600 });
      return file;
    };
    let spec: TaskSpec | RouterSpec;
    if (input.kind === 'task') {
      spec = { kind: 'task', mode: input.mode, sessionId, resumeSessionId: input.resumeSessionId, fork: input.fork, model: input.model, effort: input.effort };
      if (input.mcp) spec.mcpConfigFile = writeMcpConfig(input.mcp);
    } else {
      const mcpConfigFile = writeMcpConfig(input.mcp);
      const systemPromptFile = tmpFile('prompt.md');
      writeFileSync(systemPromptFile, input.systemPrompt, { mode: 0o600 });
      spec = { kind: 'router', sessionId, resumeSessionId: input.resumeSessionId, model: input.model, effort: input.effort, mcpConfigFile, systemPromptFile };
    }
    const child = spawn(claude.path, [...(claude.prefixArgs ?? []), ...buildClaudeArgs(spec)], {
      cwd, env: buildClaudeEnv(ctx.env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      detached: ctx.platform !== 'win32',
    });
    return {
      child,
      ready: Promise.resolve(sessionId),
      fromChild: line => [line],
      onLog: () => {},
      // Only user messages and control messages are allowed.
      toChild: line => {
        let type: unknown;
        try { type = (JSON.parse(line) as { type?: unknown }).type; } catch { throw new RunnerError('bad_line', 'line is not a JSON object'); }
        if (type !== 'user' && type !== 'control_request' && type !== 'control_response') {
          throw new RunnerError('bad_line', `line type ${String(type)} is not allowed`);
        }
        child.stdin!.write(line.replace(/[\r\n]/g, '') + '\n');
      },
      end: () => { child.stdin!.end(); },
    };
  }
}
