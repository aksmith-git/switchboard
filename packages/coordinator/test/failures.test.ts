import { afterEach, describe, expect, it } from 'vitest';
import type { CreateTask } from '../src/tasks/service.ts';
import { ofType, startCoordinator, stateOf, taskEvents, threadEvents, type TestCoordinator, type TestCoordinatorOptions } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

let runners: TestRunner[] = [];
let coordinator: TestCoordinator | null = null;
afterEach(async () => {
  await coordinator?.close();
  for (const r of runners) await r.stop();
  runners = [];
  coordinator = null;
});

async function setup(opts: TestCoordinatorOptions = {}) {
  const pc = await startTestRunner('pc');
  runners.push(pc);
  coordinator = await startCoordinator([pc], opts);
  return { c: coordinator, pc, thread: coordinator.store.createThread('test') };
}

function newTask(c: TestCoordinator, threadId: string, prompt: string, extra: Partial<CreateTask> = {}) {
  return c.tasks.create({ threadId, machine: 'pc', project: 'demo', prompt, mode: 'auto', ifOffline: 'refuse', source: 'user', ...extra });
}

const deltas = (c: TestCoordinator, id: string) => c.live.filter(m => m.kind === 'task_delta' && m.taskId === id).length;
const turns = (c: TestCoordinator, id: string) => ofType(taskEvents(c, id), 'turn_done');

describe('failure handling', () => {
  it('loses and repeats nothing when the runner connection drops mid-stream', async () => {
    const { c, thread, pc } = await setup();
    const t = await newTask(c, thread.id, 'slow 40');
    await waitUntil(() => deltas(c, t.id) >= 5);
    c.machines.link('pc').terminate();
    await waitUntil(() => stateOf(c, t.id) === 'idle', 15_000);
    const events = taskEvents(c, t.id);
    expect(turns(c, t.id)).toHaveLength(1);
    expect(ofType(events, 'assistant_text').map(e => e.text)).toEqual(['ticked']);
    const proc = pc.procs.list().find(p => p.procId === c.tasks.info(t.id).procId)!;
    expect(c.store.getTask(t.id)!.procLastSeq).toBe(proc.lastSeq);
  });

  it('marks a task interrupted when its runner restarts, and resumes the same session', async () => {
    const { c, thread, pc } = await setup();
    const t = await newTask(c, thread.id, 'slow 200');
    await waitUntil(() => deltas(c, t.id) >= 3);
    const session = c.tasks.info(t.id).sessionId;
    await pc.crash();
    await waitUntil(() => !c.machines.isOnline('pc'));
    await pc.start();
    await waitUntil(() => stateOf(c, t.id) === 'interrupted', 15_000);
    expect(c.tasks.info(t.id).detail).toContain('lost the process');
    expect(threadEvents(c, thread.id).at(-1)).toMatchObject({ type: 'task_state', state: 'interrupted' });
    expect(c.pushes.map(p => p.kind)).toContain('interrupted');
    await waitUntil(() => c.machines.isOnline('pc'));
    await c.tasks.resume(t.id, 'continue', 'user');
    await waitUntil(() => stateOf(c, t.id) === 'idle', 15_000);
    expect(c.tasks.info(t.id).sessionId).toBe(session);
    expect(turns(c, t.id).at(-1)!.result).toBe('echo: continue');
  });

  it('picks a running task back up after a coordinator restart', async () => {
    const { c, thread } = await setup();
    const t = await newTask(c, thread.id, 'slow 40');
    await waitUntil(() => deltas(c, t.id) >= 3);
    const c2 = await c.restart();
    coordinator = c2;
    await waitUntil(() => stateOf(c2, t.id) === 'idle', 15_000);
    expect(turns(c2, t.id)).toHaveLength(1);
    expect(ofType(taskEvents(c2, t.id), 'assistant_text').map(e => e.text)).toEqual(['ticked']);
  });

  it('keeps an open approval across a coordinator restart', async () => {
    const { c, thread } = await setup();
    const t = await newTask(c, thread.id, 'tool Bash {"command":"ls"}');
    await waitUntil(() => stateOf(c, t.id) === 'waiting');
    const c2 = await c.restart();
    coordinator = c2;
    const [a] = c2.store.listApprovals({ taskId: t.id, state: 'pending' });
    await c2.tasks.decide(a.id, { decision: 'allow' }, 'user');
    await waitUntil(() => stateOf(c2, t.id) === 'idle', 15_000);
    expect(ofType(taskEvents(c2, t.id), 'tool_result')[0].isError).toBe(false);
  });

  it('refuses or holds a task for an offline machine; a held task starts when the machine is back', async () => {
    const { c, thread, pc } = await setup();
    await pc.stop();
    await waitUntil(() => !c.machines.isOnline('pc'));
    await expect(newTask(c, thread.id, 'hello')).rejects.toMatchObject({ code: 'offline' });
    const held = await newTask(c, thread.id, 'hello', { ifOffline: 'hold' });
    expect(held).toMatchObject({ state: 'held', detail: 'waiting for the pc to come online' });
    await pc.start();
    await waitUntil(() => stateOf(c, held.id) === 'idle', 15_000);
    expect(turns(c, held.id)[0].result).toBe('echo: hello');
  });

  it('expires a held task when its machine does not come back in time', async () => {
    const { c, thread, pc } = await setup({ heldTaskMs: 300 });
    await pc.stop();
    await waitUntil(() => !c.machines.isOnline('pc'));
    const held = await newTask(c, thread.id, 'hello', { ifOffline: 'hold' });
    await waitUntil(() => stateOf(c, held.id) === 'expired');
    expect(c.pushes.map(p => p.kind)).toEqual(['expired']);
    expect(threadEvents(c, thread.id).at(-1)).toMatchObject({ type: 'task_state', state: 'expired' });
  });

  it('stops an idle process after the idle time and resumes it quietly on the next message', async () => {
    const { c, thread, pc } = await setup({ idleStopMs: 300 });
    const t = await newTask(c, thread.id, 'hello');
    await waitUntil(() => stateOf(c, t.id) === 'asleep', 5000);
    const first = c.tasks.info(t.id);
    expect(pc.procs.list().find(p => p.procId === first.procId)?.state).toBe('exited');
    expect(c.pushes.map(p => p.kind)).toEqual(['turn_done']);
    await c.tasks.message(t.id, 'again', 'user');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    const second = c.tasks.info(t.id);
    expect(second.procId).not.toBe(first.procId);
    expect(second.sessionId).toBe(first.sessionId);
  });

  it('queues tasks beyond the slot limit and starts them as slots free up', async () => {
    const { c, thread } = await setup({ maxTasksPerMachine: 1 });
    const a = await newTask(c, thread.id, 'slow 20');
    const b = await newTask(c, thread.id, 'hello');
    expect(b).toMatchObject({ state: 'queued', detail: 'waiting for a slot on the pc' });
    await waitUntil(() => stateOf(c, b.id) === 'idle', 15_000);
    expect(stateOf(c, a.id)).toBe('idle');
    expect(turns(c, b.id)[0].result).toBe('echo: hello');
  });

  it('refuses a runner that speaks another protocol version', async () => {
    const pc = await startTestRunner('pc');
    runners.push(pc);
    coordinator = await startCoordinator([pc], { protocolVersion: 99, waitOnline: false });
    const c = coordinator;
    await waitUntil(() => c.machines.status('pc').state === 'incompatible');
    expect(c.machines.status('pc').detail).toContain('update the pc runner');
  });
});
