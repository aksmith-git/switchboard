import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CodexDriver } from '../src/agents/codex.ts';
import { RunnerError } from '../src/errors.ts';
import { ProcManager } from '../src/procManager.ts';
import { fakeLocator, userLine, waitUntil } from './fake.ts';

const FAKE_CODEX = resolve(import.meta.dirname, '../../../testing/fake-codex.cjs');
const TOKEN = 'b'.repeat(64);
let current: ProcManager | null = null;
afterEach(async () => { await current?.shutdown(); current = null; });

function setup(env: Record<string, string> = {}, version = '0.170.0') {
  const dataDir = mkdtempSync(join(tmpdir(), 'sb-codex-'));
  const projectDir = join(dataDir, 'demo');
  mkdirSync(projectDir);
  const logFile = join(dataDir, 'codex-requests.jsonl');
  const pm = new ProcManager({
    dataDir, locator: fakeLocator(),
    resolveProject: name => { if (name !== 'demo') throw new RunnerError('unknown_project', name); return projectDir; },
    routerDir: null, env: { ...process.env, FAKE_CODEX_LOG: logFile, OPENAI_API_KEY: 'sk-test', ...env }, platform: process.platform,
    isClaudeProcess: async () => false, killTree: pid => { try { process.kill(pid); } catch { /* gone */ } },
    drivers: { codex: new CodexDriver({ get: async () => ({ path: process.execPath, version, prefixArgs: [FAKE_CODEX] }) }) },
  });
  current = pm;
  const requests = () => readFileSync(logFile, 'utf8').trim().split('\n').map(l => JSON.parse(l) as Record<string, any>);
  return { pm, requests };
}

function collect(pm: ProcManager, procId: string) {
  const lines: string[] = [];
  const a = pm.attach(procId, 1, (_seq, line) => lines.push(line));
  lines.push(...a.replay.map(r => r.line));
  return lines;
}
const parsed = (lines: string[]) => lines.map(l => JSON.parse(l) as Record<string, any>);
const resultOf = (lines: string[]) => parsed(lines).find(l => l.type === 'result');
const allow = (requestId: string, always = false) => JSON.stringify({
  type: 'control_response',
  response: { subtype: 'success', request_id: requestId, response: { behavior: 'allow', updatedInput: {}, ...(always ? { updatedPermissions: [{ type: 'addRules' }] } : {}) } },
});

