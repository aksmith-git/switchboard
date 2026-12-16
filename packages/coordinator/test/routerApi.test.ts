import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { ImportResult, MessageResult, SessionInfo, TaskInfo, ThreadInfo } from '@switchboard/protocol';
import { startCoordinator, stateOf, TEST_LOGIN, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

const runners: TestRunner[] = [];
const coordinators: TestCoordinator[] = [];
afterEach(async () => {
  for (const c of coordinators.splice(0)) await c.close();
  for (const r of runners.splice(0)) await r.stop();
});

async function setup() {
  const pc = await startTestRunner('pc', { projects: ['demo'] });
  const mac = await startTestRunner('mac', { projects: ['ios'], router: true });
  runners.push(pc, mac);
  const c = await startCoordinator([pc, mac], { api: true });
  coordinators.push(c);
  const call = async <T>(method: string, path: string, body?: unknown, login: string | null = TEST_LOGIN) => {
    const res = await fetch(`${c.apiUrl}${path}`, {
      method,
      headers: { ...(login ? { 'tailscale-user-login': login, 'x-switchboard-client': 'web' } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, json: (text ? JSON.parse(text) : null) as T };
  };
  return { pc, c, call };
}

describe('API: thread messages, the router and sessions', () => {
  it('posts a message to the router and an @pc message to a task', async () => {
    const { c, call } = await setup();
    const thread = (await call<ThreadInfo>('POST', '/api/threads', {})).json;
    expect(thread).toMatchObject({ title: 'New thread', routerState: 'none', routerQueued: 0 });
    expect((await call<MessageResult>('POST', `/api/threads/${thread.id}/messages`, { text: 'hello' })).json).toEqual({ target: 'router' });
    const direct = await call<MessageResult>('POST', `/api/threads/${thread.id}/messages`, { text: '@pc run it' });
    expect(direct.status).toBe(200);
    expect(direct.json).toMatchObject({ target: 'task', task: { machine: 'pc', project: 'demo' } });
    await waitUntil(() => c.store.getRouter(thread.id)?.state === 'idle');
    expect((await call<ThreadInfo>('POST', `/api/threads/${thread.id}/router/stop`)).json).toMatchObject({ id: thread.id, routerState: 'idle' });
  });

  it('checks the message body and the login', async () => {
    const { call } = await setup();
    const thread = (await call<ThreadInfo>('POST', '/api/threads', {})).json;
    expect((await call('POST', `/api/threads/${thread.id}/messages`, { text: '' })).status).toBe(400);
    expect((await call('POST', `/api/threads/${thread.id}/messages`, { text: 'x', extra: 1 })).status).toBe(400);
    expect((await call('POST', `/api/threads/${thread.id}/messages`, { text: '@pc' })).status).toBe(400);
    expect((await call('POST', `/api/threads/${thread.id}/messages`, { text: 'x' }, null)).status).toBe(401);
    expect((await call('POST', `/api/threads/${randomUUID()}/messages`, { text: 'x' })).status).toBe(404);
  });

  it('lists, previews and continues existing sessions', async () => {
    const { pc, c, call } = await setup();
    const id = randomUUID();
    pc.writeSession('demo', id, ['fix the order total']);
    const list = await call<SessionInfo[]>('GET', '/api/sessions?machine=pc&project=demo');
    expect(list.json).toMatchObject([{ sessionId: id, title: 'fix the order total', machine: 'pc', project: 'demo', openElsewhere: false }]);
    const preview = await call<Array<{ text: string }>>('GET', `/api/sessions/${id}?machine=pc&project=demo&limit=5`);
    expect(preview.json.map(m => m.text)).toEqual(['fix the order total']);
    const cont = await call<TaskInfo>('POST', `/api/sessions/${id}/continue`, { machine: 'pc', project: 'demo', prompt: 'carry on' });
    expect(cont.status).toBe(201);
    expect(cont.json).toMatchObject({ machine: 'pc', project: 'demo', title: 'fix the order total' });
    await waitUntil(() => stateOf(c, cont.json.id) === 'idle');
    expect(c.store.getTask(cont.json.id)).toMatchObject({ resumeSessionId: id, fork: true });
    expect((await call('GET', '/api/sessions?machine=pc')).status).toBe(400);
    expect((await call('GET', `/api/sessions/${randomUUID()}?machine=pc&project=demo`)).status).toBe(404);
  });

  it('lists Claude Code and Codex sessions for the Import screen and imports them as resting tasks', async () => {
    const { pc, c, call } = await setup();
    const claude = randomUUID();
    const codex = randomUUID();
    pc.writeSession('demo', claude, ['fix the order total'], 20);
    pc.writeCodexSession('demo', codex, ['add a dark mode', 'Done.'], 10);
    const list = await call<SessionInfo[]>('GET', '/api/import/sessions?machine=pc&project=demo');
    expect(list.json.map(s => [s.sessionId, s.agent])).toEqual([[codex, 'codex'], [claude, 'claude']]);
    const preview = await call<Array<{ text: string }>>('GET', `/api/sessions/${codex}?machine=pc&project=demo&agent=codex`);
    expect(preview.json.map(m => m.text)).toEqual(['add a dark mode', 'Done.']);
    const res = await call<ImportResult>('POST', '/api/import', { machine: 'pc', project: 'demo', sessions: [{ sessionId: claude }, { sessionId: codex, agent: 'codex' }] });
    expect(res.status).toBe(201);
    expect(res.json.tasks.map(t => [t.state, t.importedFrom?.agent])).toEqual([['asleep', 'claude'], ['asleep', 'codex']]);
    expect(c.store.getThread(res.json.threadId)!.title).toBe('Imported chats');
    expect((await call('POST', '/api/import', { machine: 'pc', project: 'demo', sessions: [] })).status).toBe(400);
    expect((await call('POST', '/api/import', { machine: 'pc', project: 'demo', sessions: [{ sessionId: 'x' }] })).status).toBe(400);
    expect((await call('POST', '/api/import', { machine: 'pc', project: 'demo', sessions: [{ sessionId: claude }], fork: false })).status).toBe(400);
    expect((await call('GET', '/api/import/sessions?machine=pc&project=nope')).status).toBe(400);
  });
});
