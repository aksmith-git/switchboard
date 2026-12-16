import { shouldRemoveFromEnv } from '../commandLine.ts';

/** What a GPT task's Codex may do without asking, per Switchboard mode. */
export type CodexMode = 'auto' | 'bypass';

/**
 * The approval and sandbox settings of a Codex thread, the one place they are decided (docs/notes/codex-cli.md "Modes").
 * Auto: Codex asks before anything outside the sandbox (writes outside the project, network, escalation), and the
 * sandbox has no network. Bypass: no sandbox and no questions, only when the user chose Bypass for the task. The user's
 * own Codex config can say otherwise (approval_policy "never" and no sandbox, say): these values are sent on every
 * thread start, resume and fork and every turn, and given on the command line, so it never applies to a task.
 */
export function codexPermissions(mode: CodexMode) {
  return mode === 'bypass'
    ? {
      approvalPolicy: 'never' as const, sandbox: 'danger-full-access' as const, sandboxPolicy: { type: 'dangerFullAccess' as const },
      config: {} as Record<string, unknown>,
    }
    : {
      approvalPolicy: 'on-request' as const, sandbox: 'workspace-write' as const,
      sandboxPolicy: { type: 'workspaceWrite' as const, writableRoots: [] as string[], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false },
      config: { 'sandbox_workspace_write.network_access': false } as Record<string, unknown>,
    };
}

/** The environment variable that carries the task's Switchboard MCP token to Codex (never on the command line). */
export const CODEX_MCP_TOKEN_ENV = 'SWITCHBOARD_TASK_TOKEN';

export interface CodexSpec {
  mode: CodexMode;
  /** The task's Switchboard MCP server (the token goes in the environment, buildCodexEnv). */
  mcpUrl?: string;
}

/** `codex app-server` with config overrides, built only from structured fields (never from text the network sent). */
export function buildCodexArgs(spec: CodexSpec): string[] {
  const p = codexPermissions(spec.mode);
  const args = [
    'app-server',
    '-c', `approval_policy=${JSON.stringify(p.approvalPolicy)}`,
    '-c', `sandbox_mode=${JSON.stringify(p.sandbox)}`,
  ];
  if (spec.mode === 'auto') args.push('-c', 'sandbox_workspace_write.network_access=false');
  if (spec.mcpUrl) {
    // Switchboard's own tools never need Codex's approval: start_task and share_file outside the project ask on
    // Switchboard's card instead.
    args.push(
      '-c', `mcp_servers.switchboard.url=${JSON.stringify(spec.mcpUrl)}`,
      '-c', `mcp_servers.switchboard.bearer_token_env_var=${JSON.stringify(CODEX_MCP_TOKEN_ENV)}`,
      '-c', 'mcp_servers.switchboard.default_tools_approval_mode="approve"',
    );
  }
  return args;
}

/**
 * Inherited variables a Codex process must not see: an OpenAI API key (it would bill the API, not the ChatGPT plan),
 * a parent Claude session's variables, and a token Switchboard did not give it. CODEX_HOME is kept.
 */
export function shouldRemoveFromCodexEnv(name: string): boolean {
  const n = name.toUpperCase();
  return n === 'OPENAI_API_KEY' || n === 'CODEX_API_KEY' || n === 'AZURE_OPENAI_API_KEY' || n === CODEX_MCP_TOKEN_ENV || shouldRemoveFromEnv(n);
}

export function buildCodexEnv(env: NodeJS.ProcessEnv, mcpToken?: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !shouldRemoveFromCodexEnv(k)) out[k] = v;
  if (mcpToken) out[CODEX_MCP_TOKEN_ENV] = mcpToken;
  return out;
}
