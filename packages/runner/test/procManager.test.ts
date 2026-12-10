import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExitEvent, ProcInfo, SessionEvent } from '@switchboard/protocol';
import { RunnerError } from '../src/errors.ts';
import { ProcManager, type ProcManagerDeps } from '../src/procManager.ts';
import { fakeLocator, userLine, waitUntil } from './fake.ts';

let current: ProcManager | null = null;
afterEach(async () => { await current?.shutdown(); current = null; });

function setup(overrides: Partial<ProcManagerDeps> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'sb-pm-'));
  const projectDir = join(dataDir, 'demo');
  mkdirSync(projectDir);
  const pm = new ProcManager({
    dataDir,
    locator: fakeLocator(),
    resolveProject: name => { if (name !== 'demo') throw new RunnerError('unknown_project', name); return projectDir; },
    routerDir: null,
    env: process.env,
    platform: process.platform,
    isClaudeProcess: async () => false,
    killTree: pid => { try { process.kill(pid); } catch { /* already gone */ } },
    ...overrides,
  });
  current = pm;
  return { dataDir, projectDir, pm };
}

function collect(pm: ProcManager, procId: string) {
  const lines: Array<{ seq: number; line: string }> = [];
  const a = pm.attach(procId, 1, (seq, line) => lines.push({ seq, line }));
  lines.push(...a.replay);
  return { lines, unsubscribe: a.unsubscribe };
}

const initOf = (lines: Array<{ line: string }>) => JSON.parse(lines.find(l => l.line.includes('"subtype":"init"'))!.line);

