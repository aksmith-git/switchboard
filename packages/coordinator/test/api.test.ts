import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { ApprovalInfo, MachineStatus, StoredEvent, TaskEventBody, TaskInfo, ThreadInfo } from '@switchboard/protocol';
import { buildApi } from '../src/api/server.ts';
import { threadStream } from '../src/store/store.ts';
import { ofType, startCoordinator, stateOf, taskEvents, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

const LOGIN = 'user@example.com';
const NO_SUCH_ID = '00000000-0000-4000-8000-000000000000';
let runner: TestRunner | null = null;
let coordinator: TestCoordinator | null = null;
let app: FastifyInstance | null = null;
afterEach(async () => {
  await app?.close();
  await coordinator?.close();
  await runner?.stop();
  app = null;
  coordinator = null;
  runner = null;
});

async function setup() {
  runner = await startTestRunner('pc');
  coordinator = await startCoordinator([runner]);
  app = await buildApi(coordinator, { allowedLogins: [LOGIN], vapidPublicKey: 'BPublicKey' });
  return coordinator;
}

async function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: object, login: string | null = LOGIN) {
  const res = await app!.inject({ method, url, payload, headers: login ? { 'tailscale-user-login': login, 'x-switchboard-client': 'web' } : {} });
  return { status: res.statusCode, body: res.body ? (JSON.parse(res.body) as Record<string, unknown>) : null, json: <T>() => JSON.parse(res.body) as T };
}

const errorCode = (body: Record<string, unknown> | null) => (body?.error as { code: string } | undefined)?.code;

async function newTask(threadId: string, prompt: string): Promise<TaskInfo> {
  const r = await call('POST', `/api/threads/${threadId}/tasks`, { machine: 'pc', project: 'demo', prompt });
  expect(r.status).toBe(201);
  return r.body as unknown as TaskInfo;
}

