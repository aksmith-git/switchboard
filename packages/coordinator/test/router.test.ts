import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { TaskEventBody, ThreadEventBody } from '@switchboard/protocol';
import { startCoordinator, stateOf, taskEvents, threadEvents, type TestCoordinator, type TestCoordinatorOptions } from './coordinator.ts';
import { MAX_HELD } from '../src/router/service.ts';
import { startTestRunner, waitUntil as waitBriefly, type TestRunner } from './runners.ts';

/**
 * Most waits here are for a Claude process (a router or a task) to start and answer, which takes far longer when every
 * test file runs at once: they get 30 s, and each test twice that.
 */
const SPAWN_WAIT = 30_000;
const waitUntil = (cond: () => boolean) => waitBriefly(cond, SPAWN_WAIT);

const runners: TestRunner[] = [];
const coordinators: TestCoordinator[] = [];
afterEach(async () => {
  for (const c of coordinators.splice(0)) await c.close();
  for (const r of runners.splice(0)) await r.stop();
});

async function setup(opts: TestCoordinatorOptions = {}, pcProjects = ['demo']) {
  const pc = await startTestRunner('pc', { projects: pcProjects });
  const mac = await startTestRunner('mac', { projects: ['ios'], router: true });
  runners.push(pc, mac);
  const c = await startCoordinator([pc, mac], { api: true, initTimeoutMs: SPAWN_WAIT, ...opts });
  coordinators.push(c);
  return { pc, mac, c, thread: c.store.createThread('New thread') };
}

const routerTexts = (c: TestCoordinator, threadId: string) =>
  threadEvents(c, threadId).filter((e): e is Extract<ThreadEventBody, { type: 'router_text' }> => e.type === 'router_text').map(e => e.text);
const routerOf = (c: TestCoordinator, threadId: string) => c.store.getRouter(threadId);
const mcpLine = (name: string, args: unknown) => `mcp ${name} ${JSON.stringify(args)}`;
const tasksOf = (c: TestCoordinator, threadId: string) => c.store.listTasks({ threadId });

