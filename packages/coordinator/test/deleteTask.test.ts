import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { TaskInfo } from '@switchboard/protocol';
import { buildApi } from '../src/api/server.ts';
import { buildRouterTools } from '../src/router/tools.ts';
import { taskStream } from '../src/store/store.ts';
import { startCoordinator, stateOf, threadEvents, type TestCoordinator, type TestCoordinatorOptions } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

// DELETE /api/tasks/:id: one task leaves its thread (its ⋯ menu), with its events, approvals and command list. The
// thread records task_deleted, so every client drops the task, and the router's tools no longer see it.

const LOGIN = 'user@example.com';
const runners: TestRunner[] = [];
let coordinator: TestCoordinator | null = null;
let app: FastifyInstance | null = null;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  await coordinator?.close();
  for (const r of runners.splice(0)) await r.stop();
  app = null;
  coordinator = null;
});

async function setup(opts: TestCoordinatorOptions = {}) {
  const pc = await startTestRunner('pc');
  runners.push(pc);
  coordinator = await startCoordinator(runners, opts);
  app = await buildApi(coordinator, { allowedLogins: [LOGIN], vapidPublicKey: null });
  return { c: coordinator, pc };
}

async function call(method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) {
  const res = await app!.inject({ method, url, payload, headers: { 'tailscale-user-login': LOGIN, 'x-switchboard-client': 'web' } });
  return { status: res.statusCode, body: res.body ? (JSON.parse(res.body) as Record<string, unknown>) : null };
}
const errorCode = (body: Record<string, unknown> | null) => (body?.error as { code: string } | undefined)?.code;
/** A path that is never created: a "hold" turn keeps working until it is interrupted. */
const never = () => join(mkdtempSync(join(tmpdir(), 'sb-hold-')), 'never');

async function newTask(threadId: string, prompt: string): Promise<TaskInfo> {
  const r = await call('POST', `/api/threads/${threadId}/tasks`, { machine: 'pc', project: 'demo', prompt });
  expect(r.status).toBe(201);
  return r.body as unknown as TaskInfo;
}

