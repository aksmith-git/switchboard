import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { CLIENT_HEADER, WEB_CLIENT, type TaskInfo, type ThreadInfo } from '@switchboard/protocol';
import { buildApi, requester } from '../src/api/server.ts';
import { openDb } from '../src/store/db.ts';
import { Store } from '../src/store/store.ts';
import { startCoordinator, stateOf, taskEvents, threadEvents, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

// Threads and tasks made through the REST API without the web app's client header are labelled as started by a script
// (a label, not a security boundary). The web app's calls, and everything they already did, stay the user's.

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
  runners.push(await startTestRunner('pc', { projects: ['demo'] }));
  runners.push(await startTestRunner('mac', { projects: ['ios'], router: true }));
  coordinator = await startCoordinator(runners);
  app = await buildApi(coordinator, { allowedLogins: [LOGIN], vapidPublicKey: null });
  return coordinator;
}

async function call<T>(method: 'GET' | 'POST' | 'PATCH', url: string, payload: object | undefined, web: boolean) {
  const res = await app!.inject({
    method, url, payload, headers: { 'tailscale-user-login': LOGIN, ...(web ? { [CLIENT_HEADER]: WEB_CLIENT } : {}) },
  });
  return { status: res.statusCode, body: JSON.parse(res.body || 'null') as T };
}

describe('who called', () => {
  it('is the user only with the web app\'s header (any case), a script otherwise', () => {
    expect(requester({ headers: { [CLIENT_HEADER]: 'web' } })).toBe('user');
    expect(requester({ headers: { [CLIENT_HEADER]: ' Web ' } })).toBe('user');
    expect(requester({ headers: {} })).toBe('script');
    expect(requester({ headers: { [CLIENT_HEADER]: 'curl' } })).toBe('script');
  });
});

describe('threads and tasks a script makes', { timeout: 60_000 }, () => {
  it('labels a thread made without the header, and not one made by the web app', async () => {
    await setup();
    const script = await call<ThreadInfo>('POST', '/api/threads', { title: 'From a script' }, false);
    const web = await call<ThreadInfo>('POST', '/api/threads', { title: 'Mine' }, true);
    expect(script.status).toBe(201);
    expect(script.body.startedBy).toBe('script');
    expect(web.body).not.toHaveProperty('startedBy');
    const list = (await call<ThreadInfo[]>('GET', '/api/threads', undefined, false)).body;
    expect(list.find(t => t.id === script.body.id)!.startedBy).toBe('script');
  });

  it('reuses only an empty thread of the same kind', async () => {
    await setup();
    const mine = (await call<ThreadInfo>('POST', '/api/threads', {}, true)).body;
    const script = await call<ThreadInfo>('POST', '/api/threads', { reuseEmpty: true }, false);
    expect(script.status).toBe(201);
    expect(script.body.id).not.toBe(mine.id);
    expect((await call<ThreadInfo>('POST', '/api/threads', { reuseEmpty: true }, true)).body.id).toBe(mine.id);
  });

  it('lets only the web app keep a script\'s thread as the user\'s own', async () => {
    await setup();
    const script = (await call<ThreadInfo>('POST', '/api/threads', {}, false)).body;
    expect((await call<{ error: { code: string } }>('PATCH', `/api/threads/${script.id}`, { startedBy: 'user' }, false)).status).toBe(403);
    const kept = await call<ThreadInfo>('PATCH', `/api/threads/${script.id}`, { startedBy: 'user' }, true);
    expect(kept.status).toBe(200);
    expect(kept.body).not.toHaveProperty('startedBy');
  });

  it('labels a task a script starts, and a message it posts, and tells the router', async () => {
    const c = await setup();
    const thread = (await call<ThreadInfo>('POST', '/api/threads', {}, true)).body;
    const task = await call<TaskInfo>('POST', `/api/threads/${thread.id}/tasks`, { machine: 'pc', project: 'demo', prompt: 'hi' }, false);
    expect(task.status).toBe(201);
    expect(task.body.source).toBe('script');
    expect(threadEvents(c, thread.id)).toContainEqual(expect.objectContaining({ type: 'task_created', taskId: task.body.id, source: 'script' }));
    await waitUntil(() => stateOf(c, task.body.id) === 'idle');
    await call('POST', `/api/tasks/${task.body.id}/messages`, { text: 'more' }, false);
    expect(taskEvents(c, task.body.id)).toContainEqual(expect.objectContaining({ type: 'user_message', text: 'more', source: 'script' }));
    // The router's notice about it says a script started it, not the user.
    await waitUntil(() => (c.store.getRouter(thread.id)?.queue ?? []).some(m => m.text.includes(task.body.id)));
    expect(c.store.getRouter(thread.id)!.queue.find(m => m.text.includes(task.body.id))!.text).toContain('started by a script');

    // A script's message to the router is recorded as one, and the router is told it is not the user's.
    const sent: string[] = [];
    const send = c.routers.send.bind(c.routers);
    c.routers.send = async (id, m) => { sent.push(m.text); return send(id, m); };
    await call('POST', `/api/threads/${thread.id}/messages`, { text: 'hello router' }, false);
    expect(threadEvents(c, thread.id)).toContainEqual(expect.objectContaining({ type: 'user_message', text: 'hello router', source: 'script' }));
    expect(sent.at(-1)).toMatch(/^\[Switchboard\] This message came from a script .*\n\nhello router$/s);
  });

  it('keeps the web app\'s own messages and tasks the user\'s', async () => {
    const c = await setup();
    const thread = (await call<ThreadInfo>('POST', '/api/threads', {}, true)).body;
    const res = await call<{ target: string; task: TaskInfo }>('POST', `/api/threads/${thread.id}/messages`, { text: '@pc hi' }, true);
    expect(res.body.task.source).toBe('user');
    expect(threadEvents(c, thread.id)[0]).not.toHaveProperty('source');
  });
});

describe('the started_by column', () => {
  it('leaves threads that were there before the user\'s', () => {
    const store = new Store(openDb(join(mkdtempSync(join(tmpdir(), 'sb-label-')), 'c.db')));
    const old = store.createThread('Before');
    expect(store.getThread(old.id)).not.toHaveProperty('startedBy');
    const script = store.createThread('Script', 'script');
    expect(store.getThread(script.id)!.startedBy).toBe('script');
    store.patchThread(script.id, { startedBy: 'user' });
    expect(store.getThread(script.id)).not.toHaveProperty('startedBy');
    store.db.close();
  });
});