describe('router sessions', { timeout: 2 * SPAWN_WAIT }, () => {
  it('starts the router on the router machine for a message without a prefix and shows its reply', async () => {
    const { c, mac, thread } = await setup();
    expect(await c.threads.post(thread.id, 'hello there', 'refuse')).toEqual({ target: 'router' });
    await waitUntil(() => routerTexts(c, thread.id).length > 0);
    expect(routerTexts(c, thread.id)).toEqual(['echo: hello there']);
    await waitUntil(() => routerOf(c, thread.id)?.state === 'idle');
    const r = routerOf(c, thread.id)!;
    expect(r).toMatchObject({ machine: 'mac', queue: [] });
    expect(mac.procs.list().find(p => p.procId === r.procId)).toMatchObject({ kind: 'router', routerId: thread.id, mode: 'dontAsk' });
    expect(c.store.getThread(thread.id)).toMatchObject({ title: 'hello there', routerState: 'idle' });
    expect(threadEvents(c, thread.id)[0]).toEqual({ type: 'user_message', text: 'hello there', target: null, bypass: false });
    expect(c.live.some(m => m.kind === 'thread_delta' && m.threadId === thread.id)).toBe(true);
  });

  it('gives the router only the Switchboard tools: no Bash, Edit or Write', async () => {
    const { c, mac, thread } = await setup();
    await c.threads.post(thread.id, 'which tools', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).length > 0);
    const log = readFileSync(join(mac.dataDir, 'logs', `${routerOf(c, thread.id)!.procId}.jsonl`), 'utf8');
    const init = log.split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>).find(l => l.subtype === 'init')!;
    expect(init.tools).toEqual([
      'list_machines', 'share_file', 'list_projects', 'start_task', 'message_task', 'stop_task', 'task_status', 'list_tasks', 'task_result',
      'handoff', 'list_sessions', 'resume_session', 'rename_thread', 'cat_emote', 'rename_task',
    ].map(n => `mcp__switchboard__${n}`));
    expect(init.permissionMode).toBe('dontAsk');
  });

  it('sends a message that waited while the router machine was offline once it is back', async () => {
    const { c, mac, thread } = await setup();
    await mac.stop();
    await waitUntil(() => !c.machines.isOnline('mac'));
    await c.threads.post(thread.id, 'are you there', 'refuse');
    await waitUntil(() => routerOf(c, thread.id)?.state === 'failed');
    expect(routerOf(c, thread.id)!.detail).toContain('the mac hosts the router and it is offline');
    await mac.start();
    await waitUntil(() => routerTexts(c, thread.id).includes('echo: are you there'));
  });

  it('prefers the configured router machine, falls back to another while it is offline, and starts a new session there', async () => {
    const pc = await startTestRunner('pc', { projects: ['demo'], router: true });
    const mac = await startTestRunner('mac', { projects: ['ios'], router: true });
    runners.push(pc, mac);
    const c = await startCoordinator([mac, pc], { api: true, initTimeoutMs: SPAWN_WAIT, routerMachine: 'pc', idleStopMs: 300 });
    coordinators.push(c);
    const thread = c.store.createThread('New thread');
    await c.threads.post(thread.id, 'one', 'refuse');
    await waitUntil(() => routerOf(c, thread.id)?.state === 'asleep');
    const first = routerOf(c, thread.id)!;
    expect(first.machine).toBe('pc');
    await pc.stop();
    await waitUntil(() => !c.machines.isOnline('pc'));
    await c.threads.post(thread.id, 'two', 'refuse');
    // The new session is also given a summary of the thread, which the echo shows.
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.includes('This router session is new') && t.endsWith('two')));
    const second = routerOf(c, thread.id)!;
    expect(second.machine).toBe('mac');
    // The pc's session is not on the mac, so the mac starts a new one rather than failing to resume it.
    expect(second.sessionId).not.toBe(first.sessionId);
  });

  it('starts a task through start_task and tells the router its result', async () => {
    const { c, thread } = await setup();
    await c.threads.post(thread.id, mcpLine('start_task', { machine: 'pc', project: 'demo', prompt: 'build it', title: 'Build' }), 'refuse');
    await waitUntil(() => tasksOf(c, thread.id).length === 1);
    const task = tasksOf(c, thread.id)[0];
    expect(task).toMatchObject({ machine: 'pc', project: 'demo', title: 'Build', source: 'router', mode: 'auto' });
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.startsWith('noted:')));
    const notice = routerTexts(c, thread.id).find(t => t.startsWith('noted:'))!;
    expect(notice).toBe(`noted: [Switchboard] Task "Build" (id ${task.id}) on the pc, project demo, finished its turn.\nResult:\necho: build it`);
    expect(routerTexts(c, thread.id)[0]).toContain(`start_task: {\n  "id": "${task.id}"`);
  });

  it('starts a GPT task when asked for agent codex', async () => {
    const { c, thread } = await setup();
    await c.threads.post(thread.id, mcpLine('start_task', { machine: 'pc', project: 'demo', prompt: 'build it', title: 'Build', agent: 'codex' }), 'refuse');
    await waitUntil(() => tasksOf(c, thread.id).length === 1);
    const task = tasksOf(c, thread.id)[0];
    expect(task).toMatchObject({ agent: 'codex', source: 'router', mode: 'auto' });
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.startsWith('noted:')));
    expect(routerTexts(c, thread.id).find(t => t.startsWith('noted:'))).toContain('echo: build it');
  });

  it('list_tasks shows each task with a snippet of its last result, so the router can pick the task that knows', async () => {
    const { c, thread } = await setup();
    await c.threads.post(thread.id, mcpLine('start_task', { machine: 'pc', project: 'demo', prompt: `report ${'x'.repeat(400)}`, title: 'Report' }), 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.startsWith('noted:')));
    await c.threads.post(thread.id, mcpLine('list_tasks', {}), 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.includes('list_tasks:')));
    const listed = routerTexts(c, thread.id).find(t => t.includes('list_tasks:'))!;
    expect(listed).toContain('"title": "Report"');
    const snippet = /"lastResult": "([^"]*)"/.exec(listed)![1];
    expect(snippet.startsWith('echo: report xxx')).toBe(true);
    expect(snippet.length).toBeLessThanOrEqual(240);
    expect(snippet.endsWith('…')).toBe(true);
  });

  it('hands off to the other machine with a brief and a link to the source task', async () => {
    const { c, thread } = await setup();
    await c.threads.post(thread.id, mcpLine('start_task', { machine: 'pc', project: 'demo', prompt: 'pushed abc1234 to branch main' }), 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.startsWith('noted:')));
    const pcTask = tasksOf(c, thread.id)[0];
    await c.threads.post(thread.id, mcpLine('handoff', { fromTaskId: pcTask.id, toMachine: 'mac', project: 'ios', instructions: 'pull and build' }), 'refuse');
    await waitUntil(() => tasksOf(c, thread.id).length === 2);
    const macTask = tasksOf(c, thread.id)[1];
    expect(macTask).toMatchObject({ machine: 'mac', project: 'ios', parentTaskId: pcTask.id, source: 'router', title: 'Handoff: pull and build' });
    await waitUntil(() => stateOf(c, macTask.id) === 'idle');
    const result = c.store.lastTurnResult(macTask.id)!;
    expect(result).toContain('Handoff from the pc (project demo');
    expect(result).toContain('- Commits: abc1234');
    expect(c.store.listAudit().some(a => a.action === 'handoff' && a.taskId === macTask.id)).toBe(true);
  });

  it('allows at most maxAutoHandoffs starts per message from the user', async () => {
    const { c, thread } = await setup({ maxAutoHandoffs: 2 });
    const start = (n: number) => mcpLine('start_task', { machine: 'pc', project: 'demo', prompt: `job ${n}` });
    await c.threads.post(thread.id, [start(1), start(2), start(3)].join('\n'), 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).length > 0);
    expect(tasksOf(c, thread.id)).toHaveLength(2);
    expect(routerTexts(c, thread.id)[0]).toContain('the limit; ask the user before starting more');
  });

  it('refuses Bypass unless the user asked with "!"', async () => {
    const { c, thread } = await setup();
    await c.threads.post(thread.id, mcpLine('start_task', { machine: 'pc', project: 'demo', prompt: 'x', mode: 'bypass' }), 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).length > 0);
    expect(routerTexts(c, thread.id)[0]).toContain('Bypass mode needs the user to ask for it');
    expect(tasksOf(c, thread.id)).toHaveLength(0);
  });

  it('queues messages while the router works and answers them in order', async () => {
    const { c, thread } = await setup();
    await c.threads.post(thread.id, 'slow 20', 'refuse');
    await waitUntil(() => routerOf(c, thread.id)?.state === 'working');
    await c.threads.post(thread.id, 'second', 'refuse');
    expect(c.store.getThread(thread.id)!.routerQueued).toBe(1);
    await waitUntil(() => routerTexts(c, thread.id).length === 2);
    expect(routerTexts(c, thread.id)).toEqual(['ticked', 'echo: second']);
  });

  it('stops a working router and drops its queue', async () => {
    const { c, thread } = await setup();
    await c.threads.post(thread.id, 'slow 400', 'refuse');
    await waitUntil(() => routerOf(c, thread.id)?.state === 'working');
    await c.threads.post(thread.id, 'never sent', 'refuse');
    await c.routers.stop(thread.id);
    await waitUntil(() => routerOf(c, thread.id)?.state === 'idle');
    expect(routerOf(c, thread.id)!.queue).toEqual([]);
    expect(threadEvents(c, thread.id).some(e => e.type === 'notice' && e.text === 'Stopped the router.')).toBe(true);
    expect(threadEvents(c, thread.id).some(e => e.type === 'notice' && e.text.startsWith("The router's turn ended with an error"))).toBe(false);
  });

  it('stops an idle router and resumes the same session on the next message', async () => {
    const { c, thread } = await setup({ idleStopMs: 300 });
    await c.threads.post(thread.id, 'one', 'refuse');
    await waitUntil(() => routerOf(c, thread.id)?.state === 'asleep');
    const first = routerOf(c, thread.id)!;
    expect(first.procId).toBeNull();
    await c.threads.post(thread.id, 'two', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).length === 2);
    expect(routerOf(c, thread.id)!.sessionId).toBe(first.sessionId);
  });

  it('reports a crashed router and starts it again on the next message', async () => {
    const { c, thread } = await setup();
    await c.threads.post(thread.id, 'crash', 'refuse');
    await waitUntil(() => routerOf(c, thread.id)?.state === 'failed');
    expect(threadEvents(c, thread.id).find(e => e.type === 'router_state')).toMatchObject({ state: 'failed', detail: expect.stringContaining('code 3') });
    await c.threads.post(thread.id, 'are you back', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).includes('echo: are you back'));
  });

  it('finishes a router turn across a coordinator restart', async () => {
    const { c, thread } = await setup();
    await c.threads.post(thread.id, 'slow 30', 'refuse');
    await waitUntil(() => c.live.some(m => m.kind === 'thread_delta' && m.threadId === thread.id));
    coordinators.splice(coordinators.indexOf(c), 1);
    const c2 = await c.restart();
    coordinators.push(c2);
    await waitUntil(() => routerTexts(c2, thread.id).includes('ticked'));
    await waitUntil(() => routerOf(c2, thread.id)?.state === 'idle');
  });

  it('refuses /mcp calls without a valid router token', async () => {
    const { c } = await setup();
    const post = (auth?: string) => fetch(`${c.apiUrl}/mcp`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect((await post()).status).toBe(401);
    expect((await post('Bearer wrong')).status).toBe(401);
    expect((await fetch(`${c.apiUrl}/mcp`)).status).toBe(405);
  });
});