describe('ProcManager', () => {
  it('starts Claude in the project folder and logs numbered output', async () => {
    const { pm, projectDir } = setup();
    await pm.recover();
    const { procId, sessionId } = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto' });
    const { lines } = collect(pm, procId);
    pm.send(procId, userLine('hello'));
    await waitUntil(() => lines.some(l => l.line.includes('"type":"result"')));
    expect(lines.map(l => l.seq)).toEqual(lines.map((_, i) => i + 1));
    expect(lines.at(-1)!.line).toContain('echo: hello');
    const init = initOf(lines);
    expect(init.session_id).toBe(sessionId);
    expect(init.permissionMode).toBe('auto');
    expect(realpathSync(init.cwd).toLowerCase()).toBe(realpathSync(projectDir).toLowerCase());
  });

  it('reports how many processes are running whenever that changes', async () => {
    const { pm } = setup();
    await pm.recover();
    const busy: number[] = [];
    pm.on('busy', n => busy.push(n));
    const { procId } = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto' });
    expect(busy).toEqual([1]);
    await pm.kill(procId, 2_000);
    expect(busy).toEqual([1, 0]);
  });

  it('emits the session id Claude reports', async () => {
    const { pm } = setup();
    const events: SessionEvent[] = [];
    pm.on('session', e => events.push(e));
    const { procId, sessionId } = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto' });
    pm.send(procId, userLine('hi'));
    await waitUntil(() => events.length === 1);
    expect(events[0]).toEqual({ t: 'session', procId, sessionId });
  });

  it('resumes in place with the same id and forks with a new one', async () => {
    const { pm } = setup();
    const old = '22222222-2222-4222-8222-222222222222';
    const inPlace = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', resumeSessionId: old });
    expect(inPlace.sessionId).toBe(old);
    const fork = await pm.spawn({ kind: 'task', project: 'demo', mode: 'bypass', resumeSessionId: old, fork: true });
    expect(fork.sessionId).not.toBe(old);
    const { lines } = collect(pm, fork.procId);
    pm.send(fork.procId, userLine('hi'));
    await waitUntil(() => lines.some(l => l.line.includes('"subtype":"init"')));
    const init = initOf(lines);
    expect(init.session_id).toBe(fork.sessionId);
    expect(init.permissionMode).toBe('bypassPermissions');
    expect(init.argv).toContain('--fork-session');
  });

  it('starts Claude with the model and effort asked for', async () => {
    const { pm } = setup();
    const { procId } = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', model: 'haiku', effort: 'max' });
    const { lines } = collect(pm, procId);
    pm.send(procId, userLine('config'));
    await waitUntil(() => lines.some(l => l.line.includes('"type":"result"')));
    expect(initOf(lines)).toMatchObject({ model: 'haiku', effort: 'max' });
    expect(lines.at(-1)!.line).toContain('model: haiku, effort: max');
  });

  it('refuses a fork without a session to fork', async () => {
    const { pm } = setup();
    await expect(pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', fork: true })).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('refuses an unknown project and a missing Claude install', async () => {
    const { pm } = setup();
    await expect(pm.spawn({ kind: 'task', project: 'other', mode: 'auto' })).rejects.toMatchObject({ code: 'unknown_project' });
    const none = setup({ locator: { get: async () => null } }).pm;
    await expect(none.spawn({ kind: 'task', project: 'demo', mode: 'auto' })).rejects.toMatchObject({ code: 'claude_not_found' });
  });

  it('ends a process on kill by closing stdin', async () => {
    const { pm } = setup();
    const exits: ExitEvent[] = [];
    pm.on('exit', e => exits.push(e));
    const { procId } = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto' });
    await pm.kill(procId, 5000);
    expect(exits).toHaveLength(1);
    expect(exits[0].code).toBe(0);
    const info = pm.list().find(p => p.procId === procId)!;
    expect(info.state).toBe('exited');
    expect(info.endedAt).not.toBeNull();
  });

  it('reports a crash with the end of stderr', async () => {
    const { pm } = setup();
    const exits: ExitEvent[] = [];
    pm.on('exit', e => exits.push(e));
    const { procId } = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto' });
    pm.send(procId, userLine('crash'));
    await waitUntil(() => exits.length === 1);
    expect(exits[0].code).toBe(3);
    expect(exits[0].stderrTail).toContain('boom');
    expect(() => pm.send(procId, userLine('again'))).toThrow(expect.objectContaining({ code: 'proc_exited' }));
  });

  it('only forwards Claude protocol lines', async () => {
    const { pm } = setup();
    const { procId } = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto' });
    for (const bad of ['not json', '"text"', 'null', '{"type":"shell","cmd":"rm"}']) {
      expect(() => pm.send(procId, bad), bad).toThrow(expect.objectContaining({ code: 'bad_line' }));
    }
    expect(() => pm.send('00000000-0000-4000-8000-000000000000', userLine('x'))).toThrow(expect.objectContaining({ code: 'unknown_proc' }));
  });

  it('starts a router with its MCP config and removes the temp files when it ends', async () => {
    const { pm, dataDir } = setup({ routerDir: join(mkdtempSync(join(tmpdir(), 'sb-router-')), 'routers') });
    const { procId } = await pm.spawn({
      kind: 'router', routerId: 'thread-1', systemPrompt: 'You route work.',
      mcp: { url: 'http://127.0.0.1:7700/mcp', token: 'k'.repeat(40) },
    });
    const { lines } = collect(pm, procId);
    pm.send(procId, userLine('hi'));
    await waitUntil(() => lines.some(l => l.line.includes('"subtype":"init"')));
    const argv: string[] = initOf(lines).argv;
    const mcpFile = argv[argv.indexOf('--mcp-config') + 1];
    expect(JSON.parse(readFileSync(mcpFile, 'utf8')).mcpServers.switchboard.url).toBe('http://127.0.0.1:7700/mcp');
    expect(argv[argv.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    expect(mcpFile.startsWith(join(dataDir, 'tmp'))).toBe(true);
    await pm.kill(procId, 5000);
    expect(existsSync(mcpFile)).toBe(false);
  });

  it('starts a task with its own MCP config when given one, readable only by this user, and removes it when it ends', async () => {
    const { pm, dataDir } = setup();
    const { procId } = await pm.spawn({ kind: 'task', project: 'demo', mode: 'auto', mcp: { url: 'https://mac.example.ts.net/mcp/task', token: 't'.repeat(64) } });
    const { lines } = collect(pm, procId);
    pm.send(procId, userLine('hi'));
    await waitUntil(() => lines.some(l => l.line.includes('"subtype":"init"')));
    const argv: string[] = initOf(lines).argv;
    const mcpFile = argv[argv.indexOf('--mcp-config') + 1];
    expect(mcpFile.startsWith(join(dataDir, 'tmp'))).toBe(true);
    expect(JSON.parse(readFileSync(mcpFile, 'utf8'))).toEqual({
      mcpServers: { switchboard: { type: 'http', url: 'https://mac.example.ts.net/mcp/task', headers: { Authorization: `Bearer ${'t'.repeat(64)}` } } },
    });
    if (process.platform !== 'win32') expect(statSync(mcpFile).mode & 0o777).toBe(0o600);
    expect(argv).not.toContain('--strict-mcp-config');
    await pm.kill(procId, 5000);
    expect(existsSync(mcpFile)).toBe(false);
  });

  it('refuses a router when this runner does not host routers', async () => {
    const { pm } = setup();
    await expect(pm.spawn({
      kind: 'router', routerId: 'thread-1', systemPrompt: 'x', mcp: { url: 'http://127.0.0.1:1/mcp', token: 'k'.repeat(40) },
    })).rejects.toMatchObject({ code: 'router_not_enabled' });
  });

  it('marks processes from a previous run as lost and kills leftover Claude processes', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sb-pm-'));
    const procId = '44444444-4444-4444-8444-444444444444';
    const saved: ProcInfo = {
      procId, kind: 'task', project: 'demo', routerId: null, mode: 'auto', sessionId: '55555555-5555-4555-8555-555555555555',
      pid: 999_999, startedAt: new Date().toISOString(), endedAt: null, state: 'running', exitCode: null, lastSeq: 2,
    };
    mkdirSync(join(dataDir, 'logs'), { recursive: true });
    writeFileSync(join(dataDir, 'runner-state.json'), JSON.stringify({ procs: [saved] }));
    writeFileSync(join(dataDir, 'logs', `${procId}.jsonl`), 'a\nb\n');
    const killed: number[] = [];
    const { pm } = setup({ dataDir, isClaudeProcess: async pid => pid === 999_999, killTree: pid => { killed.push(pid); } });
    await pm.recover();
    expect(pm.list()[0].state).toBe('lost');
    expect(killed).toEqual([999_999]);
    const a = pm.attach(procId, 1, () => {});
    expect(a.replay.map(x => x.line)).toEqual(['a', 'b']);
    expect(a.exited).toMatchObject({ t: 'exit', procId });
  });

  it('forgets ended processes and deletes their logs after 7 days', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'sb-pm-'));
    const procId = '66666666-6666-4666-8666-666666666666';
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString();
    const saved: ProcInfo = {
      procId, kind: 'task', project: 'demo', routerId: null, mode: 'auto', sessionId: '77777777-7777-4777-8777-777777777777',
      pid: 1, startedAt: eightDaysAgo, endedAt: eightDaysAgo, state: 'exited', exitCode: 0, lastSeq: 1,
    };
    mkdirSync(join(dataDir, 'logs'), { recursive: true });
    writeFileSync(join(dataDir, 'runner-state.json'), JSON.stringify({ procs: [saved] }));
    writeFileSync(join(dataDir, 'logs', `${procId}.jsonl`), 'a\n');
    const { pm } = setup({ dataDir });
    await pm.recover();
    expect(pm.list()).toEqual([]);
    expect(existsSync(join(dataDir, 'logs', `${procId}.jsonl`))).toBe(false);
  });
});
