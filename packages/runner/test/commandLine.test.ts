import { describe, expect, it } from 'vitest';
import { buildClaudeArgs, buildClaudeEnv } from '../src/commandLine.ts';

const S = '11111111-1111-4111-8111-111111111111';
const R = '22222222-2222-4222-8222-222222222222';

const valueAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe('buildClaudeArgs', () => {
  it('starts a new auto task with the stream-json protocol and its own session id', () => {
    const args = buildClaudeArgs({ kind: 'task', mode: 'auto', sessionId: S });
    expect(args.slice(0, 9)).toEqual([
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--include-partial-messages', '--permission-prompt-tool', 'stdio',
    ]);
    expect(valueAfter(args, '--permission-mode')).toBe('auto');
    expect(valueAfter(args, '--session-id')).toBe(S);
    expect(args).not.toContain('--resume');
  });

  it('maps bypass to bypassPermissions', () => {
    expect(valueAfter(buildClaudeArgs({ kind: 'task', mode: 'bypass', sessionId: S }), '--permission-mode')).toBe('bypassPermissions');
  });

  it('resumes in place without a new session id', () => {
    const args = buildClaudeArgs({ kind: 'task', mode: 'auto', sessionId: R, resumeSessionId: R });
    expect(valueAfter(args, '--resume')).toBe(R);
    expect(args).not.toContain('--session-id');
    expect(args).not.toContain('--fork-session');
  });

  it('forks with a new session id', () => {
    const args = buildClaudeArgs({ kind: 'task', mode: 'auto', sessionId: S, resumeSessionId: R, fork: true });
    expect(valueAfter(args, '--resume')).toBe(R);
    expect(args).toContain('--fork-session');
    expect(valueAfter(args, '--session-id')).toBe(S);
  });

  it('passes a model alias', () => {
    expect(valueAfter(buildClaudeArgs({ kind: 'task', mode: 'auto', sessionId: S, model: 'haiku' }), '--model')).toBe('haiku');
  });

  it('passes an effort level to tasks and routers, and none when it is not set', () => {
    expect(valueAfter(buildClaudeArgs({ kind: 'task', mode: 'auto', sessionId: S, effort: 'xhigh' }), '--effort')).toBe('xhigh');
    expect(valueAfter(buildClaudeArgs({ kind: 'router', sessionId: S, effort: 'low', mcpConfigFile: 'm', systemPromptFile: 'p' }), '--effort')).toBe('low');
    expect(buildClaudeArgs({ kind: 'task', mode: 'auto', sessionId: S })).not.toContain('--effort');
  });

  it('starts a router that may only use the Switchboard MCP tools', () => {
    const args = buildClaudeArgs({ kind: 'router', sessionId: S, mcpConfigFile: 'm.json', systemPromptFile: 'p.md' });
    expect(valueAfter(args, '--permission-mode')).toBe('dontAsk');
    expect(valueAfter(args, '--allowedTools')).toBe('mcp__switchboard');
    expect(valueAfter(args, '--mcp-config')).toBe('m.json');
    expect(valueAfter(args, '--append-system-prompt-file')).toBe('p.md');
    expect(args).toContain('--strict-mcp-config');
    expect(valueAfter(args, '--tools')).toBe('');
  });

  it('gives a task the Switchboard rename tools, allowed up front, alongside the user’s own MCP servers', () => {
    const args = buildClaudeArgs({ kind: 'task', mode: 'auto', sessionId: S, mcpConfigFile: 't.json' });
    expect(valueAfter(args, '--mcp-config')).toBe('t.json');
    expect(valueAfter(args, '--allowedTools')).toBe('mcp__switchboard__rename_task,mcp__switchboard__rename_thread,mcp__switchboard__share_file,mcp__switchboard__start_task,mcp__switchboard__child_tasks,mcp__switchboard__child_task_result,mcp__switchboard__stop_child_task');
    expect(args).not.toContain('--strict-mcp-config');
    expect(args).not.toContain('--tools');
    expect(valueAfter(args, '--permission-mode')).toBe('auto');
    // Without a config (an older coordinator), no MCP flags at all.
    const plain = buildClaudeArgs({ kind: 'task', mode: 'auto', sessionId: S });
    expect(plain).not.toContain('--mcp-config');
    expect(plain).not.toContain('--allowedTools');
  });
});

describe('buildClaudeEnv', () => {
  it('removes an API key and a parent session’s variables, keeps the rest, disables self-update', () => {
    const env = buildClaudeEnv({
      PATH: '/bin', anthropic_api_key: 'sk-x', CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe', CLAUDE_AGENT_SDK_VERSION: '1', CLAUDE_PID: '9',
    });
    expect(env).toEqual({ PATH: '/bin', CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Git\\bin\\bash.exe', DISABLE_AUTOUPDATER: '1' });
  });
});
