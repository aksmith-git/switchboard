import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { CommandList, SlashCommand, TaskInfo } from '@switchboard/protocol';
import { buildApi } from '../src/api/server.ts';
import { enrich, fromNames, recordTaskCommands, replaces } from '../src/commands.ts';
import { openDb } from '../src/store/db.ts';
import { Store } from '../src/store/store.ts';
import { ofType, startCoordinator, stateOf, taskEvents, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

const LOGIN = 'user@example.com';
const NO_SUCH_ID = '00000000-0000-4000-8000-000000000000';
/** What the fake Claude's commands_changed lists (testing/fake-claude.cjs). */
const NAMES = ['superpowers:brainstorming', 'review-pr', 'compact', 'context', 'usage', 'config', 'color', '__remote-workflow', 'agents'];

const cmd = (name: string, description = '', argumentHint = ''): SlashCommand => ({ name, description, argumentHint });

describe('command lists (pure)', () => {
  it('init\'s names never replace a full list; a full list replaces names; an equal list replaces nothing', () => {
    const full = { commands: [cmd('compact', 'Compact it', '<how>')], origin: 'changed' as const };
    const names = { commands: fromNames(['compact']), origin: 'init' as const };
    expect(replaces(null, names)).toBe(true);
    expect(replaces(full, names)).toBe(false);
    expect(replaces(names, full)).toBe(true);
    expect(replaces(full, { ...full, commands: [cmd('compact', 'Compact it', '<how>')] })).toBe(false);
    expect(replaces(full, { ...full, commands: [cmd('compact', 'Compact it again', '<how>')] })).toBe(true);
    expect(replaces(names, { commands: fromNames(['compact', 'context']), origin: 'init' })).toBe(true);
  });

  it('fills init\'s names in from a fuller list', () => {
    expect(enrich(fromNames(['compact', 'mine']), [cmd('compact', 'Compact it', '<how>'), cmd('other', 'x')]))
      .toEqual([cmd('compact', 'Compact it', '<how>'), cmd('mine')]);
  });

  it('records a task\'s list and the project cache, bumping the version only when the task\'s list changes', () => {
    const store = new Store(openDb(':memory:'));
    const task = store.insertTask({ threadId: store.createThread('A').id, machine: 'pc', project: 'demo', title: 't', mode: 'auto', model: null, state: 'working', source: 'user' });
    const row = () => store.getTask(task.id)!;
    expect(recordTaskCommands(store, row(), fromNames(['compact']), 'init')).toBe(true);
    expect(recordTaskCommands(store, row(), fromNames(['compact']), 'init')).toBe(false);
    expect(store.projectCommands('pc', 'demo')).toEqual({ commands: fromNames(['compact']), origin: 'init' });
    expect(recordTaskCommands(store, row(), [cmd('compact', 'Compact it')], 'changed')).toBe(true);
    expect(recordTaskCommands(store, row(), fromNames(['compact', 'context']), 'init')).toBe(false);
    expect(row().commandsVersion).toBe(2);
    expect(store.taskCommands(task.id)).toEqual({ commands: [cmd('compact', 'Compact it')], origin: 'changed' });
    expect(store.projectCommands('pc', 'demo')).toEqual({ commands: [cmd('compact', 'Compact it')], origin: 'changed' });
  });
});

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

async function setup(router = false) {
  runners.push(await startTestRunner('pc'));
  if (router) runners.push(await startTestRunner('mac', { projects: ['ios'], router: true }));
  coordinator = await startCoordinator(runners, { api: router });
  app = await buildApi(coordinator, { allowedLogins: [LOGIN], vapidPublicKey: null });
  return coordinator;
}

async function call(method: 'GET' | 'POST', url: string, payload?: object) {
  const res = await app!.inject({ method, url, payload, headers: { 'tailscale-user-login': LOGIN, 'x-switchboard-client': 'web' } });
  return { status: res.statusCode, body: res.body ? (JSON.parse(res.body) as unknown) : null };
}
const errorCode = (body: unknown) => (body as { error?: { code: string } } | null)?.error?.code;
const list = async (url: string) => (await call('GET', url)).body as CommandList;

async function newTask(c: TestCoordinator, threadId: string, prompt: string): Promise<TaskInfo> {
  const r = await call('POST', `/api/threads/${threadId}/tasks`, { machine: 'pc', project: 'demo', prompt });
  expect(r.status).toBe(201);
  const task = r.body as TaskInfo;
  await waitUntil(() => stateOf(c, task.id) === 'idle');
  return task;
}

/** Sends a message and waits for its turn to finish. */
async function say(c: TestCoordinator, taskId: string, text: string): Promise<void> {
  const turns = ofType(taskEvents(c, taskId), 'turn_done').length;
  await c.tasks.message(taskId, text, 'user');
  await waitUntil(() => ofType(taskEvents(c, taskId), 'turn_done').length > turns && stateOf(c, taskId) === 'idle');
}

describe('GET /api/tasks/:id/commands and GET /api/commands', () => {
  it('answers a task\'s own list once its Claude reports it, caches it for the project, and bumps commandsVersion', async () => {
    const c = await setup();
    const thread = c.store.createThread('t');
    const resting = c.store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 'r', mode: 'auto', model: null, state: 'asleep', source: 'user' });
    expect(await list('/api/commands?machine=pc&project=demo')).toEqual({ commands: [], source: 'none' });
    expect(await list(`/api/tasks/${resting.id}/commands`)).toEqual({ commands: [], source: 'none' });

    const task = await newTask(c, thread.id, 'hi');
    const own = await list(`/api/tasks/${task.id}/commands`);
    expect(own.source).toBe('session');
    expect(own.commands.map(x => x.name)).toEqual(NAMES);
    expect(own.commands[1]).toEqual(cmd('review-pr', 'Review a pull request (project)', '<pr-number>'));
    expect(own.commands.every(x => Object.keys(x).join() === 'name,description,argumentHint')).toBe(true);
    // Init's names (1), then commands_changed (2); every client heard of it.
    expect((await call('GET', `/api/tasks/${task.id}`)).body).toMatchObject({ commandsVersion: 2 });
    expect(c.live.some(m => m.kind === 'task' && m.task.id === task.id && m.task.commandsVersion === 2)).toBe(true);

    expect(await list('/api/commands?machine=pc&project=demo')).toEqual({ commands: own.commands, source: 'cache' });
    expect(await list(`/api/tasks/${resting.id}/commands`)).toEqual({ commands: own.commands, source: 'cache' });

    // Later inits list the names again: the full list stays, and so does the version.
    await say(c, task.id, 'again');
    expect(c.store.getTask(task.id)!.commandsVersion).toBe(2);
    expect(await list(`/api/tasks/${task.id}/commands`)).toEqual(own);
  });

  it('keeps the version when a resumed process reports the same list', async () => {
    const c = await setup();
    const task = await newTask(c, c.store.createThread('t').id, 'hi');
    const firstProc = c.store.getTask(task.id)!.procId;
    await c.tasks.stop(task.id, 'user');
    await waitUntil(() => stateOf(c, task.id) === 'stopped');
    await say(c, task.id, 'back again');
    expect(c.store.getTask(task.id)!.procId).not.toBe(firstProc);
    expect(c.store.getTask(task.id)!.commandsVersion).toBe(2);
  });

  it('keeps the lists across a coordinator restart', async () => {
    let c = await setup();
    const task = await newTask(c, c.store.createThread('t').id, 'hi');
    await app!.close();
    c = coordinator = await c.restart();
    app = await buildApi(c, { allowedLogins: [LOGIN], vapidPublicKey: null });
    expect((await list(`/api/tasks/${task.id}/commands`)).commands.map(x => x.name)).toEqual(NAMES);
    expect((await list('/api/commands?machine=pc&project=demo')).source).toBe('cache');
    expect(c.tasks.info(task.id).commandsVersion).toBe(2);
  });

  it('uses init\'s names until commands_changed arrives, filled in from the cache', async () => {
    const c = await setup();
    const thread = c.store.createThread('t');
    const quiet = await newTask(c, thread.id, 'nocommands');
    expect(await list(`/api/tasks/${quiet.id}/commands`)).toEqual({ commands: fromNames(NAMES), source: 'session' });
    expect(c.store.getTask(quiet.id)!.commandsVersion).toBe(1);
    expect(await list('/api/commands?machine=pc&project=demo')).toEqual({ commands: fromNames(NAMES), source: 'cache' });

    // Another task's full list replaces the names in the cache, and fills in the quiet task's names.
    const full = (await list(`/api/tasks/${(await newTask(c, thread.id, 'hi')).id}/commands`)).commands;
    expect(await list('/api/commands?machine=pc&project=demo')).toEqual({ commands: full, source: 'cache' });
    expect(await list(`/api/tasks/${quiet.id}/commands`)).toEqual({ commands: full, source: 'session' });
  });

  it('refuses an unknown task, machine or project, and a bad query', async () => {
    const c = await setup();
    expect([(await call('GET', `/api/tasks/${NO_SUCH_ID}/commands`)).status, (await call('GET', '/api/tasks/nope/commands')).status]).toEqual([404, 404]);
    const unknownMachine = await call('GET', '/api/commands?machine=phone&project=demo');
    expect([unknownMachine.status, errorCode(unknownMachine.body)]).toEqual([400, 'unknown_machine']);
    const unknownProject = await call('GET', '/api/commands?machine=pc&project=nope');
    expect([unknownProject.status, errorCode(unknownProject.body)]).toEqual([400, 'unknown_project']);
    for (const q of ['', '?machine=pc', '?project=demo', '?machine=PC!&project=demo', '?machine=pc&project=demo&x=1']) {
      const r = await call('GET', `/api/commands${q}`);
      expect([r.status, errorCode(r.body)], q).toEqual([400, 'bad_request']);
    }
    // A project the machine no longer lists still answers its cached list.
    c.store.setProjectCommands('pc', 'gone', { commands: [cmd('compact')], origin: 'changed' });
    expect(await list('/api/commands?machine=pc&project=gone')).toEqual({ commands: [cmd('compact')], source: 'cache' });
  });

  it('never lets a router session\'s commands touch a project\'s cache', async () => {
    const c = await setup(true);
    const before = [cmd('mine', 'From a task')];
    c.store.setProjectCommands('mac', 'ios', { commands: before, origin: 'changed' });
    const thread = c.store.createThread('t');
    await c.threads.post(thread.id, 'hello', 'refuse');
    await waitUntil(() => c.store.getRouter(thread.id)?.state === 'idle');
    expect(c.store.projectCommands('mac', 'ios')).toEqual({ commands: before, origin: 'changed' });
    expect(c.store.db.prepare('select count(*) as n from project_commands').get()).toEqual({ n: 1 });
  });
});

