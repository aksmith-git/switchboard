import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { MessageResult } from '@switchboard/protocol';
import { buildApi } from '../src/api/server.ts';
import { startCoordinator, stateOf, threadEvents, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

const LOGIN = 'user@example.com';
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

async function setup() {
  runners.push(await startTestRunner('pc', { projects: ['demo', 'plus-live'] }));
  runners.push(await startTestRunner('mac', { projects: ['demo', 'ios'] }));
  coordinator = await startCoordinator(runners);
  app = await buildApi(coordinator, { allowedLogins: [LOGIN], vapidPublicKey: null });
  return coordinator;
}

async function post(threadId: string, body: object) {
  const res = await app!.inject({ method: 'POST', url: `/api/threads/${threadId}/messages`, payload: body, headers: { 'tailscale-user-login': LOGIN, 'x-switchboard-client': 'web' } });
  return { status: res.statusCode, body: JSON.parse(res.body) as MessageResult & { error?: { code: string; message: string } } };
}
const taskOf = (r: { body: MessageResult }) => (r.body.target === 'task' ? r.body.task : null);

describe('messages that name a project', () => {
  it('@pc/<project> starts a task in that project, then keeps using it', async () => {
    const c = await setup();
    const thread = c.store.createThread('New thread');
    const first = await post(thread.id, { text: '@pc/plus-live fix the totals' });
    expect(first.status).toBe(200);
    const task = taskOf(first)!;
    expect(task).toMatchObject({ machine: 'pc', project: 'plus-live', mode: 'auto' });
    expect(threadEvents(c, thread.id)[0]).toEqual({ type: 'user_message', text: '@pc/plus-live fix the totals', target: 'pc', bypass: false, project: 'plus-live' });
    expect(c.store.getThread(thread.id)!.title).toBe('fix the totals');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    expect(taskOf(await post(thread.id, { text: '@pc/plus-live again' }))!.id).toBe(task.id);
    // Another project gets its own task; a plain @pc then goes to the latest one.
    const demo = taskOf(await post(thread.id, { text: '@PC/Demo other' }))!;
    expect(demo).toMatchObject({ project: 'demo', machine: 'pc' });
    expect(demo.id).not.toBe(task.id);
    await waitUntil(() => stateOf(c, demo.id) === 'idle');
    expect(taskOf(await post(thread.id, { text: '@pc plain' }))!.id).toBe(demo.id);
  });

  it('@pc!/<project> starts it in Bypass mode', async () => {
    const c = await setup();
    const thread = c.store.createThread('t');
    expect(taskOf(await post(thread.id, { text: '@pc!/plus-live clean up' }))).toMatchObject({ project: 'plus-live', mode: 'bypass' });
    expect(threadEvents(c, thread.id)[0]).toMatchObject({ bypass: true, project: 'plus-live' });
  });

  it('takes the project from the body, with or without @machine', async () => {
    const c = await setup();
    const thread = c.store.createThread('t');
    expect(taskOf(await post(thread.id, { text: '@pc hello', project: 'plus-live' }))).toMatchObject({ machine: 'pc', project: 'plus-live' });
    expect(taskOf(await post(thread.id, { text: 'ship it', project: 'ios' }))).toMatchObject({ machine: 'mac', project: 'ios' });
    expect(threadEvents(c, thread.id).filter(e => e.type === 'user_message').map(e => e.type === 'user_message' && [e.text, e.target, e.project]))
      .toEqual([['@pc hello', 'pc', 'plus-live'], ['ship it', 'mac', 'ios']]);
    expect(taskOf(await post(thread.id, { text: '@mac/demo x', project: 'demo' }))).toMatchObject({ machine: 'mac', project: 'demo' });
  });

  it('refuses an unknown or unclear project before recording anything', async () => {
    const c = await setup();
    const thread = c.store.createThread('New thread');
    const cases: Array<[object, string, string]> = [
      [{ text: '@pc/nope x' }, 'unknown_project', 'the pc has no project called "nope"'],
      [{ text: '@mac/plus-live x' }, 'unknown_project', 'the mac has no project called "plus-live"'],
      [{ text: '@pc/Bad.Name x' }, 'unknown_project', '"Bad.Name" is not a project name'],
      [{ text: 'x', project: 'nope' }, 'unknown_project', 'no machine has a project called "nope"'],
      [{ text: '@pc x', project: 'ios' }, 'unknown_project', 'the pc has no project called "ios"'],
      [{ text: 'x', project: 'demo' }, 'bad_request', '"demo" is on the pc and the mac; start the message with @pc or @mac'],
      [{ text: '@pc/demo x', project: 'plus-live' }, 'bad_request', 'the message says @pc/demo but its project is "plus-live"'],
      [{ text: 'x', project: 'Bad Name' }, 'bad_request', ''],
    ];
    for (const [body, code, message] of cases) {
      const r = await post(thread.id, body);
      expect([r.status, r.body.error?.code], JSON.stringify(body)).toEqual([400, code]);
      expect(r.body.error?.message).toContain(message);
    }
    expect(threadEvents(c, thread.id)).toEqual([]);
    expect(c.store.listTasks({ threadId: thread.id })).toEqual([]);
    expect(c.store.getThread(thread.id)!.title).toBe('New thread');
  });
});
