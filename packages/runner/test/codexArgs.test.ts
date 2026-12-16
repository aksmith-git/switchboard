import { describe, expect, it } from 'vitest';
import { buildCodexArgs, buildCodexEnv, CODEX_MCP_TOKEN_ENV, codexPermissions } from '../src/agents/codexArgs.ts';

const valuesAfter = (args: string[], flag: string) => args.flatMap((a, i) => (a === flag ? [args[i + 1]!] : []));
const TOKEN = 'a'.repeat(64);

describe('codexPermissions', () => {
  it('Auto: asks before leaving the sandbox, which has no network', () => {
    const p = codexPermissions('auto');
    expect(p.approvalPolicy).toBe('on-request');
    expect(p.sandbox).toBe('workspace-write');
    expect(p.sandboxPolicy).toMatchObject({ type: 'workspaceWrite', networkAccess: false });
    expect(p.config).toEqual({ 'sandbox_workspace_write.network_access': false });
  });

  it('Bypass: never asks and has no sandbox', () => {
    const p = codexPermissions('bypass');
    expect(p.approvalPolicy).toBe('never');
    expect(p.sandbox).toBe('danger-full-access');
    expect(p.sandboxPolicy).toEqual({ type: 'dangerFullAccess' });
  });
});

describe('buildCodexArgs', () => {
  it('runs the app-server with the Auto settings on the command line too', () => {
    const args = buildCodexArgs({ mode: 'auto' });
    expect(args[0]).toBe('app-server');
    expect(valuesAfter(args, '-c')).toEqual([
      'approval_policy="on-request"', 'sandbox_mode="workspace-write"', 'sandbox_workspace_write.network_access=false',
    ]);
  });

  it('gives Bypass only when asked', () => {
    expect(valuesAfter(buildCodexArgs({ mode: 'bypass' }), '-c')).toEqual(['approval_policy="never"', 'sandbox_mode="danger-full-access"']);
  });

  it('adds the Switchboard MCP server by address, with the token only named, never given', () => {
    const args = buildCodexArgs({ mode: 'auto', mcpUrl: 'http://100.64.0.1:7700/mcp/task' });
    const c = valuesAfter(args, '-c');
    expect(c).toContain('mcp_servers.switchboard.url="http://100.64.0.1:7700/mcp/task"');
    expect(c).toContain(`mcp_servers.switchboard.bearer_token_env_var="${CODEX_MCP_TOKEN_ENV}"`);
    expect(c).toContain('mcp_servers.switchboard.default_tools_approval_mode="approve"');
    expect(args.join(' ')).not.toMatch(/Bearer|[a-f0-9]{32}/);
  });
});

describe('buildCodexEnv', () => {
  it('removes API keys, parent Claude variables and a stray token; keeps CODEX_HOME', () => {
    const env = buildCodexEnv({
      PATH: '/usr/bin', OPENAI_API_KEY: 'x', CODEX_API_KEY: 'y', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli',
      [CODEX_MCP_TOKEN_ENV]: 'stray', CODEX_HOME: '/home/user/.codex',
    });
    expect(env).toEqual({ PATH: '/usr/bin', CODEX_HOME: '/home/user/.codex' });
  });

  it('passes the task token in the environment', () => {
    expect(buildCodexEnv({}, TOKEN)).toEqual({ [CODEX_MCP_TOKEN_ENV]: TOKEN });
  });
});