describe('@pc and @mac messages', { timeout: 2 * SPAWN_WAIT }, () => {
  it('start a task on the machine directly, then go to that task', async () => {
    const { c, thread } = await setup();
    const first = await c.threads.post(thread.id, '@pc build it', 'refuse');
    expect(first).toMatchObject({ target: 'task', task: { machine: 'pc', project: 'demo', source: 'user', mode: 'auto' } });
    const taskId = first.target === 'task' ? first.task.id : '';
    await waitUntil(() => stateOf(c, taskId) === 'idle');
    const second = await c.threads.post(thread.id, '@pc! and test it', 'refuse');
    expect(second).toMatchObject({ target: 'task', task: { id: taskId, mode: 'bypass' } });
    expect(threadEvents(c, thread.id)[0]).toEqual({ type: 'user_message', text: '@pc build it', target: 'pc', bypass: false });
    // The router is not started for it: the task's notices wait for the router's next message.
    await waitUntil(() => (routerOf(c, thread.id)?.queue.length ?? 0) > 0);
    expect(routerOf(c, thread.id)).toMatchObject({ state: 'none', procId: null });
    expect(c.store.getThread(thread.id)!.title).toBe('build it');
  });

  it('tell a running router when a direct task finishes a turn', async () => {
    const { c, thread } = await setup();
    await c.threads.post(thread.id, 'hello', 'refuse');
    await waitUntil(() => routerOf(c, thread.id)?.state === 'idle');
    const res = await c.threads.post(thread.id, '@pc sweep github', 'refuse');
    const taskId = res.target === 'task' ? res.task.id : '';
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.startsWith('noted:')));
    expect(routerTexts(c, thread.id).find(t => t.startsWith('noted:'))).toBe(
      `noted: [Switchboard] Task "sweep github" (id ${taskId}) on the pc, project demo, started by the user directly, finished its turn.\nResult:\necho: sweep github`);
  });

  it('hold a direct task\'s notices while the router is not running, and send them with its next message in one turn', async () => {
    const { c, mac, thread } = await setup({ idleStopMs: 300 });
    // Asleep: it ran once, then stopped when idle.
    await c.threads.post(thread.id, 'hello', 'refuse');
    await waitUntil(() => routerOf(c, thread.id)?.state === 'asleep');
    const res = await c.threads.post(thread.id, '@pc sweep github', 'refuse');
    const taskId = res.target === 'task' ? res.task.id : '';
    await waitUntil(() => (routerOf(c, thread.id)?.queue.length ?? 0) === 1);
    await waitUntil(() => stateOf(c, taskId) === 'idle');
    await new Promise(r => setTimeout(r, 300));
    expect(routerOf(c, thread.id)).toMatchObject({ state: 'asleep', procId: null, queue: [{ kind: 'notice', hold: true }] });
    expect(c.store.getThread(thread.id)!.routerQueued).toBe(0);
    expect(mac.procs.list().filter(p => p.kind === 'router' && p.state === 'running')).toEqual([]);
    expect(routerTexts(c, thread.id)).toEqual(['echo: hello']);

    await c.threads.post(thread.id, 'what did it find', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).length === 2);
    expect(routerTexts(c, thread.id)[1]).toBe(
      `noted: [Switchboard] Task "sweep github" (id ${taskId}) on the pc, project demo, started by the user directly, finished its turn.\nResult:\necho: sweep github\n\nwhat did it find`);
    await waitUntil(() => routerOf(c, thread.id)?.state !== 'working');
    expect(routerOf(c, thread.id)!.queue).toEqual([]);
  });

  it('keep only the newest held notices, and never start the router for them when a machine comes back', async () => {
    const { c, thread } = await setup();
    const res = await c.threads.post(thread.id, '@pc build it', 'refuse');
    const task = res.target === 'task' ? res.task : null;
    await waitUntil(() => stateOf(c, task!.id) === 'idle');
    for (let i = 0; i < MAX_HELD + 5; i++) c.bus.outcome({ kind: 'failed', task: { ...task!, title: `t${i}` }, summary: '' });
    await waitUntil(() => routerOf(c, thread.id)!.queue.some(m => m.text.includes(`"t${MAX_HELD + 4}"`)));
    const queue = routerOf(c, thread.id)!.queue;
    expect(queue).toHaveLength(MAX_HELD);
    expect(queue.every(m => m.hold)).toBe(true);
    expect(queue.some(m => m.text.includes('"t0"'))).toBe(false);
    c.machines.emit('online', 'mac');
    await new Promise(r => setTimeout(r, 300));
    expect(routerOf(c, thread.id)!.state).toBe('none');
  });

  it('tell the router when a task it did not start finishes a turn after it messaged that task', async () => {
    const { c, thread } = await setup();
    const first = await c.threads.post(thread.id, '@pc build it', 'refuse');
    const taskId = first.target === 'task' ? first.task.id : '';
    await waitUntil(() => stateOf(c, taskId) === 'idle');
    await c.threads.post(thread.id, mcpLine('message_task', { taskId, text: 'and test it' }), 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.startsWith('noted:')));
    expect(routerTexts(c, thread.id).find(t => t.startsWith('noted:')))
      .toBe(`noted: [Switchboard] Task "build it" (id ${taskId}) on the pc, project demo, finished its turn.\nResult:\necho: and test it`);
  });

  it('ask the router to pick the project when it is unclear, on that machine only, with Bypass allowed by "!"', async () => {
    const { c, thread } = await setup({}, ['demo', 'web']);
    const wrongMachine = mcpLine('start_task', { machine: 'mac', project: 'ios', prompt: 'x' });
    const right = mcpLine('start_task', { machine: 'pc', project: 'web', prompt: 'deploy', mode: 'bypass' });
    expect(await c.threads.post(thread.id, `@pc! ${wrongMachine}\n${right}`, 'refuse')).toEqual({ target: 'router' });
    await waitUntil(() => routerTexts(c, thread.id).length > 0);
    expect(routerTexts(c, thread.id)[0]).toContain('The user sent this message to the pc: start the task there');
    expect(tasksOf(c, thread.id)).toMatchObject([{ machine: 'pc', project: 'web', mode: 'bypass', source: 'router' }]);
  });

  it('reuse the project of an earlier task in the thread', async () => {
    const { c, thread } = await setup({}, ['demo', 'web']);
    const t = await c.tasks.create({ threadId: thread.id, machine: 'pc', project: 'web', prompt: 'first', mode: 'auto', ifOffline: 'refuse', source: 'user' });
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    await c.tasks.stop(t.id, 'user');
    c.store.updateTask(t.id, { state: 'expired' });
    const res = await c.threads.post(thread.id, '@pc again', 'refuse');
    expect(res).toMatchObject({ target: 'task', task: { project: 'web' } });
    expect(res.target === 'task' && res.task.id).not.toBe(t.id);
  });
});

