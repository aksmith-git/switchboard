import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { TaskInfo, ThreadEventBody } from '@switchboard/protocol';
import { buildApi } from '../src/api/server.ts';
import { writeSettings } from '../src/push.ts';
import { ofType, startCoordinator, stateOf, taskEvents, threadEvents, type TestCoordinator, type TestCoordinatorOptions } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

const LOGIN = 'user@example.com';
const NO_SUCH_ID = '00000000-0000-4000-8000-000000000000';
const runners: TestRunner[] = [];
let coordinator: TestCoordinator | null = null;
let app: FastifyInstance | null = null;
afterEach(async () => {
  await app?.close();
  await coordinator?.close();
  for (const r of runners.splice(0)) await r.stop();
  app = null;
  coordinator = null;
});

async function setup(opts: TestCoordinatorOptions = {}, router = false) {
  const pc = await startTestRunner('pc');
  runners.push(pc);
  if (router) runners.push(await startTestRunner('mac', { projects: ['ios'], router: true }));
  coordinator = await startCoordinator(runners, { api: router, ...opts });
  app = await buildApi(coordinator, { allowedLogins: [LOGIN], vapidPublicKey: null });
  return coordinator;
}

async function call(method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: object) {
  const res = await app!.inject({ method, url, payload, headers: { 'tailscale-user-login': LOGIN, 'x-switchboard-client': 'web' } });
  return { status: res.statusCode, body: res.body ? (JSON.parse(res.body) as Record<string, unknown>) : null };
}
const errorCode = (body: Record<string, unknown> | null) => (body?.error as { code: string } | undefined)?.code;
/** How long a test waits for a Claude process to start and answer: generous, for a run with every test file at once. */
const SPAWN_WAIT = 30_000;

/** The fake Claude's reply to "config": the model the process uses now and the --effort it started with. */
const lastReply = (c: TestCoordinator, taskId: string) => ofType(taskEvents(c, taskId), 'assistant_text').at(-1)?.text;
const notices = (c: TestCoordinator, taskId: string) => ofType(taskEvents(c, taskId), 'notice').map(e => e.text);
const turns = (c: TestCoordinator, taskId: string) => ofType(taskEvents(c, taskId), 'turn_done').length;

async function newTask(threadId: string, body: Record<string, unknown> = {}): Promise<TaskInfo> {
  const r = await call('POST', `/api/threads/${threadId}/tasks`, { machine: 'pc', project: 'demo', prompt: 'config', ...body });
  expect(r.status).toBe(201);
  return r.body as unknown as TaskInfo;
}

