import { afterEach, describe, expect, it } from 'vitest';
import { ofType, startCoordinator, stateOf, taskEvents, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';
import { gptStatus } from '../src/machines/gpt.ts';
import type { HealthInfo } from '@switchboard/protocol';

// GPT tasks: the Codex CLI through the runner's codex driver (testing/fake-codex.cjs), seen by the coordinator as
// stream-json like any task.
let runners: TestRunner[] = [];
let coordinator: TestCoordinator | null = null;
afterEach(async () => {
  await coordinator?.close();
  for (const r of runners) await r.stop();
  runners = [];
  coordinator = null;
});

async function setup(features?: string[]) {
  const pc = await startTestRunner('pc', features ? { features } : {});
  runners.push(pc);
  coordinator = await startCoordinator([pc]);
  return { c: coordinator, thread: coordinator.store.createThread('test') };
}

describe('GPT tasks', () => {
  it('runs a GPT task: starts Codex, records the reply, goes idle, and says it is GPT', async () => {
    const { c, thread } = await setup();
    const t = await c.tasks.create({ threadId: thread.id, machine: 'pc', project: 'demo', prompt: 'hello', mode: 'auto', ifOffline: 'refuse', source: 'user', agent: 'codex' });
    expect(t.agent).toBe('codex');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    const events = taskEvents(c, t.id);
    expect(ofType(events, 'turn_done')[0]).toMatchObject({ result: 'echo: hello', isError: false });
    expect(c.tasks.info(t.id).sessionId).toMatch(/^[0-9a-f-]{36}$/);
    // A Claude task has no agent field at all.
    const claude = await c.tasks.create({ threadId: thread.id, machine: 'pc', project: 'demo', prompt: 'hi', mode: 'auto', ifOffline: 'refuse', source: 'user' });
    expect('agent' in claude).toBe(false);
  });

  it('raises an approval card in Auto and runs the command once allowed', async () => {
    const { c, thread } = await setup();
    const t = await c.tasks.create({ threadId: thread.id, machine: 'pc', project: 'demo', prompt: 'run make', mode: 'auto', ifOffline: 'refuse', source: 'user', agent: 'codex' });
    await waitUntil(() => stateOf(c, t.id) === 'waiting');
    const approval = c.store.listApprovals({ taskId: t.id })[0]!;
    expect(approval).toMatchObject({ toolName: 'Bash', summary: expect.stringContaining('make') });
    await c.tasks.decide(approval.id, { decision: 'always' }, 'user');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    expect(ofType(taskEvents(c, t.id), 'turn_done').at(-1)).toMatchObject({ result: 'done' });
  });

  it('refuses a GPT task on a runner that cannot run one', async () => {
    const { c, thread } = await setup(['uploads', 'title', 'task-mcp']);
    await expect(c.tasks.create({ threadId: thread.id, machine: 'pc', project: 'demo', prompt: 'hello', mode: 'auto', ifOffline: 'refuse', source: 'user', agent: 'codex' }))
      .rejects.toThrow(/older Switchboard that cannot run GPT tasks/);
  });

  it('a message to a machine picks its AI: GPT starts a GPT task, Claude then a Claude one, each reused after', async () => {
    const { c, thread } = await setup();
    const gpt = await c.threads.post(thread.id, '@pc hello', 'refuse', undefined, [], 'user', 'codex');
    expect(gpt.target === 'task' && gpt.task.agent).toBe('codex');
    const gptId = gpt.target === 'task' ? gpt.task.id : '';
    await waitUntil(() => stateOf(c, gptId) === 'idle');
    const claude = await c.threads.post(thread.id, '@pc/demo hi', 'refuse', undefined, [], 'user', 'claude');
    expect(claude.target === 'task' && claude.task.id).not.toBe(gptId);
    expect(claude.target === 'task' && 'agent' in claude.task).toBe(false);
    const claudeId = claude.target === 'task' ? claude.task.id : '';
    await waitUntil(() => stateOf(c, claudeId) === 'idle');
    // Each AI's latest task takes the next message on it; no AI given: the latest task, whatever its AI.
    const again = await c.threads.post(thread.id, '@pc more', 'refuse', undefined, [], 'user', 'codex');
    expect(again.target === 'task' && again.task.id).toBe(gptId);
    await waitUntil(() => stateOf(c, gptId) === 'idle');
    const any = await c.threads.post(thread.id, '@pc and more', 'refuse');
    expect(any.target === 'task' && any.task.id).toBe(claudeId);
    // The router has no AI to pick.
    await expect(c.threads.post(thread.id, 'hello router', 'refuse', undefined, [], 'user', 'codex')).rejects.toThrow(/GPT is chosen for a task/);
  });

  it("a GPT task does not take Claude's default model or effort (the thread's or Settings'), only its own", async () => {
    const { c, thread } = await setup();
    c.store.patchThread(thread.id, { taskModel: 'opus', taskEffort: 'high' });
    const t = await c.tasks.create({ threadId: thread.id, machine: 'pc', project: 'demo', prompt: 'hello', mode: 'auto', ifOffline: 'refuse', source: 'user', agent: 'codex' });
    expect(c.tasks.info(t.id)).toMatchObject({ model: null, effort: null });
    const own = await c.tasks.create({ threadId: thread.id, machine: 'pc', project: 'demo', prompt: 'hi', mode: 'auto', ifOffline: 'refuse', source: 'user', agent: 'codex', model: 'gpt-5.5', effort: 'low' });
    expect(c.tasks.info(own.id)).toMatchObject({ model: 'gpt-5.5', effort: 'low' });
    const claude = await c.tasks.create({ threadId: thread.id, machine: 'pc', project: 'demo', prompt: 'hi', mode: 'auto', ifOffline: 'refuse', source: 'user' });
    expect(c.tasks.info(claude.id)).toMatchObject({ model: 'opus', effort: 'high' });
  });

  it('machine status says whether GPT can run there, and what to do when not', async () => {
    const { c } = await setup();
    expect(c.machines.status('pc').gpt).toEqual({ ready: true, problem: null });
    runners[0].codex = { ...runners[0].codex, signedIn: false };
    await c.machines.refresh('pc');
    expect(c.machines.status('pc').gpt).toEqual({ ready: false, problem: expect.stringContaining('signed out on the pc: run `codex login`') });
  });
});

describe('gptStatus', () => {
  const codex = { path: '/x/codex', version: '0.170.0', versionOk: true, minVersion: '0.165.0', signedIn: true, method: 'chatgpt' } as const;
  const health = (c: HealthInfo['codex']) => ({ codex: c }) as HealthInfo;
  it('ready, or why not: offline, an old runner, not known, missing, too old, signed out; an API key is a warning', () => {
    expect(gptStatus('pc', ['agents'], health(codex))).toEqual({ ready: true, problem: null });
    expect(gptStatus('pc', null, health(codex))).toMatchObject({ ready: false, problem: expect.stringContaining('not connected') });
    expect(gptStatus('pc', ['uploads'], health(codex))).toMatchObject({ ready: false, problem: expect.stringContaining('older Switchboard') });
    expect(gptStatus('pc', ['agents'], null)).toMatchObject({ ready: false, problem: expect.stringContaining('Not known yet') });
    expect(gptStatus('pc', ['agents'], health({ ...codex, path: null }))).toMatchObject({ ready: false, problem: expect.stringContaining('not installed on the pc') });
    expect(gptStatus('pc', ['agents'], health({ ...codex, version: '0.100.0', versionOk: false }))).toMatchObject({ ready: false, problem: 'Codex 0.100.0 on the pc is older than 0.165.0: update it there.' });
    expect(gptStatus('pc', ['agents'], health({ ...codex, signedIn: false }))).toMatchObject({ ready: false, problem: expect.stringContaining('signed out') });
    expect(gptStatus('pc', ['agents'], health({ ...codex, method: 'apikey' }))).toMatchObject({ ready: true, problem: expect.stringContaining('API key') });
  });
});