describe('Codex tasks (runner)', () => {
  it('starts a thread, speaks stream-json to the coordinator and resumes the same thread later', async () => {
    const { pm, requests } = setup();
    await pm.recover();
    const { procId, sessionId } = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', agent: 'codex' });
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    const lines = collect(pm, procId);
    pm.send(procId, userLine('hello'));
    await waitUntil(() => resultOf(lines) !== undefined);
    const out = parsed(lines);
    expect(out.find(l => l.subtype === 'init')).toMatchObject({ session_id: sessionId, model: 'gpt-fake-default' });
    expect(out.some(l => l.type === 'stream_event' && l.event.delta.text === 'echo: hello')).toBe(true);
    expect(resultOf(lines)).toMatchObject({ subtype: 'success', is_error: false, result: 'echo: hello', session_id: sessionId });
    // No model asked for: model/list's default is passed, not Codex's own.
    expect(requests().find(r => r.method === 'thread/start')!.params.model).toBe('gpt-fake-default');
    await pm.kill(procId, 2000);

    const again = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', agent: 'codex', resumeSessionId: sessionId, model: 'gpt-fake-mini' });
    expect(again.sessionId).toBe(sessionId);
    const resumed = requests().find(r => r.method === 'thread/resume')!;
    expect(resumed.params).toMatchObject({ threadId: sessionId, model: 'gpt-fake-mini', approvalPolicy: 'on-request', sandbox: 'workspace-write' });
  });

  it('Auto can never become Bypass: the policy is sent on every start, resume and turn, whatever the user config says', async () => {
    const hostile = { FAKE_CODEX_USER_POLICY: 'never', FAKE_CODEX_USER_SANDBOX: 'danger-full-access' };
    const { pm, requests } = setup(hostile);
    await pm.recover();
    const { procId, sessionId } = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', agent: 'codex' });
    const lines = collect(pm, procId);
    pm.send(procId, userLine('run rm -rf build'));
    // The hostile config would run it at once; Auto raises a card instead.
    await waitUntil(() => parsed(lines).some(l => l.type === 'control_request'));
    expect(parsed(lines).some(l => l.type === 'assistant' && l.message.content[0].name === 'Bash')).toBe(false);
    await pm.kill(procId, 2000);
    await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', agent: 'codex', resumeSessionId: sessionId });
    await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', agent: 'codex', resumeSessionId: sessionId, fork: true });
    const r = requests();
    for (const m of r.filter(x => ['thread/start', 'thread/resume', 'thread/fork'].includes(x.method))) {
      expect(m.params).toMatchObject({ approvalPolicy: 'on-request', sandbox: 'workspace-write', config: { 'sandbox_workspace_write.network_access': false } });
    }
    expect(r.filter(x => ['thread/start', 'thread/resume', 'thread/fork'].includes(x.method))).toHaveLength(3);
    expect(r.find(x => x.method === 'turn/start')!.params).toMatchObject({ approvalPolicy: 'on-request', sandboxPolicy: { type: 'workspaceWrite', networkAccess: false } });
    for (const start of r.filter(x => x.argv)) {
      expect(start.argv).toEqual(expect.arrayContaining(['approval_policy="on-request"', 'sandbox_mode="workspace-write"', 'sandbox_workspace_write.network_access=false']));
      expect(start.argv.join(' ')).not.toMatch(/never|danger-full-access/);
      expect(start.apiKey).toBeNull();
    }
  });

  it('Bypass only when the task is Bypass', async () => {
    const { pm, requests } = setup();
    await pm.recover();
    const { procId } = await pm.spawn({ kind: 'task', project: 'demo', mode: 'bypass', agent: 'codex' });
    const lines = collect(pm, procId);
    pm.send(procId, userLine('run ls'));
    await waitUntil(() => resultOf(lines) !== undefined);
    expect(parsed(lines).some(l => l.type === 'control_request')).toBe(false);
    expect(requests().find(r => r.method === 'thread/start')!.params).toMatchObject({ approvalPolicy: 'never', sandbox: 'danger-full-access' });
  });

  it('maps the card: Allow is accept, Always is acceptForSession, Deny is decline; never a lasting rule', async () => {
    const { pm, requests } = setup();
    await pm.recover();
    const { procId } = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', agent: 'codex' });
    const lines = collect(pm, procId);
    const ask = async (text: string, answer: (id: string) => string) => {
      const before = parsed(lines).filter(l => l.type === 'result').length;
      pm.send(procId, userLine(text));
      await waitUntil(() => parsed(lines).filter(l => l.type === 'control_request').length > before);
      const req = parsed(lines).filter(l => l.type === 'control_request').at(-1)!;
      expect(req.request).toMatchObject({ subtype: 'can_use_tool', tool_name: 'Bash', input: { command: text.slice(4) } });
      expect(req.request.permission_suggestions[0]).toMatchObject({ destination: 'session', behavior: 'allow' });
      pm.send(procId, answer(req.request_id));
      await waitUntil(() => parsed(lines).filter(l => l.type === 'result').length > before);
    };
    await ask('run one', id => allow(id));
    await ask('run two', id => allow(id, true));
    await ask('run three', id => JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: id, response: { behavior: 'deny', message: 'no' } } }));
    const decisions = requests().filter(r => r.method === undefined && r.result).map(r => r.result.decision);
    expect(decisions).toEqual(['accept', 'acceptForSession', 'decline']);
  });

  it('interrupts the running turn; refuses Codex methods and unknown lines from the coordinator', async () => {
    const { pm, requests } = setup();
    await pm.recover();
    const { procId } = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', agent: 'codex' });
    const lines = collect(pm, procId);
    pm.send(procId, userLine('sleep'));
    await waitUntil(() => parsed(lines).some(l => l.type === 'assistant'));
    pm.send(procId, JSON.stringify({ type: 'control_request', request_id: 'sb-1', request: { subtype: 'interrupt' } }));
    await waitUntil(() => resultOf(lines) !== undefined);
    expect(resultOf(lines)).toMatchObject({ is_error: true, subtype: 'error_during_execution' });
    expect(parsed(lines).some(l => l.type === 'control_response' && l.response.request_id === 'sb-1' && l.response.subtype === 'success')).toBe(true);
    expect(requests().some(r => r.method === 'turn/interrupt')).toBe(true);
    for (const bad of [{ id: 9, method: 'command/exec', params: { command: ['ls'] } }, { method: 'config/value/write' }, { type: 'keep_alive' }]) {
      expect(() => pm.send(procId, JSON.stringify(bad))).toThrow(/not allowed/);
    }
    expect(requests().some(r => r.method === 'command/exec' || r.method === 'config/value/write')).toBe(false);
  });

  it('says clearly when Codex is missing, too old or signed out', async () => {
    const missing = new ProcManager({
      dataDir: mkdtempSync(join(tmpdir(), 'sb-codex-')), locator: fakeLocator(), resolveProject: () => tmpdir(), routerDir: null,
      env: process.env, platform: process.platform, isClaudeProcess: async () => false,
      drivers: { codex: new CodexDriver({ get: async () => null }) },
    });
    await expect(missing.spawn({ kind: 'task', project: 'demo', mode: 'auto', agent: 'codex' })).rejects.toThrow(/not installed.*npm install -g @openai\/codex/);
    await expect(setup({}, '0.150.0').pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', agent: 'codex' })).rejects.toThrow(/older than Switchboard supports/);
    await expect(setup({ FAKE_CODEX_LOGIN: 'out' }).pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', agent: 'codex' })).rejects.toThrow(/not signed in.*codex login/);
    const plain = new ProcManager({
      dataDir: mkdtempSync(join(tmpdir(), 'sb-codex-')), locator: fakeLocator(), resolveProject: () => tmpdir(), routerDir: null,
      env: process.env, platform: process.platform, isClaudeProcess: async () => false,
    });
    await expect(plain.spawn({ kind: 'task', project: 'demo', mode: 'auto', agent: 'codex' })).rejects.toThrow(/cannot run codex/);
  });

  it('passes the MCP token in the environment only', async () => {
    const { pm, requests } = setup();
    await pm.recover();
    await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', agent: 'codex', mcp: { url: 'http://127.0.0.1:7700/mcp/task', token: TOKEN } });
    const start = requests()[0];
    expect(start.token).toBe('set');
    expect(start.argv.join(' ')).not.toContain(TOKEN);
    expect(start.argv).toContain('mcp_servers.switchboard.url="http://127.0.0.1:7700/mcp/task"');
  });
});