describe('attachments in threads', { timeout: 2 * SPAWN_WAIT }, () => {
  const upload = (c: TestCoordinator, threadId: string, name: string, mime: string, body: string | Buffer) =>
    c.attachments.upload(threadId, name, mime, Readable.from([Buffer.from(body)]));
  // A PNG signature: binary (it has NUL bytes), so the runner counts no lines.
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const userMessages = (c: TestCoordinator, taskId: string) =>
    taskEvents(c, taskId).filter((e): e is Extract<TaskEventBody, { type: 'user_message' }> => e.type === 'user_message');

  it('@pc with attachments: the task gets them, and the thread records them without a path', async () => {
    const { c, pc, thread } = await setup();
    const a = await upload(c, thread.id, 'a.txt', 'text/plain', 'hello\n');
    const res = await c.threads.post(thread.id, '@pc look', 'refuse', 'demo', [a.id]);
    expect(res.target).toBe('task');
    const taskId = res.target === 'task' ? res.task.id : '';
    const user = userMessages(c, taskId)[0];
    expect(user.attachments).toMatchObject([{ id: a.id, name: 'a.txt', lines: 1 }]);
    expect(readFileSync(join(pc.projectDir('demo'), user.attachments![0].path!), 'utf8')).toBe('hello\n');
    const posted = threadEvents(c, thread.id)[0];
    expect(posted).toEqual({
      type: 'user_message', text: '@pc look', target: 'pc', bypass: false, project: 'demo',
      attachments: [{ id: a.id, name: 'a.txt', mime: 'text/plain', size: 6, kind: 'saved' }],
    });
    await waitUntil(() => stateOf(c, taskId) === 'idle');
  });

  it('names a new thread after its files when the message has no text', async () => {
    const { c, thread } = await setup();
    const a = await upload(c, thread.id, 'notes.txt', 'text/plain', 'x');
    const res = await c.threads.post(thread.id, '@pc', 'refuse', 'demo', [a.id]);
    expect(c.store.getThread(thread.id)!.title).toBe('notes.txt');
    if (res.target === 'task') await waitUntil(() => stateOf(c, res.task.id) === 'idle');
  });

  it('shows the router an image and lists every file with its id', async () => {
    const { c, thread } = await setup();
    const img = await upload(c, thread.id, 'p.png', 'image/png', PNG);
    const txt = await upload(c, thread.id, 'a.txt', 'text/plain', 'hello\n');
    expect(await c.threads.post(thread.id, 'what is this', 'refuse', undefined, [img.id, txt.id])).toEqual({ target: 'router' });
    await waitUntil(() => routerTexts(c, thread.id).length > 0);
    expect(routerTexts(c, thread.id)[0]).toBe(
      "got: image/png; what is this\n\nAttached files (pass their ids in start_task's or message_task's attachments to give them to a task):\n"
      + `- p.png (12 B, image/png, attached above), id ${img.id}\n- a.txt (6 B, text/plain), id ${txt.id}`,
    );
    expect(c.store.getUpload(img.id)?.sent).toBe(true);
    expect(c.store.getUpload(txt.id)?.sent).toBe(true);
  });

  it('sends no blocks to a router whose runner is too old for them, only the note', async () => {
    const pc = await startTestRunner('pc', { projects: ['demo'] });
    const mac = await startTestRunner('mac', { projects: ['ios'], router: true, features: [] });
    runners.push(pc, mac);
    const c = await startCoordinator([pc, mac], { api: true, initTimeoutMs: SPAWN_WAIT });
    coordinators.push(c);
    const thread = c.store.createThread('New thread');
    const img = await upload(c, thread.id, 'p.png', 'image/png', PNG);
    const txt = await upload(c, thread.id, 'a.txt', 'text/plain', 'hello\n');
    expect(await c.threads.post(thread.id, 'what is this', 'refuse', undefined, [img.id, txt.id])).toEqual({ target: 'router' });
    await waitUntil(() => routerTexts(c, thread.id).length > 0);
    // The fake answers "echo:" for a message with no image or document blocks.
    expect(routerTexts(c, thread.id)[0]).toBe(
      "echo: what is this\n\nAttached files (pass their ids in start_task's or message_task's attachments to give them to a task):\n"
      + `- p.png (12 B, image/png), id ${img.id}\n- a.txt (6 B, text/plain), id ${txt.id}\n`
      + '(Photos and PDFs are not shown to you: the runner on the mac needs an update to carry them.)',
    );
    expect(c.store.getUpload(img.id)?.sent).toBe(true);
  });

  it('keeps a queued router message\'s attachments until it is sent', async () => {
    const { c, thread } = await setup();
    await c.threads.post(thread.id, 'slow 20', 'refuse');
    await waitUntil(() => routerOf(c, thread.id)?.state === 'working');
    const txt = await upload(c, thread.id, 'a.txt', 'text/plain', 'x');
    await c.threads.post(thread.id, 'second', 'refuse', undefined, [txt.id]);
    expect(routerOf(c, thread.id)!.queue).toMatchObject([{ text: 'second', attachments: [{ id: txt.id, name: 'a.txt' }] }]);
    expect(c.store.getUpload(txt.id)?.sent).toBe(false);
    await waitUntil(() => routerTexts(c, thread.id).length === 2);
    expect(routerTexts(c, thread.id)[1]).toBe(
      "echo: second\n\nAttached files (pass their ids in start_task's or message_task's attachments to give them to a task):\n"
      + `- a.txt (1 B, text/plain), id ${txt.id}`,
    );
    expect(c.store.getUpload(txt.id)?.sent).toBe(true);
  });

  it('start_task and message_task give the router\'s files to tasks', async () => {
    const { c, pc, thread } = await setup();
    const a = await upload(c, thread.id, 'a.txt', 'text/plain', 'hello\n');
    await c.threads.post(thread.id, mcpLine('start_task', { machine: 'pc', project: 'demo', prompt: 'use it', attachments: [a.id] }), 'refuse');
    await waitUntil(() => tasksOf(c, thread.id).length === 1);
    const task = tasksOf(c, thread.id)[0];
    const user = userMessages(c, task.id)[0];
    expect(user).toMatchObject({ text: 'use it', source: 'router', attachments: [{ id: a.id, name: 'a.txt', lines: 1 }] });
    expect(user.attachments![0].path).toMatch(/^\.switchboard\/uploads\//);
    expect(readFileSync(join(pc.projectDir('demo'), user.attachments![0].path!), 'utf8')).toBe('hello\n');
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.startsWith('noted:')));
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const b = await upload(c, thread.id, 'b.txt', 'text/plain', 'more\n');
    await c.threads.post(thread.id, mcpLine('message_task', { taskId: task.id, text: '', attachments: [b.id] }), 'refuse');
    await waitUntil(() => userMessages(c, task.id).length === 2);
    expect(userMessages(c, task.id)[1]).toMatchObject({ text: '', source: 'router', attachments: [{ id: b.id, name: 'b.txt' }] });
    // Let the task's turn and the router's notice of it finish before the coordinator closes.
    await waitUntil(() => routerTexts(c, thread.id).filter(t => t.startsWith('noted:')).length === 2);
    await waitUntil(() => stateOf(c, task.id) === 'idle' && routerOf(c, thread.id)?.state === 'idle');
  });

  it('refuses an attachment from another thread in start_task', async () => {
    const { c, thread } = await setup();
    const other = c.store.createThread('other');
    const a = await upload(c, other.id, 'a.txt', 'text/plain', 'x');
    await c.threads.post(thread.id, mcpLine('start_task', { machine: 'pc', project: 'demo', prompt: 'use it', attachments: [a.id] }), 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).length > 0);
    expect(routerTexts(c, thread.id)[0]).toMatch(/^router: start_task: .*not found/);
    expect(tasksOf(c, thread.id)).toHaveLength(0);
  });

  it('deletes a thread\'s uploads and their files with the thread', async () => {
    const { c, thread } = await setup();
    const a = await upload(c, thread.id, 'a.txt', 'text/plain', 'x');
    const file = join(dirname(c.dbFile), 'uploads', a.id);
    expect(existsSync(file)).toBe(true);
    await c.threads.delete(thread.id, false);
    expect(c.store.threadUploads(thread.id)).toEqual([]);
    expect(existsSync(file)).toBe(false);
  });

  it('finishes a delete and tells every client when an upload\'s file cannot be removed', async () => {
    const logs: string[] = [];
    const { c, thread } = await setup({ log: m => logs.push(m) });
    const a = await upload(c, thread.id, 'a.txt', 'text/plain', 'x');
    // A folder with a file in it where the upload's file was: removing it fails.
    const file = join(dirname(c.dbFile), 'uploads', a.id);
    rmSync(file);
    mkdirSync(file);
    writeFileSync(join(file, 'inside'), 'x');
    await c.threads.delete(thread.id, false);
    expect(c.store.getThread(thread.id)).toBeNull();
    expect(c.live.some(m => m.kind === 'thread_deleted' && m.threadId === thread.id)).toBe(true);
    expect(logs.some(l => l.startsWith(`could not delete upload ${a.id}`))).toBe(true);
  });

  it('drops a router message whose file is gone, says so, and lets the router sleep', async () => {
    const { c, thread } = await setup({ idleStopMs: 300 });
    const a = await upload(c, thread.id, 'p.png', 'image/png', PNG);
    rmSync(join(dirname(c.dbFile), 'uploads', a.id));
    await c.threads.post(thread.id, 'look', 'refuse', undefined, [a.id]);
    await waitUntil(() => routerOf(c, thread.id)?.state === 'asleep');
    expect(routerOf(c, thread.id)!.queue).toEqual([]);
    expect(threadEvents(c, thread.id).some(e => e.type === 'notice' && e.text.includes('one of its files is gone'))).toBe(true);
    await c.threads.post(thread.id, 'still there', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).includes('echo: still there'));
  });

  it('keeps a router message first in the queue when its files cannot be read for another reason', async () => {
    const { c, thread } = await setup();
    const a = await upload(c, thread.id, 'p.png', 'image/png', PNG);
    const blocks = c.attachments.blocks.bind(c.attachments);
    c.attachments.blocks = () => { throw Object.assign(new Error('the disk is busy'), { code: 'EBUSY' }); };
    await c.threads.post(thread.id, 'look', 'refuse', undefined, [a.id]);
    await waitUntil(() => routerOf(c, thread.id)?.detail === 'a message did not reach the router: the disk is busy');
    expect(routerOf(c, thread.id)).toMatchObject({ state: 'idle', queue: [{ text: 'look' }] });
    expect(c.store.getUpload(a.id)?.sent).toBe(false);
    c.attachments.blocks = blocks;
    await c.threads.post(thread.id, 'and this', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).length === 2);
    expect(routerTexts(c, thread.id)[0]).toMatch(/^got: image\/png; look\n\nAttached files/);
    expect(routerTexts(c, thread.id)[1]).toBe('echo: and this');
    expect(c.store.getUpload(a.id)?.sent).toBe(true);
  });
});