describe('client API', () => {
  it('checks the tailscale serve login on every request', async () => {
    await setup();
    const none = await call('GET', '/api/machines', undefined, null);
    expect([none.status, errorCode(none.body)]).toEqual([401, 'not_signed_in']);
    const other = await call('GET', '/api/machines', undefined, 'mallory@example.com');
    expect([other.status, errorCode(other.body)]).toEqual([403, 'forbidden']);
    expect((await call('GET', '/api/machines', undefined, 'User@Example.com')).status).toBe(200);
    expect((await call('GET', '/api/nothing-here', undefined, null)).status).toBe(401);
    const missing = await call('GET', '/api/nothing-here');
    expect([missing.status, errorCode(missing.body)]).toEqual([404, 'not_found']);
  });

  it('lists machines and projects', async () => {
    await setup();
    const machines = (await call('GET', '/api/machines')).json<MachineStatus[]>();
    expect(machines).toMatchObject([{ name: 'pc', state: 'online', projects: ['demo'] }]);
    expect((await call('GET', '/api/projects')).body).toEqual([{ name: 'demo', machines: ['pc'] }]);
  });

  it('creates a thread and a task, and pages through the events', async () => {
    const c = await setup();
    const created = await call('POST', '/api/threads', { title: 'Fix login' });
    expect(created.status).toBe(201);
    const thread = created.body as unknown as ThreadInfo;
    expect((await call('GET', '/api/threads')).json<ThreadInfo[]>().map(t => t.title)).toEqual(['Fix login']);
    const task = await newTask(thread.id, 'hello');
    expect(task).toMatchObject({ state: 'starting', mode: 'auto', machine: 'pc', source: 'user' });
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const detail = (await call('GET', `/api/threads/${thread.id}`)).json<{ thread: ThreadInfo; tasks: TaskInfo[] }>();
    expect(detail.tasks.map(t => [t.id, t.state])).toEqual([[task.id, 'idle']]);
    const first = (await call('GET', `/api/tasks/${task.id}/events?after=0&limit=2`)).json<{ events: StoredEvent<TaskEventBody>[]; lastSeq: number }>();
    expect(first.events.map(e => e.seq)).toEqual([1, 2]);
    expect(first.lastSeq).toBeGreaterThan(2);
    const rest = (await call('GET', `/api/tasks/${task.id}/events?after=2`)).json<{ events: StoredEvent<TaskEventBody>[] }>();
    expect(rest.events[0].seq).toBe(3);
    const threadEvents = (await call('GET', `/api/threads/${thread.id}/events`)).json<{ events: StoredEvent<{ type: string }>[] }>();
    expect(threadEvents.events.map(e => e.body.type)).toEqual(['task_created', 'task_state']);
    expect((await call('GET', `/api/tasks/${task.id}`)).body).toMatchObject({ id: task.id, state: 'idle' });
  });

  it('renames a thread and tells every client, without reordering the list', async () => {
    const c = await setup();
    const old = c.store.createThread('Old');
    const t = c.store.createThread('New thread');
    const renamed = await call('PATCH', `/api/threads/${old.id}`, { title: '  Fix the order total  ' });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ id: old.id, title: 'Fix the order total', updatedAt: old.updatedAt });
    expect(c.live.filter(m => m.kind === 'thread')).toEqual([{ kind: 'thread', thread: renamed.body }]);
    expect((await call('GET', '/api/threads')).json<ThreadInfo[]>().map(x => x.id)).toEqual([t.id, old.id]);
    for (const bad of [{ title: '' }, { title: '   ' }, { title: 'x'.repeat(201) }, { title: 'a', extra: 1 }, {}]) {
      const r = await call('PATCH', `/api/threads/${t.id}`, bad);
      expect([r.status, errorCode(r.body)]).toEqual([400, 'bad_request']);
    }
    expect((await call('PATCH', `/api/threads/${t.id}`)).status).toBe(400);
    const missing = await call('PATCH', `/api/threads/${NO_SUCH_ID}`, { title: 'x' });
    expect([missing.status, errorCode(missing.body)]).toEqual([404, 'not_found']);
    expect((await call('PATCH', '/api/threads/not-a-uuid', { title: 'x' })).status).toBe(404);
    expect(c.store.getThread(t.id)!.title).toBe('New thread');
    expect(c.live.filter(m => m.kind === 'thread')).toHaveLength(1);
  });

  it('lists every task, newest first, at most 1000', async () => {
    const c = await setup();
    expect((await call('GET', '/api/tasks')).body).toEqual([]);
    const a = c.store.createThread('a');
    const b = c.store.createThread('b');
    c.store.tx(() => {
      for (let i = 0; i < 1002; i++) {
        c.store.insertTask({ threadId: i % 2 ? b.id : a.id, machine: 'pc', project: 'demo', title: `t${i}`, mode: 'auto', model: null, state: 'asleep', source: 'user' });
      }
    });
    const tasks = (await call('GET', '/api/tasks')).json<TaskInfo[]>();
    expect(tasks).toHaveLength(1000);
    expect(tasks.slice(0, 3).map(t => [t.title, t.threadId])).toEqual([['t1001', b.id], ['t1000', a.id], ['t999', b.id]]);
    expect(tasks.at(-1)!.title).toBe('t2');
    expect(tasks[0]).toMatchObject({ machine: 'pc', project: 'demo', state: 'asleep', lastSeq: 0 });
  });

  it('refuses bad requests with a status and a code', async () => {
    const c = await setup();
    const thread = c.store.createThread('t');
    const extra = await call('POST', `/api/threads/${thread.id}/tasks`, { machine: 'pc', project: 'demo', prompt: 'x', args: ['--x'] });
    expect([extra.status, errorCode(extra.body)]).toEqual([400, 'bad_request']);
    const project = await call('POST', `/api/threads/${thread.id}/tasks`, { machine: 'pc', project: 'nope', prompt: 'x' });
    expect([project.status, errorCode(project.body)]).toEqual([400, 'unknown_project']);
    expect((await call('POST', `/api/threads/${NO_SUCH_ID}/tasks`, { machine: 'pc', project: 'demo', prompt: 'x' })).status).toBe(404);
    expect((await call('GET', '/api/tasks/not-a-uuid')).status).toBe(404);
    expect((await call('GET', `/api/tasks/${NO_SUCH_ID}`)).status).toBe(404);
    expect((await call('GET', `/api/threads/${thread.id}/events?after=-1`)).status).toBe(400);
    expect((await call('POST', `/api/tasks/${NO_SUCH_ID}/messages`)).status).toBe(404);
  });

  it('decides approvals and talks to a task', async () => {
    const c = await setup();
    const thread = c.store.createThread('t');
    const task = await newTask(thread.id, 'tool Bash {"command":"ls"}');
    await waitUntil(() => stateOf(c, task.id) === 'waiting');
    const pending = (await call('GET', '/api/approvals?state=pending')).json<ApprovalInfo[]>();
    expect(pending).toMatchObject([{ taskId: task.id, summary: 'Bash: ls', state: 'pending', threadId: thread.id }]);
    expect((await call('POST', `/api/approvals/${pending[0].id}`, { decision: 'maybe' })).status).toBe(400);
    expect((await call('POST', `/api/approvals/${pending[0].id}`, { decision: 'allow' })).body).toMatchObject({ state: 'allowed' });
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    expect((await call('POST', `/api/tasks/${task.id}/messages`, { text: 'again' })).status).toBe(200);
    await waitUntil(() => ofType(taskEvents(c, task.id), 'turn_done').length === 2 && stateOf(c, task.id) === 'idle');
    expect((await call('POST', `/api/tasks/${task.id}/mode`, { mode: 'bypass' })).body).toMatchObject({ mode: 'bypass' });
    expect((await call('POST', `/api/tasks/${task.id}/stop`)).body).toMatchObject({ state: 'stopped' });
    expect((await call('POST', `/api/tasks/${task.id}/resume`, {})).body).toMatchObject({ state: 'starting' });
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const retry = await call('POST', `/api/tasks/${task.id}/retry-blocked`, { seq: 1 });
    expect([retry.status, errorCode(retry.body)]).toEqual([400, 'bad_request']);
  });

  it('leaves the thread list order alone when a thread is read; a message in a task moves its thread to the top', async () => {
    const c = await setup();
    const used = c.store.createThread('used');
    const task = await newTask(used.id, 'hello');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const other = c.store.createThread('other');
    c.store.appendEvent(threadStream(other.id), { type: 'notice', text: 'later' });
    const listed = (await call('GET', '/api/threads')).json<ThreadInfo[]>();
    expect(listed.map(t => t.title)).toEqual(['other', 'used']);

    // Reading the thread, its events, its task and the task's events (what opening it does) changes nothing.
    const opened = (await call('GET', `/api/threads/${used.id}`)).json<{ thread: ThreadInfo }>();
    expect(opened.thread.updatedAt).toBe(listed[1].updatedAt);
    for (const url of [`/api/threads/${used.id}/events?after=0`, `/api/tasks/${task.id}`, `/api/tasks/${task.id}/events?after=0`]) {
      expect((await call('GET', url)).status).toBe(200);
    }
    expect((await call('GET', '/api/threads')).json<ThreadInfo[]>()).toEqual(listed);

    // Its updatedAt is the time of its last thread event, which is what clients stamp on the live thread_event.
    const last = c.store.readEvents<unknown>(threadStream(used.id)).at(-1)!;
    expect(listed[1].updatedAt).toBe(last.at);

    c.live.length = 0;
    expect((await call('POST', `/api/tasks/${task.id}/messages`, { text: 'again' })).status).toBe(200);
    const after = (await call('GET', '/api/threads')).json<ThreadInfo[]>();
    expect(after.map(t => t.title)).toEqual(['used', 'other']);
    expect(c.live).toContainEqual({ kind: 'thread', thread: expect.objectContaining({ id: used.id, updatedAt: after[0].updatedAt }) });
    await waitUntil(() => stateOf(c, task.id) === 'idle');
  });

  it('answers "always" only for an approval with suggestions', async () => {
    const c = await setup();
    const thread = c.store.createThread('t');
    const question = { questions: [{ question: 'Tea or coffee?', header: 'Drink', options: [{ label: 'Tea', description: '' }], multiSelect: false }] };
    const ask = await newTask(thread.id, `tool AskUserQuestion ${JSON.stringify(question)}`);
    const npm = await newTask(thread.id, 'tool Bash {"command":"npm --version"}');
    await waitUntil(() => stateOf(c, ask.id) === 'waiting' && stateOf(c, npm.id) === 'waiting');
    const pending = (await call('GET', '/api/approvals?state=pending')).json<ApprovalInfo[]>();
    const q = pending.find(a => a.taskId === ask.id)!;
    const b = pending.find(a => a.taskId === npm.id)!;
    expect(q.suggestions).toBeNull();
    expect(b.suggestions).toEqual([{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm --version' }], behavior: 'allow', destination: 'localSettings' }]);
    const refused = await call('POST', `/api/approvals/${q.id}`, { decision: 'always', answers: { 'Tea or coffee?': 'Tea' } });
    expect([refused.status, errorCode(refused.body)]).toEqual([400, 'bad_request']);
    expect((await call('POST', `/api/approvals/${b.id}`, { decision: 'always' })).body).toMatchObject({ id: b.id, state: 'allowed', suggestions: b.suggestions });
    await waitUntil(() => stateOf(c, npm.id) === 'idle');
    expect(ofType(taskEvents(c, npm.id), 'tool_result')[0].text).toContain('updatedPermissions: [{"type":"addRules"');
    expect((await call('GET', '/api/approvals?state=pending')).json<ApprovalInfo[]>().map(a => a.id)).toEqual([q.id]);
  });

  it('serves usage, settings and push subscriptions', async () => {
    const c = await setup();
    expect((await call('GET', '/api/usage')).body).toEqual([]);
    const defaults = { taskModel: null, taskEffort: null, routerModel: null, routerEffort: null, machineDefaults: {}, routerMachine: null, autoArchiveDays: 0, quietWhileOnDesktop: true, updateCheck: true };
    expect((await call('GET', '/api/settings')).body).toEqual({ usageAlerts: false, notifyTurnDone: true, ...defaults });
    expect((await call('PUT', '/api/settings', { usageAlerts: true })).body).toEqual({ usageAlerts: true, notifyTurnDone: true, ...defaults });
    expect((await call('PUT', '/api/settings', { bogus: 1 })).status).toBe(400);
    const all = { taskModel: 'haiku', taskEffort: 'low', routerModel: 'sonnet', routerEffort: 'max', machineDefaults: {}, routerMachine: null, autoArchiveDays: 14, quietWhileOnDesktop: false, updateCheck: false };
    expect((await call('PUT', '/api/settings', all)).body).toEqual({ usageAlerts: true, notifyTurnDone: true, ...all });
    expect((await call('PUT', '/api/settings', { taskModel: null, taskEffort: null })).body).toMatchObject({ taskModel: null, taskEffort: null, routerModel: 'sonnet' });
    for (const bad of [{ autoArchiveDays: 5 }, { autoArchiveDays: '7' }, { taskEffort: 'huge' }, { routerModel: 'Bad Model' }, { taskModel: '' }, { quietWhileOnDesktop: 'yes' }]) {
      const r = await call('PUT', '/api/settings', bad);
      expect([r.status, errorCode(r.body)], JSON.stringify(bad)).toEqual([400, 'bad_request']);
    }
    // Per machine: merged by machine, a machine with nothing set is forgotten, an unknown machine and a bad name are refused.
    const md = (await call('PUT', '/api/settings', { machineDefaults: { pc: { model: 'fable', effort: 'high' } } })).body;
    expect(md?.machineDefaults).toEqual({ pc: { model: 'fable', effort: 'high' } });
    expect((await call('PUT', '/api/settings', { machineDefaults: { pc: { model: 'opus', effort: null } } })).body?.machineDefaults).toEqual({ pc: { model: 'opus', effort: null } });
    expect((await call('PUT', '/api/settings', { machineDefaults: { pc: { model: null, effort: null } } })).body?.machineDefaults).toEqual({});
    expect((await call('PUT', '/api/settings', { machineDefaults: { nowhere: { model: 'haiku', effort: null } } })).status).toBe(400);
    expect((await call('PUT', '/api/settings', { machineDefaults: { pc: { model: 'Bad Model', effort: null } } })).status).toBe(400);
    expect((await call('PUT', '/api/settings', { updateCheck: 'yes' })).status).toBe(400);
    // The update notice: tests give the coordinator no way to reach GitHub, so it reports the check as off.
    expect((await call('GET', '/api/update')).body).toMatchObject({ enabled: false, latest: null, available: false, machinesBehind: [] });
    expect((await call('GET', '/api/push/key')).body).toEqual({ publicKey: 'BPublicKey' });
    const sub = { endpoint: 'https://web.push.apple.com/abc', expirationTime: null, keys: { p256dh: 'p', auth: 'a' } };
    expect((await call('POST', '/api/push/subscribe', sub)).status).toBe(204);
    expect(c.store.listPushSubscriptions().map(s => s.endpoint)).toContain(sub.endpoint);
    expect((await call('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint })).status).toBe(204);
    expect(c.store.listPushSubscriptions().map(s => s.endpoint)).not.toContain(sub.endpoint);
  });
});

describe('uploads', () => {
  const upload = (threadId: string, name: string, payload: string | Buffer, mime = 'text/plain', login = LOGIN) => app!.inject({
    method: 'POST', url: `/api/uploads?thread=${threadId}&name=${encodeURIComponent(name)}`, payload,
    headers: { 'tailscale-user-login': login, ...(mime ? { 'content-type': mime } : {}) },
  });

  it('uploads a file to a thread, serves it back, and a task message takes it', async () => {
    const c = await setup();
    const thread = (await call('POST', '/api/threads', {})).body as unknown as ThreadInfo;
    const res = await upload(thread.id, 'a.txt', Buffer.from('hello\n'), 'text/plain; charset=utf-8');
    expect(res.statusCode).toBe(201);
    const up = JSON.parse(res.body) as { id: string; kind: string; size: number; mime: string };
    expect(up).toMatchObject({ kind: 'saved', size: 6, mime: 'text/plain', name: 'a.txt' });
    const got = await app!.inject({ method: 'GET', url: `/api/uploads/${up.id}`, headers: { 'tailscale-user-login': LOGIN, 'x-switchboard-client': 'web' } });
    expect(got.statusCode).toBe(200);
    expect(got.body).toBe('hello\n');
    expect(got.headers['content-type']).toMatch(/^text\/plain/);
    expect(got.headers['content-disposition']).toMatch(/^attachment; filename\*=UTF-8''a\.txt$/);
    expect(got.headers['content-length']).toBe('6');
    // No type: application/octet-stream.
    const raw = JSON.parse((await upload(thread.id, 'blob', Buffer.from([1, 2, 3]), '')).body) as { mime: string; size: number };
    expect(raw).toMatchObject({ mime: 'application/octet-stream', size: 3 });
    const task = await newTask(thread.id, 'start');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const m = await call('POST', `/api/tasks/${task.id}/messages`, { text: '', attachments: [up.id] });
    expect(m.status).toBe(200);
    expect(ofType(taskEvents(c, task.id), 'user_message')[1]).toMatchObject({ text: '', attachments: [{ id: up.id, name: 'a.txt' }] });
    await waitUntil(() => stateOf(c, task.id) === 'idle' && c.store.getUpload(up.id)?.sent === true);
  });

  it('shows images inline, escapes the name in the header, and takes attachments when a task or an @pc message starts', async () => {
    const c = await setup();
    const thread = (await call('POST', '/api/threads', {})).body as unknown as ThreadInfo;
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const img = JSON.parse((await upload(thread.id, "it's (1).png", png, 'image/png')).body) as { id: string; kind: string };
    expect(img.kind).toBe('inline');
    const got = await app!.inject({ method: 'GET', url: `/api/uploads/${img.id}`, headers: { 'tailscale-user-login': LOGIN, 'x-switchboard-client': 'web' } });
    expect(got.rawPayload.equals(png)).toBe(true);
    expect(got.headers['content-disposition']).toBe("inline; filename*=UTF-8''it%27s%20%281%29.png");
    // ?download=1 (the viewer's Download) makes even an image an attachment; any other query is refused.
    const saved = await app!.inject({ method: 'GET', url: `/api/uploads/${img.id}?download=1`, headers: { 'tailscale-user-login': LOGIN, 'x-switchboard-client': 'web' } });
    expect(saved.statusCode).toBe(200);
    expect(saved.headers['content-disposition']).toBe("attachment; filename*=UTF-8''it%27s%20%281%29.png");
    expect(saved.rawPayload.equals(png)).toBe(true);
    for (const query of ['download=0', 'download=yes', 'x=1']) {
      const bad = await app!.inject({ method: 'GET', url: `/api/uploads/${img.id}?${query}`, headers: { 'tailscale-user-login': LOGIN, 'x-switchboard-client': 'web' } });
      expect(bad.statusCode).toBe(400);
    }
    // The viewer's HEAD (its name, type and size for a link in a reply) answers the headers alone.
    const head = await app!.inject({ method: 'HEAD', url: `/api/uploads/${img.id}`, headers: { 'tailscale-user-login': LOGIN, 'x-switchboard-client': 'web' } });
    expect(head.statusCode).toBe(200);
    expect(head.headers['content-type']).toBe('image/png');
    expect(head.headers['content-disposition']).toBe("inline; filename*=UTF-8''it%27s%20%281%29.png");
    expect(head.body).toBe('');
    const created = await call('POST', `/api/threads/${thread.id}/tasks`, { machine: 'pc', project: 'demo', prompt: '', attachments: [img.id] });
    expect(created.status).toBe(201);
    const task = created.body as unknown as TaskInfo;
    expect(task.title).toBe("it's (1).png");
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const txt = JSON.parse((await upload(thread.id, 'b.txt', 'x')).body) as { id: string };
    const posted = await call('POST', `/api/threads/${thread.id}/messages`, { text: '@pc', attachments: [txt.id] });
    expect(posted.status).toBe(200);
    expect(posted.body).toMatchObject({ target: 'task', task: { id: task.id } });
    await waitUntil(() => stateOf(c, task.id) === 'idle' && c.store.getUpload(txt.id)?.sent === true);
  });

  it('refuses an upload without a thread, a message with neither text nor attachments, and someone else', async () => {
    await setup();
    const noThread = await app!.inject({
      method: 'POST', url: '/api/uploads?name=a.txt', payload: 'x', headers: { 'tailscale-user-login': LOGIN, 'content-type': 'text/plain' },
    });
    expect(noThread.statusCode).toBe(400);
    expect(JSON.parse(noThread.body)).toMatchObject({ error: { code: 'bad_request' } });
    expect((await upload(NO_SUCH_ID, 'a.txt', 'x')).statusCode).toBe(404);
    const thread = (await call('POST', '/api/threads', {})).body as unknown as ThreadInfo;
    const empty = await call('POST', `/api/threads/${thread.id}/messages`, { text: ' ' });
    expect([empty.status, errorCode(empty.body)]).toEqual([400, 'bad_request']);
    expect((await upload(thread.id, 'a.txt', 'x', 'text/plain', 'eve@example.com')).statusCode).toBe(403);
    const unknown = await call('POST', `/api/threads/${thread.id}/messages`, { text: 'look', attachments: ['up_0000000000000000'] });
    expect([unknown.status, errorCode(unknown.body)]).toEqual([404, 'not_found']);
    expect((await call('GET', '/api/uploads/up_0000000000000000')).status).toBe(404);
    expect((await call('GET', '/api/uploads/nope')).status).toBe(404);
    // The JSON routes still parse JSON (the upload route's raw parser is its own).
    expect((await call('POST', '/api/threads', { title: 'still json' })).status).toBe(201);
  });

  it('answers 413 to an upload over the limit over a real connection, and keeps nothing', async () => {
    runner = await startTestRunner('pc');
    // The coordinator's own API on a real socket: the refusal has to reach the client before the connection ends.
    coordinator = await startCoordinator([runner], { api: true, uploadMaxBytes: 1024 * 1024 });
    const thread = coordinator.store.createThread('x');
    const res = await fetch(`${coordinator.apiUrl}/api/uploads?thread=${thread.id}&name=big.bin`, {
      method: 'POST', body: Buffer.alloc(4 * 1024 * 1024, 1),
      headers: { 'tailscale-user-login': 'user@example.com', 'content-type': 'application/octet-stream' },
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: { code: 'too_large' } });
    expect(coordinator.store.threadUploads(thread.id)).toEqual([]);
  });
});