describe('model and effort', () => {
  it('starts Claude with the task\'s own model and effort', async () => {
    const c = await setup();
    const thread = c.store.createThread('t');
    const task = await newTask(thread.id, { model: 'haiku', effort: 'xhigh' });
    expect(task).toMatchObject({ model: 'haiku', effort: 'xhigh' });
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    expect(lastReply(c, task.id)).toBe('model: haiku, effort: xhigh');
  });

  it('resolves defaults: the task, then the thread, then Settings, then the config, then Claude\'s', async () => {
    const c = await setup({ defaultModel: 'opus' });
    const thread = c.store.createThread('t');
    // Tasks only checked for what they store are created resting (no prompt), so no process starts for them: only the
    // two whose reply is read run Claude, and they are waited for with room to spare under a loaded test run.
    const resting = (body: { model?: string; effort?: 'max' } = {}) =>
      c.tasks.create({ threadId: thread.id, machine: 'pc', project: 'demo', mode: 'auto', ifOffline: 'refuse', source: 'user', ...body });
    const none = await newTask(thread.id);
    expect(none).toMatchObject({ model: 'opus', effort: null });
    await waitUntil(() => stateOf(c, none.id) === 'idle', SPAWN_WAIT);
    expect(lastReply(c, none.id)).toBe('model: opus, effort: default');

    writeSettings(c.store, { taskModel: 'sonnet', taskEffort: 'low' });
    expect(await resting()).toMatchObject({ model: 'sonnet', effort: 'low', state: 'asleep' });

    c.store.patchThread(thread.id, { taskModel: 'haiku', taskEffort: 'high' });
    const fromThread = await newTask(thread.id);
    expect(fromThread).toMatchObject({ model: 'haiku', effort: 'high' });
    expect(await resting({ model: 'fable', effort: 'max' })).toMatchObject({ model: 'fable', effort: 'max', state: 'asleep' });

    // Clearing the thread's defaults falls back to Settings again; an @pc message and a continued session use them too.
    c.store.patchThread(thread.id, { taskModel: null, taskEffort: null });
    expect(await resting()).toMatchObject({ model: 'sonnet', effort: 'low' });
    const other = c.store.createThread('other');
    const viaMessage = await c.threads.post(other.id, '@pc config', 'refuse');
    expect(viaMessage).toMatchObject({ target: 'task', task: { model: 'sonnet', effort: 'low' } });
    await waitUntil(() => stateOf(c, fromThread.id) === 'idle', SPAWN_WAIT);
    expect(lastReply(c, fromThread.id)).toBe('model: haiku, effort: high');
  }, 2 * SPAWN_WAIT + 5000);

  it('a machine default sits between the thread and the all-machines default, and only new tasks take it', async () => {
    const c = await setup();
    const thread = c.store.createThread('t');
    const resting = (machine: 'pc', body: { model?: string; effort?: 'max' } = {}) =>
      c.tasks.create({ threadId: thread.id, machine, project: 'demo', mode: 'auto', ifOffline: 'refuse', source: 'user', ...body });
    writeSettings(c.store, { taskModel: 'sonnet', taskEffort: 'low', machineDefaults: { pc: { model: 'fable', effort: null } } });
    const before = await resting('pc');
    expect(before).toMatchObject({ model: 'fable', effort: 'low' });
    // The thread's own choice and an explicit one still win.
    expect(await resting('pc', { model: 'haiku', effort: 'max' })).toMatchObject({ model: 'haiku', effort: 'max' });
    c.store.patchThread(thread.id, { taskModel: 'opus' });
    expect(await resting('pc')).toMatchObject({ model: 'opus' });
    // A later change leaves the existing task alone.
    writeSettings(c.store, { machineDefaults: { pc: { model: 'haiku', effort: 'high' } } });
    expect(c.store.getTask(before.id)).toMatchObject({ model: 'fable', effort: 'low' });
    c.store.patchThread(thread.id, { taskModel: null });
    expect(await resting('pc')).toMatchObject({ model: 'haiku', effort: 'high' });
  });

  it('switches a live task\'s model at once with set_model', async () => {
    const c = await setup();
    const thread = c.store.createThread('t');
    const task = await newTask(thread.id, { model: 'haiku' });
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const procId = c.store.getTask(task.id)!.procId;
    const r = await call('POST', `/api/tasks/${task.id}/model`, { model: 'sonnet' });
    expect([r.status, r.body?.model]).toEqual([200, 'sonnet']);
    expect(notices(c, task.id)).toEqual(['Set model to sonnet']);
    expect(c.live.some(m => m.kind === 'task' && m.task.id === task.id && m.task.model === 'sonnet')).toBe(true);
    await call('POST', `/api/tasks/${task.id}/messages`, { text: 'config' });
    await waitUntil(() => turns(c, task.id) === 2 && stateOf(c, task.id) === 'idle');
    expect(lastReply(c, task.id)).toBe('model: sonnet, effort: default');
    expect(c.store.getTask(task.id)!.procId).toBe(procId);
    // The same model again changes nothing.
    expect((await call('POST', `/api/tasks/${task.id}/model`, { model: 'sonnet' })).status).toBe(200);
    expect(notices(c, task.id)).toHaveLength(1);
    // null: Claude's default.
    expect((await call('POST', `/api/tasks/${task.id}/model`, { model: null })).body).toMatchObject({ model: null });
    await call('POST', `/api/tasks/${task.id}/messages`, { text: 'config' });
    await waitUntil(() => turns(c, task.id) === 3 && stateOf(c, task.id) === 'idle');
    expect(lastReply(c, task.id)).toBe('model: fake-default, effort: default');
  });

  it('stores the model of a task with no process for its next start', async () => {
    const c = await setup();
    const thread = c.store.createThread('t');
    const task = await newTask(thread.id);
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    await call('POST', `/api/tasks/${task.id}/stop`);
    expect(stateOf(c, task.id)).toBe('stopped');
    expect((await call('POST', `/api/tasks/${task.id}/model`, { model: 'haiku' })).body).toMatchObject({ model: 'haiku', state: 'stopped' });
    expect(notices(c, task.id)).toEqual(['Model set to haiku; it applies when the task next starts.']);
    await call('POST', `/api/tasks/${task.id}/messages`, { text: 'config' });
    await waitUntil(() => turns(c, task.id) === 2 && stateOf(c, task.id) === 'idle');
    expect(lastReply(c, task.id)).toBe('model: haiku, effort: default');
  });

  it('stores effort for the next start, and says so', async () => {
    const c = await setup();
    const thread = c.store.createThread('t');
    const task = await newTask(thread.id);
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    expect((await call('POST', `/api/tasks/${task.id}/effort`, { effort: 'max' })).body).toMatchObject({ effort: 'max', state: 'idle' });
    expect(notices(c, task.id)).toEqual(['Effort set to max; it applies when the task next starts (this process keeps its effort).']);
    await call('POST', `/api/tasks/${task.id}/messages`, { text: 'config' });
    await waitUntil(() => turns(c, task.id) === 2 && stateOf(c, task.id) === 'idle');
    expect(lastReply(c, task.id)).toBe('model: fake-default, effort: default');
    await call('POST', `/api/tasks/${task.id}/stop`);
    await call('POST', `/api/tasks/${task.id}/messages`, { text: 'config' });
    await waitUntil(() => turns(c, task.id) === 3 && stateOf(c, task.id) === 'idle');
    expect(lastReply(c, task.id)).toBe('model: fake-default, effort: max');
    expect((await call('POST', `/api/tasks/${task.id}/effort`, { effort: null })).body).toMatchObject({ effort: null });
  });

  it('refuses bad model and effort requests', async () => {
    const c = await setup();
    const thread = c.store.createThread('t');
    const task = await newTask(thread.id);
    for (const [path, body] of [
      ['model', { model: 'Bad Model' }], ['model', {}], ['model', { model: 'haiku', extra: 1 }], ['model', { model: '--x' }],
      ['effort', { effort: 'huge' }], ['effort', {}], ['effort', { effort: 'HIGH' }],
    ] as const) {
      const r = await call('POST', `/api/tasks/${task.id}/${path}`, body);
      expect([r.status, errorCode(r.body)], JSON.stringify(body)).toEqual([400, 'bad_request']);
    }
    expect((await call('POST', `/api/tasks/${NO_SUCH_ID}/model`, { model: 'haiku' })).status).toBe(404);
    expect((await call('POST', `/api/tasks/${NO_SUCH_ID}/effort`, { effort: 'low' })).status).toBe(404);
    expect((await call('POST', '/api/tasks/x/effort', { effort: 'low' })).status).toBe(404);
    for (const bad of [{ effort: 'huge' }, { model: 'Bad Model' }]) {
      const r = await call('POST', `/api/threads/${thread.id}/tasks`, { machine: 'pc', project: 'demo', prompt: 'x', ...bad });
      expect(r.status).toBe(400);
    }
  });

  it('renames a task and tells every client', async () => {
    const c = await setup();
    const thread = c.store.createThread('t');
    const task = c.store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 'Old', mode: 'auto', model: null, state: 'asleep', source: 'user' });
    const r = await call('PATCH', `/api/tasks/${task.id}`, { title: '  Fix the totals  ' });
    expect([r.status, r.body?.title]).toEqual([200, 'Fix the totals']);
    expect(c.live.filter(m => m.kind === 'task').at(-1)).toMatchObject({ kind: 'task', task: { id: task.id, title: 'Fix the totals' } });
    for (const bad of [{ title: '' }, { title: '   ' }, { title: 'x'.repeat(201) }, {}, { title: 'a', model: 'haiku' }]) {
      const res = await call('PATCH', `/api/tasks/${task.id}`, bad);
      expect([res.status, errorCode(res.body)]).toEqual([400, 'bad_request']);
    }
    expect((await call('PATCH', `/api/tasks/${NO_SUCH_ID}`, { title: 'x' })).status).toBe(404);
    expect(c.store.getTask(task.id)!.title).toBe('Fix the totals');
  });
});

