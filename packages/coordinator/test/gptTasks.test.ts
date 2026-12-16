import { afterEach, describe, expect, it } from 'vitest';
import { ofType, startCoordinator, stateOf, taskEvents, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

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
});