describe('Claude\'s own slash commands through a task', () => {
  it('/context: assistant text and a turn that costs nothing', async () => {
    const c = await setup();
    const task = await newTask(c, c.store.createThread('t').id, 'hi');
    await say(c, task.id, '/context');
    const events = taskEvents(c, task.id);
    expect(ofType(events, 'user_message').at(-1)).toMatchObject({ text: '/context' });
    expect(ofType(events, 'assistant_text').at(-1)!.text).toContain('## Context Usage');
    expect(ofType(events, 'turn_done').at(-1)).toMatchObject({ isError: false, costUsd: 0 });
    expect(c.store.getTask(task.id)!.costUsd).toBe(0.01);
  });

  it('/compact: "Compacting…" then "Compacted" notices, then its text', async () => {
    const c = await setup();
    const task = await newTask(c, c.store.createThread('t').id, 'hi');
    await say(c, task.id, '/compact');
    const events = taskEvents(c, task.id);
    const after = events.slice(events.findLastIndex(e => e.type === 'user_message'));
    expect(after.filter(e => e.type === 'notice' || e.type === 'assistant_text' || e.type === 'turn_done').map(e => e.type === 'notice' ? e.text : e.type))
      .toEqual(['Compacting…', 'Compacted', 'assistant_text', 'turn_done']);
    expect(ofType(after, 'turn_done')[0].costUsd).toBe(0);
  });

  it('/compact that ends with its turn and no closing status still says "Compacted", once, and the next one says both again', async () => {
    const c = await setup();
    const task = await newTask(c, c.store.createThread('t').id, 'hi');
    await say(c, task.id, '/compact quiet');
    await say(c, task.id, '/compact');
    const notices = taskEvents(c, task.id).filter(e => e.type === 'notice').map(e => (e.type === 'notice' ? e.text : ''));
    expect(notices.filter(n => n.startsWith('Compact'))).toEqual(['Compacting…', 'Compacted', 'Compacting…', 'Compacted']);
  });
});