describe('router placement, failover and fail-back', { timeout: 3 * SPAWN_WAIT }, () => {
  const notices = (c: TestCoordinator, id: string) =>
    threadEvents(c, id).filter((e): e is Extract<ThreadEventBody, { type: 'notice' }> => e.type === 'notice').map(e => e.text);

  /** Two router-capable machines, the pc the default. */
  async function both(opts: TestCoordinatorOptions = {}) {
    const pc = await startTestRunner('pc', { projects: ['demo'], router: true });
    const mac = await startTestRunner('mac', { projects: ['ios'], router: true });
    runners.push(pc, mac);
    const c = await startCoordinator([mac, pc], { api: true, initTimeoutMs: SPAWN_WAIT, routerMachine: 'pc', idleStopMs: 300, routerSweepMs: 100, ...opts });
    coordinators.push(c);
    return { pc, mac, c, thread: c.store.createThread('New thread') };
  }

  it('seeds the default router machine in Settings from the config, once; Settings rules after that', async () => {
    const { c, thread } = await both();
    expect(c.store.getKv<{ routerMachine: string | null }>('settings')!.routerMachine).toBe('pc');
    await c.threads.post(thread.id, 'one', 'refuse');
    await waitUntil(() => routerOf(c, thread.id)?.machine === 'pc' && routerOf(c, thread.id)?.state === 'asleep');
    const res = await fetch(`${c.apiUrl}/api/settings`, {
      method: 'PUT', headers: { 'content-type': 'application/json', 'tailscale-user-login': 'user@example.com' }, body: JSON.stringify({ routerMachine: 'mac' }),
    });
    expect(res.status).toBe(200);
    // A router that was asleep starts on the new default, as a fresh session, and says so.
    await c.threads.post(thread.id, 'two', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.includes('echo:') && t.includes('two')));
    expect(routerOf(c, thread.id)!.machine).toBe('mac');
    expect(notices(c, thread.id).some(t => t.includes('moved from the pc to the mac'))).toBe(true);
    const bad = await fetch(`${c.apiUrl}/api/settings`, {
      method: 'PUT', headers: { 'content-type': 'application/json', 'tailscale-user-login': 'user@example.com' }, body: JSON.stringify({ routerMachine: 'nope' }),
    });
    expect(bad.status).toBe(400);
  });

  it('falls back to the other machine while the default has Claude signed out, and tells the new session what was said', async () => {
    const { c, pc, thread } = await both();
    await c.threads.post(thread.id, 'remember the walnut', 'refuse');
    await waitUntil(() => routerOf(c, thread.id)?.state === 'asleep');
    expect(routerOf(c, thread.id)!.machine).toBe('pc');
    pc.signedIn = false;
    await c.machines.refresh('pc');
    expect(c.machines.status('pc').state).toBe('needs_login');
    await c.threads.post(thread.id, 'who is there', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.includes('who is there')));
    expect(routerOf(c, thread.id)!.machine).toBe('mac');
    expect(notices(c, thread.id).some(t => t.includes('Claude is signed out on the pc'))).toBe(true);
    // The echo shows what the new session was sent: the summary, with the earlier message in it.
    const reply = routerTexts(c, thread.id).find(t => t.includes('who is there'))!;
    expect(reply).toContain('remember the walnut');
    expect(reply).toContain('This router session is new');
  });

  it('falls back while the default is at a usage limit, and goes back when it is not', async () => {
    const { c, thread } = await both();
    const limit = (status: string) => c.usage.update('pc', {
      status: status === 'rejected' ? 'rejected' : 'allowed', resetsAt: null, rateLimitType: null,
      unifiedWindows: { five_hour: { status, utilization: status === 'rejected' ? 1 : 0.1, resetsAt: Math.floor(Date.now() / 1000) + 3600 } },
    } as never);
    limit('rejected');
    expect(c.usage.limited('pc')).not.toBeNull();
    await c.threads.post(thread.id, 'one', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).includes('echo: one'));
    expect(routerOf(c, thread.id)!.machine).toBe('mac');
    // The pc is usable again: the idle router on the mac is ended at once (nothing queued), and the next message goes back.
    limit('allowed');
    expect(c.usage.limited('pc')).toBeNull();
    await waitUntil(() => routerOf(c, thread.id)?.state === 'asleep');
    await c.threads.post(thread.id, 'two', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.includes('two')));
    expect(routerOf(c, thread.id)!.machine).toBe('pc');
    expect(notices(c, thread.id).some(t => t.includes('moved from the mac to the pc, your default machine'))).toBe(true);
  });

  it('puts a message whose turn failed with a sign-in error on the other machine instead of losing it', async () => {
    const { c, thread } = await both();
    // The pc is the default and looks fine, but Claude there is signed out: its first turn fails with the login error.
    await c.threads.post(thread.id, 'login', 'refuse');
    await waitUntil(() => c.machines.status('pc').state === 'needs_login' || routerOf(c, thread.id)?.machine === 'mac');
    await waitUntil(() => routerOf(c, thread.id)?.machine === 'mac' && routerOf(c, thread.id)?.state !== 'starting');
    expect(notices(c, thread.id).some(t => t.includes('moved from the pc to the mac'))).toBe(true);
  });

  it('keeps a router where it is when no default is set and its machine is fine', async () => {
    const { c, thread } = await both({ routerMachine: null });
    await c.threads.post(thread.id, 'one', 'refuse');
    await waitUntil(() => routerOf(c, thread.id)?.state === 'asleep');
    const first = routerOf(c, thread.id)!.machine;
    await c.threads.post(thread.id, 'two', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.includes('two')));
    expect(routerOf(c, thread.id)!.machine).toBe(first);
    expect(notices(c, thread.id).filter(t => t.includes('moved')).length).toBe(0);
  });
});