describe('DELETE /api/tasks/:id', () => {
  it('removes the task and its events, ends its idle process, keeps the thread and its other tasks, and tells every client', async () => {
    const { c, pc } = await setup();
    const thread = c.store.createThread('t');
    const task = await newTask(thread.id, 'hi');
    const other = c.store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 'k', mode: 'auto', model: null, state: 'stopped', source: 'user' });
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const procId = c.store.getTask(task.id)!.procId!;
    const title = c.store.getTask(task.id)!.title;

    const r = await call('DELETE', `/api/tasks/${task.id}`);
    expect(r.status).toBe(204);
    expect(pc.procs.list().find(p => p.procId === procId)!.state).toBe('exited');
    expect(c.store.getTask(task.id)).toBeNull();
    expect(c.store.readEvents(taskStream(task.id))).toEqual([]);
    expect(c.store.getThread(thread.id)).not.toBeNull();
    expect(c.store.getTask(other.id)).not.toBeNull();
    // The thread keeps task_created (its events stay contiguous) and records the delete after it.
    const events = threadEvents(c, thread.id);
    expect(events.filter(e => e.type === 'task_created')).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: 'task_deleted', taskId: task.id, title });
    expect(c.live).toContainEqual({ kind: 'thread_event', threadId: thread.id, event: expect.objectContaining({ body: { type: 'task_deleted', taskId: task.id, title } }) });
    expect(c.store.listAudit(1)[0]).toMatchObject({ action: 'task_delete', taskId: task.id, detail: `pc/demo: ${title}` });

    expect((await call('GET', `/api/tasks/${task.id}`)).status).toBe(404);
    expect((await call('GET', `/api/tasks/${task.id}/events`)).status).toBe(404);
    expect((await call('DELETE', `/api/tasks/${task.id}`)).status).toBe(404);
    expect(((await call('GET', `/api/threads/${thread.id}`)).body!.tasks as TaskInfo[]).map(t => t.id)).toEqual([other.id]);
    expect(((await call('GET', '/api/tasks')).body as unknown as TaskInfo[]).map(t => t.id)).toEqual([other.id]);
  });

  it('refuses while the task is working, and with stop=1 stops it first', async () => {
    const { c, pc } = await setup();
    const thread = c.store.createThread('t');
    const task = await newTask(thread.id, `hold ${never()}`);
    await waitUntil(() => stateOf(c, task.id) === 'working' && c.store.getTask(task.id)!.procId !== null);
    const refused = await call('DELETE', `/api/tasks/${task.id}`);
    expect([refused.status, errorCode(refused.body)]).toEqual([409, 'conflict']);
    expect(c.store.getTask(task.id)).not.toBeNull();
    expect((await call('DELETE', `/api/tasks/${task.id}?stop=2`)).status).toBe(400);
    expect((await call('DELETE', `/api/tasks/${task.id}?force=1`)).status).toBe(400);
    const procId = c.store.getTask(task.id)!.procId!;
    expect((await call('DELETE', `/api/tasks/${task.id}?stop=1`)).status).toBe(204);
    expect(pc.procs.list().find(p => p.procId === procId)!.state).toBe('exited');
    expect(c.store.getTask(task.id)).toBeNull();
  });

  it('removes a waiting task\'s approvals, and a queued task goes without starting while the next one starts', async () => {
    const { c } = await setup({ maxTasksPerMachine: 1 });
    const thread = c.store.createThread('t');
    const waiting = await newTask(thread.id, 'tool Bash {"command":"ls"}');
    await waitUntil(() => stateOf(c, waiting.id) === 'waiting');
    const queued = await newTask(thread.id, 'later');
    const next = await newTask(thread.id, 'after that');
    expect([stateOf(c, queued.id), stateOf(c, next.id)]).toEqual(['queued', 'queued']);
    const approvalId = c.store.listApprovals({ taskId: waiting.id })[0].id;

    expect((await call('DELETE', `/api/tasks/${queued.id}`)).status).toBe(204);
    expect(c.store.getTask(queued.id)).toBeNull();
    expect((await call('DELETE', `/api/tasks/${waiting.id}`)).status).toBe(409);
    expect((await call('DELETE', `/api/tasks/${waiting.id}?stop=1`)).status).toBe(204);
    expect(c.store.getApproval(approvalId)).toBeNull();
    expect(c.live.some(m => m.kind === 'approval' && m.approval.id === approvalId && m.approval.state === 'cancelled')).toBe(true);
    // Its slot is free again: the remaining queued task starts.
    await waitUntil(() => stateOf(c, next.id) === 'idle');
  });

  it('refuses while its process is on a machine that is offline; a resting task goes anyway', async () => {
    const { c, pc } = await setup();
    const thread = c.store.createThread('t');
    const task = await newTask(thread.id, 'hi');
    const resting = c.store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 'r', mode: 'auto', model: null, state: 'stopped', source: 'user' });
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    await pc.stop();
    await waitUntil(() => !c.machines.isOnline('pc'));
    const r = await call('DELETE', `/api/tasks/${task.id}?stop=1`);
    expect([r.status, errorCode(r.body)]).toEqual([409, 'offline']);
    expect(c.store.getTask(task.id)).not.toBeNull();
    expect((await call('DELETE', `/api/tasks/${resting.id}`)).status).toBe(204);
    expect(c.store.getTask(resting.id)).toBeNull();
  });

  it('refuses messages, resumes and a second delete while the task is being deleted, and tells the router nothing', async () => {
    const { c } = await setup();
    const thread = c.store.createThread('t');
    const task = await newTask(thread.id, 'hi');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const end = c.tasks.end.bind(c.tasks);
    vi.spyOn(c.tasks, 'end').mockImplementation(async (id, ms) => { await gate; return end(id, ms); });
    const outcomes: string[] = [];
    c.bus.on('outcome', o => outcomes.push(o.kind));
    const deleting = c.tasks.delete(task.id, false);
    for (const [url, body] of [[`/api/tasks/${task.id}/messages`, { text: 'x' }], [`/api/tasks/${task.id}/resume`, { prompt: 'x' }]] as const) {
      const r = await call('POST', url, body);
      expect([r.status, errorCode(r.body)], url).toEqual([409, 'deleting']);
    }
    const again = await call('DELETE', `/api/tasks/${task.id}`);
    expect([again.status, errorCode(again.body)]).toEqual([409, 'deleting']);
    release();
    await deleting;
    expect(c.store.getTask(task.id)).toBeNull();
    expect(outcomes).toEqual([]);
  });

  it('refuses while its thread is being deleted', async () => {
    const { c } = await setup();
    const thread = c.store.createThread('t');
    const task = c.store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 'r', mode: 'auto', model: null, state: 'stopped', source: 'user' });
    c.tasks.beginDelete(thread.id);
    const r = await call('DELETE', `/api/tasks/${task.id}`);
    expect([r.status, errorCode(r.body)]).toEqual([409, 'deleting']);
    c.tasks.endDelete(thread.id);
    expect((await call('DELETE', `/api/tasks/${task.id}`)).status).toBe(204);
  });

  it('leaves the task as it was when it cannot be stopped', async () => {
    const { c } = await setup({ deleteWaitMs: 300 });
    const thread = c.store.createThread('t');
    const stuck = c.store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 'stuck', mode: 'auto', model: null, state: 'starting', source: 'user' });
    const r = await call('DELETE', `/api/tasks/${stuck.id}?stop=1`);
    expect([r.status, errorCode(r.body)]).toEqual([409, 'conflict']);
    expect(c.store.getTask(stuck.id)).not.toBeNull();
    expect(threadEvents(c, thread.id).some(e => e.type === 'task_deleted')).toBe(false);
  });

  it('takes the task out of the router\'s tools', async () => {
    const { c } = await setup();
    const thread = c.store.createThread('t');
    const gone = c.store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 'gone', mode: 'auto', model: null, state: 'stopped', source: 'router' });
    const kept = c.store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 'kept', mode: 'auto', model: null, state: 'stopped', source: 'router' });
    const tools = new Map(buildRouterTools(c).map(t => [t.name, t]));
    const ctx = { threadId: thread.id };
    expect((await tools.get('list_tasks')!.run({}, ctx) as { id: string }[]).map(t => t.id)).toEqual([gone.id, kept.id]);
    expect((await call('DELETE', `/api/tasks/${gone.id}`)).status).toBe(204);
    expect((await tools.get('list_tasks')!.run({}, ctx) as { id: string }[]).map(t => t.id)).toEqual([kept.id]);
    for (const name of ['task_status', 'task_result', 'message_task', 'stop_task']) {
      const args = name === 'message_task' ? { taskId: gone.id, text: 'x' } : { taskId: gone.id };
      await expect(Promise.resolve().then(() => tools.get(name)!.run(args, ctx)), name).rejects.toMatchObject({ status: 404 });
    }
  });
});