describe('the router and model and effort', () => {
  const mcpLine = (name: string, args: unknown) => `mcp ${name} ${JSON.stringify(args)}`;
  const routerTexts = (c: TestCoordinator, threadId: string) =>
    threadEvents(c, threadId).filter((e): e is Extract<ThreadEventBody, { type: 'router_text' }> => e.type === 'router_text').map(e => e.text);

  it('start_task takes a model and an effort; left out, the defaults apply', async () => {
    const c = await setup({}, true);
    const thread = c.store.createThread('t');
    c.store.patchThread(thread.id, { taskModel: 'sonnet', taskEffort: 'medium' });
    await c.threads.post(thread.id, [
      mcpLine('start_task', { machine: 'pc', project: 'demo', prompt: 'config', title: 'Chosen', model: 'haiku', effort: 'low' }),
      mcpLine('start_task', { machine: 'pc', project: 'demo', prompt: 'config', title: 'Defaults' }),
    ].join('\n'), 'refuse');
    await waitUntil(() => c.store.listTasks({ threadId: thread.id }).length === 2);
    const [chosen, defaults] = c.store.listTasks({ threadId: thread.id });
    expect([chosen.title, chosen.model, chosen.effort]).toEqual(['Chosen', 'haiku', 'low']);
    expect([defaults.title, defaults.model, defaults.effort]).toEqual(['Defaults', 'sonnet', 'medium']);
    await waitUntil(() => stateOf(c, chosen.id) === 'idle');
    expect(lastReply(c, chosen.id)).toBe('model: haiku, effort: low');
    await waitUntil(() => routerTexts(c, thread.id).length > 0);
    expect(routerTexts(c, thread.id)[0]).toContain('"model": "haiku"');
    expect(routerTexts(c, thread.id)[0]).toContain('"effort": "low"');
  });

  it('start_task refuses an effort it does not know', async () => {
    const c = await setup({}, true);
    const thread = c.store.createThread('t');
    await c.threads.post(thread.id, mcpLine('start_task', { machine: 'pc', project: 'demo', prompt: 'x', effort: 'huge' }), 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).length > 0);
    expect(c.store.listTasks({ threadId: thread.id })).toEqual([]);
  });

  it('starts the router with the Settings router model and effort, from its next start', async () => {
    const c = await setup({ routerModel: 'opus' }, true);
    const thread = c.store.createThread('t');
    await c.threads.post(thread.id, 'config', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).length === 1);
    expect(routerTexts(c, thread.id)).toEqual(['model: opus, effort: default']);
    writeSettings(c.store, { routerModel: 'haiku', routerEffort: 'low' });
    const other = c.store.createThread('other');
    await c.threads.post(other.id, 'config', 'refuse');
    await waitUntil(() => routerTexts(c, other.id).length === 1);
    expect(routerTexts(c, other.id)).toEqual(['model: haiku, effort: low']);
    // The running router keeps its model until it starts again.
    await waitUntil(() => c.store.getRouter(thread.id)?.state === 'idle');
    await c.threads.post(thread.id, 'config', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).length === 2);
    expect(routerTexts(c, thread.id)[1]).toBe('model: opus, effort: default');
  });
});
