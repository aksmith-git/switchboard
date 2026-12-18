import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { TaskInfo, ThreadEventBody, ThreadInfo } from '@switchboard/protocol';
import { buildApi } from '../src/api/server.ts';
import { ApiError } from '../src/errors.ts';
import { writeSettings } from '../src/push.ts';
import { taskStream, threadStream } from '../src/store/store.ts';
import { startCoordinator, stateOf, threadEvents, type TestCoordinator, type TestCoordinatorOptions } from './coordinator.ts';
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
  return { c: coordinator, pc };
}

async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) {
  const res = await app!.inject({ method, url, payload, headers: { 'tailscale-user-login': LOGIN, 'x-switchboard-client': 'web' } });
  return { status: res.statusCode, body: res.body ? (JSON.parse(res.body) as Record<string, unknown>) : null };
}
const errorCode = (body: Record<string, unknown> | null) => (body?.error as { code: string } | undefined)?.code;
const liveThreads = (c: TestCoordinator) => c.live.flatMap(m => (m.kind === 'thread' ? [m.thread] : []));
const routerTexts = (c: TestCoordinator, threadId: string) =>
  threadEvents(c, threadId).filter((e): e is Extract<ThreadEventBody, { type: 'router_text' }> => e.type === 'router_text').map(e => e.text);
/** A path that is never created: a "hold" turn keeps working until it is interrupted. */
const never = () => join(mkdtempSync(join(tmpdir(), 'sb-hold-')), 'never');

async function newTask(threadId: string, prompt: string): Promise<TaskInfo> {
  const r = await call('POST', `/api/threads/${threadId}/tasks`, { machine: 'pc', project: 'demo', prompt });
  expect(r.status).toBe(201);
  return r.body as unknown as TaskInfo;
}

describe('PATCH /api/threads/:id', () => {
  it('pins, groups, archives and sets task defaults, without reordering, telling every client', async () => {
    const { c } = await setup();
    const t = c.store.createThread('Work');
    expect(t).toMatchObject({ pinned: false, group: null, archivedAt: null, taskModel: null, taskEffort: null });
    const r = await call('PATCH', `/api/threads/${t.id}`, { pinned: true, group: '  Clients  ', taskModel: 'haiku', taskEffort: 'low' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: t.id, title: 'Work', pinned: true, group: 'Clients', archivedAt: null, taskModel: 'haiku', taskEffort: 'low', updatedAt: t.updatedAt });
    expect(liveThreads(c).at(-1)).toEqual(r.body);

    const archived = (await call('PATCH', `/api/threads/${t.id}`, { archived: true })).body as unknown as ThreadInfo;
    expect(archived.archivedAt).not.toBeNull();
    await new Promise(res => setTimeout(res, 5));
    // Archiving again keeps the first time.
    expect((await call('PATCH', `/api/threads/${t.id}`, { archived: true, title: 'Renamed' })).body).toMatchObject({ archivedAt: archived.archivedAt, title: 'Renamed' });
    expect((await call('PATCH', `/api/threads/${t.id}`, { archived: false, group: null, taskModel: null, taskEffort: null, pinned: false })).body)
      .toMatchObject({ archivedAt: null, group: null, taskModel: null, taskEffort: null, pinned: false, updatedAt: t.updatedAt });
    expect(liveThreads(c)).toHaveLength(4);
  });

  it('refuses bad fields', async () => {
    const { c } = await setup();
    const t = c.store.createThread('x');
    for (const bad of [
      {}, { group: '' }, { group: '   ' }, { group: 'g'.repeat(61) }, { pinned: 'yes' }, { archived: null }, { taskEffort: 'huge' },
      { taskModel: 'Bad Model' }, { title: '' }, { colour: 'red' }, { archivedAt: '2026-01-01' },
    ]) {
      const r = await call('PATCH', `/api/threads/${t.id}`, bad);
      expect([r.status, errorCode(r.body)], JSON.stringify(bad)).toEqual([400, 'bad_request']);
    }
    expect((await call('PATCH', `/api/threads/${NO_SUCH_ID}`, { pinned: true })).status).toBe(404);
    expect(liveThreads(c)).toEqual([]);
  });
});

describe('PATCH /api/threads/:id: the work status and the parking note', () => {
  it('parks a thread with its next step and a day to look again, edits the note, and clears it when the thread is active or done', async () => {
    const { c } = await setup();
    const t = c.store.createThread('Quote');
    expect(t).toMatchObject({ workStatus: 'active', nextStep: null, reviewOn: null });

    const parked = await call('PATCH', `/api/threads/${t.id}`, { workStatus: 'parked', nextStep: '  Ask Sam for the figures  ', reviewOn: '2027-01-12' });
    expect(parked.status).toBe(200);
    expect(parked.body).toMatchObject({ workStatus: 'parked', nextStep: 'Ask Sam for the figures', reviewOn: '2027-01-12', updatedAt: t.updatedAt });
    expect(liveThreads(c).at(-1)).toEqual(parked.body);

    // While parked, the note changes by itself: the next step, the day, or the day cleared.
    expect((await call('PATCH', `/api/threads/${t.id}`, { nextStep: 'Send the quote' })).body).toMatchObject({ workStatus: 'parked', nextStep: 'Send the quote', reviewOn: '2027-01-12' });
    expect((await call('PATCH', `/api/threads/${t.id}`, { reviewOn: null })).body).toMatchObject({ workStatus: 'parked', nextStep: 'Send the quote', reviewOn: null });
    expect((await call('PATCH', `/api/threads/${t.id}`, { workStatus: 'parked', reviewOn: '2027-02-01' })).body).toMatchObject({ nextStep: 'Send the quote', reviewOn: '2027-02-01' });

    // Done or active again: the note goes with the parking.
    expect((await call('PATCH', `/api/threads/${t.id}`, { workStatus: 'done' })).body).toMatchObject({ workStatus: 'done', nextStep: null, reviewOn: null });
    expect((await call('PATCH', `/api/threads/${t.id}`, { workStatus: 'parked', nextStep: 'Again' })).body).toMatchObject({ workStatus: 'parked', nextStep: 'Again', reviewOn: null });
    expect((await call('PATCH', `/api/threads/${t.id}`, { workStatus: 'active' })).body).toMatchObject({ workStatus: 'active', nextStep: null, reviewOn: null });
    expect(c.store.getThread(t.id)).toMatchObject({ workStatus: 'active', nextStep: null, reviewOn: null });
  });

  it('refuses parking without a next step, a note on a thread that is not parked, and bad values', async () => {
    const { c } = await setup();
    const t = c.store.createThread('x');
    for (const bad of [
      { workStatus: 'parked' }, { workStatus: 'parked', reviewOn: '2027-01-12' }, { nextStep: 'Later' }, { reviewOn: '2027-01-12' },
      { workStatus: 'done', nextStep: 'Later' }, { workStatus: 'active', reviewOn: '2027-01-12' },
      { workStatus: 'paused' }, { workStatus: null }, { workStatus: 'parked', nextStep: '   ' }, { workStatus: 'parked', nextStep: 'n'.repeat(501) },
      { workStatus: 'parked', nextStep: 'ok', reviewOn: '12/01/2027' }, { workStatus: 'parked', nextStep: 'ok', reviewOn: '2027-02-30' },
      { workStatus: 'parked', nextStep: null },
    ]) {
      const r = await call('PATCH', `/api/threads/${t.id}`, bad);
      expect([r.status, errorCode(r.body)], JSON.stringify(bad)).toEqual([400, 'bad_request']);
    }
    expect(c.store.getThread(t.id)).toMatchObject({ workStatus: 'active', nextStep: null, reviewOn: null });
    expect(liveThreads(c)).toEqual([]);
  });

  it('stops nothing and is not changed by messages: a parked thread stays parked while its task works', async () => {
    const { c } = await setup();
    const t = c.store.createThread('Busy');
    const task = await newTask(t.id, `hold ${never()}`);
    await waitUntil(() => stateOf(c, task.id) === 'working');
    expect((await call('PATCH', `/api/threads/${t.id}`, { workStatus: 'parked', nextStep: 'Check the result' })).status).toBe(200);
    expect(stateOf(c, task.id)).toBe('working');
    expect((await call('POST', `/api/tasks/${task.id}/stop`)).status).toBe(200);
    expect(c.store.getThread(t.id)).toMatchObject({ workStatus: 'parked', nextStep: 'Check the result' });
  });
});

describe('POST /api/threads', () => {
  it('creates a thread and tells every client', async () => {
    const { c } = await setup();
    const r = await call('POST', '/api/threads', {});
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ title: 'New thread', pinned: false });
    expect(liveThreads(c)).toEqual([r.body]);
  });

  it('with reuseEmpty answers the newest untitled thread with no messages and no tasks', async () => {
    const { c } = await setup();
    const first = (await call('POST', '/api/threads', { reuseEmpty: true }));
    expect(first.status).toBe(201);
    const again = await call('POST', '/api/threads', { reuseEmpty: true });
    expect([again.status, again.body?.id]).toEqual([200, first.body?.id]);
    expect(liveThreads(c).map(t => t.id)).toEqual([first.body?.id, first.body?.id]);

    // Not reused: one with a message, one with a task, an archived one, one with a title.
    const id = first.body!.id as string;
    await c.threads.post(id, '@pc hello', 'refuse');
    const withTask = c.store.createThread('New thread');
    c.store.insertTask({ threadId: withTask.id, machine: 'pc', project: 'demo', title: 'x', mode: 'auto', model: null, state: 'asleep', source: 'user' });
    const archived = c.store.createThread('New thread');
    c.store.patchThread(archived.id, { archivedAt: c.store.nowIso() });
    c.store.createThread('Named');
    const fresh = await call('POST', '/api/threads', { reuseEmpty: true });
    expect(fresh.status).toBe(201);
    expect([id, withTask.id, archived.id]).not.toContain(fresh.body?.id);

    // Two empty ones: the newest wins; a title renames the reused thread.
    await new Promise(res => setTimeout(res, 5));
    const newer = c.store.createThread('New thread');
    const titled = await call('POST', '/api/threads', { reuseEmpty: true, title: 'Fix login' });
    expect([titled.status, titled.body?.id, titled.body?.title]).toEqual([200, newer.id, 'Fix login']);
  });

  it('refuses reuseEmpty other than true, and unknown fields', async () => {
    await setup();
    for (const bad of [{ reuseEmpty: false }, { reuseEmpty: 'yes' }, { pinned: true }, { title: '' }]) {
      expect((await call('POST', '/api/threads', bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });
});

describe('POST /api/thread-groups/rename', () => {
  it('renames a group on every thread, or ungroups them', async () => {
    const { c } = await setup();
    const a = c.store.createThread('a');
    const b = c.store.createThread('b');
    const other = c.store.createThread('other');
    c.store.patchThread(a.id, { group: 'Work' });
    c.store.patchThread(b.id, { group: 'Work' });
    c.store.patchThread(other.id, { group: 'Home' });
    const r = await call('POST', '/api/thread-groups/rename', { from: 'Work', to: ' Clients ' });
    expect(r.status).toBe(200);
    expect((r.body as unknown as ThreadInfo[]).map(t => [t.id, t.group]).sort()).toEqual([[a.id, 'Clients'], [b.id, 'Clients']].sort());
    expect(liveThreads(c).map(t => t.id).sort()).toEqual([a.id, b.id].sort());
    expect(c.store.getThread(other.id)!.group).toBe('Home');
    const ungrouped = await call('POST', '/api/thread-groups/rename', { from: 'Clients', to: null });
    expect((ungrouped.body as unknown as ThreadInfo[]).map(t => t.group)).toEqual([null, null]);
    expect(c.store.getThread(a.id)!.group).toBeNull();
    expect((await call('POST', '/api/thread-groups/rename', { from: 'Nobody', to: 'x' })).body).toEqual([]);
    for (const bad of [{ from: '', to: 'x' }, { from: 'a' }, { from: 'a', to: '' }, { from: 'a', to: 'b', x: 1 }, { from: 'a', to: 'g'.repeat(61) }]) {
      expect((await call('POST', '/api/thread-groups/rename', bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });
});

const groupNames = async () => ((await call('GET', '/api/thread-groups')).body as unknown as { name: string }[]).map(g => g.name);
const liveGroups = (c: TestCoordinator) => c.live.flatMap(m => (m.kind === 'groups' ? [m.groups.map(g => g.name)] : []));

describe('thread groups and manual order', () => {
  it('creates, orders, renames and deletes groups, keeping the threads of a deleted group', async () => {
    const { c } = await setup();
    const a = c.store.createThread('a');
    expect((await call('POST', '/api/thread-groups/create', { name: ' Work ' })).status).toBe(200);
    await call('POST', '/api/thread-groups/create', { name: 'Home' });
    await call('POST', '/api/thread-groups/create', { name: 'Work' });
    expect(await groupNames()).toEqual(['Work', 'Home']);
    // A group a thread is put in exists from then on, last in order.
    await call('PATCH', `/api/threads/${a.id}`, { group: 'Clients' });
    expect(await groupNames()).toEqual(['Work', 'Home', 'Clients']);
    await call('POST', '/api/thread-groups/order', { names: ['Clients', 'Nope', 'Work'] });
    expect(await groupNames()).toEqual(['Clients', 'Work', 'Home']);
    expect(liveGroups(c).at(-1)).toEqual(['Clients', 'Work', 'Home']);
    // A rename keeps the group's place; renaming onto another group merges into it.
    await call('POST', '/api/thread-groups/rename', { from: 'Clients', to: 'Customers' });
    expect(await groupNames()).toEqual(['Customers', 'Work', 'Home']);
    expect(c.store.getThread(a.id)!.group).toBe('Customers');
    await call('POST', '/api/thread-groups/rename', { from: 'Customers', to: 'Home' });
    expect(await groupNames()).toEqual(['Work', 'Home']);
    expect(c.store.getThread(a.id)!.group).toBe('Home');
    // Deleting a group keeps its threads, ungrouped.
    const r = await call('POST', '/api/thread-groups/delete', { name: 'Home' });
    expect((r.body as unknown as ThreadInfo[]).map(t => t.id)).toEqual([a.id]);
    expect(c.store.getThread(a.id)).toMatchObject({ group: null });
    expect(await groupNames()).toEqual(['Work']);
    for (const [path, bad] of [['create', {}], ['create', { name: '' }], ['delete', { name: 'x', y: 1 }], ['order', { names: [] }], ['order', {}]] as const) {
      expect((await call('POST', `/api/thread-groups/${path}`, bad)).status, `${path} ${JSON.stringify(bad)}`).toBe(400);
    }
  });

  it('orders threads, telling every client, without moving them in the list', async () => {
    const { c } = await setup();
    const [a, b, d] = ['a', 'b', 'd'].map(t => c.store.createThread(t));
    expect(a.position ?? null).toBeNull();
    const r = await call('POST', '/api/threads/order', { ids: [d.id, a.id, NO_SUCH_ID, d.id] });
    expect((r.body as unknown as ThreadInfo[]).map(t => [t.id, t.position])).toEqual([[d.id, 1], [a.id, 2]]);
    expect(c.store.getThread(b.id)!.position ?? null).toBeNull();
    expect(c.store.getThread(a.id)!.updatedAt).toBe(a.updatedAt);
    expect(liveThreads(c).map(t => t.id)).toEqual([d.id, a.id]);
    for (const bad of [{}, { ids: [] }, { ids: [1] }]) expect((await call('POST', '/api/threads/order', bad)).status, JSON.stringify(bad)).toBe(400);
  });

  it('keeps the groups already in use when the database is upgraded, and drops a deleted thread\'s group, pin and place', async () => {
    const { c } = await setup();
    const t = c.store.createThread('t');
    const other = c.store.createThread('other');
    c.store.patchThread(t.id, { group: 'Work', pinned: true });
    c.store.orderThreads([other.id, t.id]);
    await c.threads.delete(t.id, false);
    expect(c.store.getThread(t.id)).toBeNull();
    expect(c.store.db.prepare('select count(*) as n from threads where id = ?').get(t.id)).toEqual({ n: 0 });
    // The group stays (it was made by the user) with the other thread's place untouched.
    expect(await groupNames()).toEqual(['Work']);
    expect(c.store.getThread(other.id)!.position).toBe(1);
  });
});

describe('DELETE /api/threads/:id', () => {
  it('removes the thread, its tasks, their events and approvals, ends idle processes, and tells every client', async () => {
    const { c, pc } = await setup();
    const thread = c.store.createThread('t');
    const keep = c.store.createThread('keep');
    const task = await newTask(thread.id, 'hi');
    const kept = c.store.insertTask({ threadId: keep.id, machine: 'pc', project: 'demo', title: 'k', mode: 'auto', model: null, state: 'asleep', source: 'user' });
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const procId = c.store.getTask(task.id)!.procId!;
    const r = await call('DELETE', `/api/threads/${thread.id}`);
    expect(r.status).toBe(204);
    expect(pc.procs.list().find(p => p.procId === procId)!.state).toBe('exited');
    expect(c.store.getThread(thread.id)).toBeNull();
    expect(c.store.getTask(task.id)).toBeNull();
    expect(c.store.readEvents(taskStream(task.id))).toEqual([]);
    expect(c.store.readEvents(threadStream(thread.id))).toEqual([]);
    expect(c.store.getTask(kept.id)).not.toBeNull();
    expect(c.live.at(-1)).toEqual({ kind: 'thread_deleted', threadId: thread.id });
    expect((await call('GET', `/api/threads/${thread.id}`)).status).toBe(404);
    expect((await call('DELETE', `/api/threads/${thread.id}`)).status).toBe(404);
    expect((await call('GET', '/api/threads')).body).toMatchObject([{ id: keep.id }]);
    expect(c.store.listAudit(1)[0]).toMatchObject({ action: 'thread_delete', detail: 't (1 task)' });
  });

  it('refuses while a task is working, and with stop=1 stops it first', async () => {
    const { c, pc } = await setup();
    const thread = c.store.createThread('t');
    const task = await newTask(thread.id, `hold ${never()}`);
    await waitUntil(() => stateOf(c, task.id) === 'working' && c.store.getTask(task.id)!.procId !== null);
    const refused = await call('DELETE', `/api/threads/${thread.id}`);
    expect([refused.status, errorCode(refused.body)]).toEqual([409, 'conflict']);
    expect((refused.body!.error as { message: string }).message).toContain('1 running task');
    expect(c.store.getThread(thread.id)).not.toBeNull();
    expect((await call('DELETE', `/api/threads/${thread.id}?stop=2`)).status).toBe(400);
    const procId = c.store.getTask(task.id)!.procId!;
    expect((await call('DELETE', `/api/threads/${thread.id}?stop=1`)).status).toBe(204);
    expect(pc.procs.list().find(p => p.procId === procId)!.state).toBe('exited');
    expect(c.store.getThread(thread.id)).toBeNull();
  });

  it('removes a waiting task\'s approvals, and stops queued tasks', async () => {
    const { c } = await setup({ maxTasksPerMachine: 1 });
    const thread = c.store.createThread('t');
    const waiting = await newTask(thread.id, 'tool Bash {"command":"ls"}');
    await waitUntil(() => stateOf(c, waiting.id) === 'waiting');
    const queued = await newTask(thread.id, 'later');
    expect(stateOf(c, queued.id)).toBe('queued');
    const approvalId = c.store.listApprovals({ taskId: waiting.id })[0].id;
    expect((await call('DELETE', `/api/threads/${thread.id}`)).status).toBe(409);
    expect((await call('DELETE', `/api/threads/${thread.id}?stop=1`)).status).toBe(204);
    expect(c.store.getApproval(approvalId)).toBeNull();
    expect(c.store.getTask(queued.id)).toBeNull();
    expect(c.live.some(m => m.kind === 'approval' && m.approval.id === approvalId && m.approval.state === 'cancelled')).toBe(true);
  });

  it('refuses while the router is busy, and with stop=1 ends the router', async () => {
    const { c } = await setup({}, true);
    const mac = runners[1];
    const thread = c.store.createThread('t');
    await c.threads.post(thread.id, `hold ${never()}`, 'refuse');
    await waitUntil(() => c.store.getRouter(thread.id)?.state === 'working');
    const refused = await call('DELETE', `/api/threads/${thread.id}`);
    expect([refused.status, (refused.body!.error as { message: string }).message]).toEqual([409, expect.stringContaining('a busy router')]);
    const procId = c.store.getRouter(thread.id)!.procId!;
    expect((await call('DELETE', `/api/threads/${thread.id}?stop=1`)).status).toBe(204);
    expect(mac.procs.list().find(p => p.procId === procId)!.state).toBe('exited');
    expect(c.store.getRouter(thread.id)).toBeNull();
    expect(c.store.getThread(thread.id)).toBeNull();
    // The deleted thread's router takes nothing more.
    await c.routers.send(thread.id, { text: 'late', kind: 'notice', allowBypass: false, forcedMachine: null });
    expect(c.store.getRouter(thread.id)).toBeNull();
  });

  it('refuses while a process it would end is on a machine that is offline', async () => {
    const { c, pc } = await setup();
    const thread = c.store.createThread('t');
    const task = await newTask(thread.id, 'hi');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    await pc.stop();
    await waitUntil(() => !c.machines.isOnline('pc'));
    const r = await call('DELETE', `/api/threads/${thread.id}?stop=1`);
    expect([r.status, errorCode(r.body)]).toEqual([409, 'offline']);
    expect(c.store.getThread(thread.id)).not.toBeNull();
    // Resting tasks need nothing ended, so a thread with only those goes even while the machine is away.
    const resting = c.store.createThread('resting');
    c.store.insertTask({ threadId: resting.id, machine: 'pc', project: 'demo', title: 'r', mode: 'auto', model: null, state: 'stopped', source: 'user' });
    expect((await call('DELETE', `/api/threads/${resting.id}`)).status).toBe(204);
  });

  it('leaves the router working when a delete fails on a task that never finishes starting', async () => {
    const { c } = await setup({ deleteWaitMs: 300 }, true);
    const thread = c.store.createThread('t');
    await c.threads.post(thread.id, 'hello', 'refuse');
    await waitUntil(() => c.store.getRouter(thread.id)?.state === 'idle');
    c.store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 'stuck', mode: 'auto', model: null, state: 'starting', source: 'user' });
    const r = await call('DELETE', `/api/threads/${thread.id}?stop=1`);
    expect([r.status, errorCode(r.body)]).toEqual([409, 'conflict']);
    expect(c.store.getThread(thread.id)).not.toBeNull();
    await c.threads.post(thread.id, 'still there?', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).includes('echo: still there?'));
  });

  it('puts the router back when the delete fails after ending it', async () => {
    const { c } = await setup({}, true);
    const thread = c.store.createThread('t');
    await c.threads.post(thread.id, 'hello', 'refuse');
    await waitUntil(() => c.store.getRouter(thread.id)?.state === 'idle');
    c.store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 'r', mode: 'auto', model: null, state: 'stopped', source: 'user' });
    vi.spyOn(c.tasks, 'end').mockRejectedValueOnce(new ApiError(409, 'offline', 'the pc went away'));
    const r = await call('DELETE', `/api/threads/${thread.id}`);
    expect([r.status, errorCode(r.body)]).toEqual([409, 'offline']);
    expect(c.store.getThread(thread.id)).not.toBeNull();
    expect(c.store.getRouter(thread.id)).toMatchObject({ state: 'asleep', procId: null });
    await c.threads.post(thread.id, 'still there?', 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).includes('echo: still there?'));
    // The router's tools work again: its new process has a token.
    expect(c.store.getRouter(thread.id)!.tokenHash).not.toBeNull();
  });

  it('ends the router and every task together, not one after another', async () => {
    const { c } = await setup({}, true);
    const thread = c.store.createThread('t');
    await c.threads.post(thread.id, 'hello', 'refuse');
    await waitUntil(() => c.store.getRouter(thread.id)?.state === 'idle');
    for (const title of ['a', 'b']) {
      c.store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title, mode: 'auto', model: null, state: 'stopped', source: 'user' });
    }
    // Each end waits until the test lets them all go on: one after another, only the first would ever start.
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const started: string[] = [];
    const end = c.tasks.end.bind(c.tasks);
    vi.spyOn(c.tasks, 'end').mockImplementation(async (id, ms) => { started.push(id); await gate; return end(id, ms); });
    const remove = c.routers.remove.bind(c.routers);
    vi.spyOn(c.routers, 'remove').mockImplementation(async id => { started.push('router'); await gate; return remove(id); });
    const deleting = c.threads.delete(thread.id, false);
    await waitUntil(() => started.length === 3);
    expect(started).toContain('router');
    release();
    await deleting;
    expect(c.store.getThread(thread.id)).toBeNull();
    expect(c.store.getRouter(thread.id)).toBeNull();
  });

  it('refuses messages to a thread while it is being deleted', async () => {
    const { c } = await setup();
    const thread = c.store.createThread('t');
    const task = await newTask(thread.id, `hold ${never()}`);
    await waitUntil(() => stateOf(c, task.id) === 'working' && c.store.getTask(task.id)!.procId !== null);
    const deleting = c.threads.delete(thread.id, true);
    await expect(c.threads.post(thread.id, 'x', 'refuse')).rejects.toMatchObject({ status: 409, code: 'deleting' });
    const again = await call('DELETE', `/api/threads/${thread.id}?stop=1`);
    expect([again.status, errorCode(again.body)]).toEqual([409, 'deleting']);
    await deleting;
    expect(c.store.getThread(thread.id)).toBeNull();
  });

  it('refuses new tasks, messages, resumes and continued sessions into a thread while it is being deleted', async () => {
    const { c, pc } = await setup();
    const thread = c.store.createThread('t');
    const resting = c.store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 'r', mode: 'auto', model: null, state: 'stopped', source: 'user' });
    pc.writeSession('demo', '11111111-1111-4111-8111-111111111111', ['earlier']);
    // The delete waits, past the point where the router is gone, until the test lets it go on.
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const end = c.tasks.end.bind(c.tasks);
    vi.spyOn(c.tasks, 'end').mockImplementation(async (id, ms) => { await gate; return end(id, ms); });
    const deleting = c.threads.delete(thread.id, true);
    for (const [url, body] of [
      [`/api/threads/${thread.id}/tasks`, { machine: 'pc', project: 'demo', prompt: 'x' }],
      [`/api/tasks/${resting.id}/messages`, { text: 'x' }],
      [`/api/tasks/${resting.id}/resume`, {}],
      [`/api/tasks/${resting.id}/resume`, { prompt: 'x' }],
      ['/api/sessions/11111111-1111-4111-8111-111111111111/continue', { machine: 'pc', project: 'demo', threadId: thread.id, prompt: 'x' }],
    ] as const) {
      const r = await call('POST', url, body);
      expect([r.status, errorCode(r.body)], url).toEqual([409, 'deleting']);
    }
    release();
    await deleting;
    expect(c.store.getThread(thread.id)).toBeNull();
    expect(pc.procs.list().filter(p => p.state === 'running')).toEqual([]);
  });

  it('ends a task\'s process when its row is gone by the time the spawn answers', async () => {
    const { c, pc } = await setup();
    const thread = c.store.createThread('t');
    await newTask(thread.id, 'hi');
    // Removed before the runner answers the spawn.
    c.store.deleteThread(thread.id);
    await waitUntil(() => pc.procs.list().length === 1 && pc.procs.list().every(p => p.state === 'exited'));
  });
});

describe('POST /api/threads/bulk', () => {
  const insert = (c: TestCoordinator, threadId: string, state: TaskInfo['state']) =>
    c.store.insertTask({ threadId, machine: 'pc', project: 'demo', title: 'x', mode: 'auto', model: null, state, source: 'user' });

  it('archives and unarchives, keeping an earlier archive time, telling every client about each change', async () => {
    const { c } = await setup();
    const a = c.store.createThread('a');
    const b = c.store.createThread('b');
    const old = c.store.createThread('old');
    c.store.patchThread(old.id, { archivedAt: '2026-01-01T00:00:00.000Z' });
    // Archiving stops nothing, so a thread with a working task is archived too.
    insert(c, b.id, 'working');
    const r = await call('POST', '/api/threads/bulk', { action: 'archive', ids: [a.id, b.id, old.id, a.id, NO_SUCH_ID, 'nope'] });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ done: [a.id, b.id, old.id], skipped: [{ id: NO_SUCH_ID, reason: 'not_found' }, { id: 'nope', reason: 'not_found' }] });
    expect(c.store.getThread(a.id)!.archivedAt).not.toBeNull();
    expect(c.store.getThread(old.id)!.archivedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(stateOf(c, c.store.listTasks({ threadId: b.id })[0].id)).toBe('working');
    expect(liveThreads(c).map(t => t.id)).toEqual([a.id, b.id]);

    const back = await call('POST', '/api/threads/bulk', { action: 'unarchive', ids: [old.id, a.id] });
    expect(back.body).toEqual({ done: [old.id, a.id], skipped: [] });
    expect([c.store.getThread(old.id)!.archivedAt, c.store.getThread(a.id)!.archivedAt]).toEqual([null, null]);
    expect(c.store.db.prepare('select unarchived_at from threads where id = ?').get(old.id)).not.toEqual({ unarchived_at: null });
    expect(liveThreads(c).slice(2).map(t => [t.id, t.archivedAt])).toEqual([[old.id, null], [a.id, null]]);
    expect((await call('POST', '/api/threads/bulk', { action: 'archive', ids: [] })).body).toEqual({ done: [], skipped: [] });
  });

  it('deletes one at a time, ending idle processes, and skips busy threads without stop', async () => {
    const { c, pc } = await setup();
    const idle = c.store.createThread('idle');
    const resting = c.store.createThread('resting');
    const busy = c.store.createThread('busy');
    const idleTask = await newTask(idle.id, 'hi');
    insert(c, resting.id, 'stopped');
    const busyTask = await newTask(busy.id, `hold ${never()}`);
    await waitUntil(() => stateOf(c, idleTask.id) === 'idle' && stateOf(c, busyTask.id) === 'working' && c.store.getTask(busyTask.id)!.procId !== null);
    const idleProc = c.store.getTask(idleTask.id)!.procId!;

    const r = await call('POST', '/api/threads/bulk', { action: 'delete', ids: [idle.id, busy.id, resting.id, NO_SUCH_ID] });
    expect(r.body).toEqual({ done: [idle.id, resting.id], skipped: [{ id: busy.id, reason: 'busy' }, { id: NO_SUCH_ID, reason: 'not_found' }] });
    expect([c.store.getThread(idle.id), c.store.getThread(resting.id)]).toEqual([null, null]);
    expect(pc.procs.list().find(p => p.procId === idleProc)!.state).toBe('exited');
    expect(stateOf(c, busyTask.id)).toBe('working');
    expect(c.live.flatMap(m => (m.kind === 'thread_deleted' ? [m.threadId] : []))).toEqual([idle.id, resting.id]);
    expect(c.store.listAudit(2).map(a => a.action)).toEqual(['thread_delete', 'thread_delete']);
  });

  it('with stop, stops busy threads\' tasks and routers first', async () => {
    const { c, pc } = await setup({}, true);
    const mac = runners[1];
    const working = c.store.createThread('working');
    const routed = c.store.createThread('routed');
    const task = await newTask(working.id, `hold ${never()}`);
    await c.threads.post(routed.id, `hold ${never()}`, 'refuse');
    await waitUntil(() => stateOf(c, task.id) === 'working' && c.store.getTask(task.id)!.procId !== null
      && c.store.getRouter(routed.id)?.state === 'working');
    const taskProc = c.store.getTask(task.id)!.procId!;
    const routerProc = c.store.getRouter(routed.id)!.procId!;
    const r = await call('POST', '/api/threads/bulk', { action: 'delete', ids: [working.id, routed.id], stop: true });
    expect(r.body).toEqual({ done: [working.id, routed.id], skipped: [] });
    expect(pc.procs.list().find(p => p.procId === taskProc)!.state).toBe('exited');
    expect(mac.procs.list().find(p => p.procId === routerProc)!.state).toBe('exited');
    expect([c.store.getThread(working.id), c.store.getThread(routed.id), c.store.getRouter(routed.id)]).toEqual([null, null, null]);
  });

  it('skips a thread with a process on an offline machine, and one already being deleted', async () => {
    const { c, pc } = await setup();
    const away = c.store.createThread('away');
    const resting = c.store.createThread('resting');
    const task = await newTask(away.id, 'hi');
    insert(c, resting.id, 'stopped');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    await pc.stop();
    await waitUntil(() => !c.machines.isOnline('pc'));
    const r = await call('POST', '/api/threads/bulk', { action: 'delete', ids: [away.id, resting.id], stop: true });
    expect(r.body).toEqual({ done: [resting.id], skipped: [{ id: away.id, reason: 'offline' }] });
    expect(c.store.getThread(away.id)).not.toBeNull();

    c.tasks.beginDelete(away.id);
    for (const action of ['archive', 'unarchive', 'delete']) {
      expect((await call('POST', '/api/threads/bulk', { action, ids: [away.id] })).body, action).toEqual({ done: [], skipped: [{ id: away.id, reason: 'deleting' }] });
    }
    c.tasks.endDelete(away.id);
  });

  it('puts back a thread whose delete fails part way, and goes on with the rest', async () => {
    const { c } = await setup({}, true);
    const failing = c.store.createThread('failing');
    const next = c.store.createThread('next');
    await c.threads.post(failing.id, 'hello', 'refuse');
    await waitUntil(() => c.store.getRouter(failing.id)?.state === 'idle');
    insert(c, failing.id, 'stopped');
    vi.spyOn(c.tasks, 'end').mockRejectedValueOnce(new ApiError(409, 'offline', 'the pc went away'));
    const r = await call('POST', '/api/threads/bulk', { action: 'delete', ids: [failing.id, next.id] });
    expect(r.body).toEqual({ done: [next.id], skipped: [{ id: failing.id, reason: 'offline' }] });
    expect(c.store.getRouter(failing.id)).toMatchObject({ state: 'asleep', procId: null });
    await c.threads.post(failing.id, 'still there?', 'refuse');
    await waitUntil(() => routerTexts(c, failing.id).includes('echo: still there?'));
  });

  it('refuses a bad body', async () => {
    const { c } = await setup();
    const t = c.store.createThread('t');
    const ids = Array.from({ length: 500 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    for (const bad of [
      {}, { action: 'archive' }, { action: 'pin', ids: [t.id] }, { action: 'archive', ids: t.id }, { action: 'delete', ids: [t.id], stop: 1 },
      { action: 'archive', ids: [t.id], extra: true }, { action: 'archive', ids: [''] }, { action: 'archive', ids: [...ids, t.id] },
    ]) {
      const r = await call('POST', '/api/threads/bulk', bad);
      expect([r.status, errorCode(r.body)], JSON.stringify(bad).slice(0, 80)).toEqual([400, 'bad_request']);
    }
    expect(c.store.getThread(t.id)!.archivedAt).toBeNull();
    // 500 is allowed.
    const r = await call('POST', '/api/threads/bulk', { action: 'archive', ids: [...ids.slice(1), t.id] });
    expect([r.status, (r.body as { done: string[] }).done, (r.body as { skipped: unknown[] }).skipped.length]).toEqual([200, [t.id], 499]);
  });
});

describe('auto-archive', () => {
  const DAY = 86_400_000;

  it('archives threads idle longer than autoArchiveDays with nothing running, never pinned or parked ones', async () => {
    const now = Date.now() + 10 * DAY;
    const { c } = await setup({ now: () => now });
    const old = c.store.createThread('old');
    const recent = c.store.createThread('recent');
    const pinned = c.store.createThread('pinned');
    const running = c.store.createThread('running');
    const done = c.store.createThread('done');
    c.store.patchThread(pinned.id, { pinned: true });
    c.store.patchThread(done.id, { archivedAt: '2026-01-01T00:00:00.000Z' });
    // A parked thread waits for the user to come back to it, however long that is.
    const parked = c.store.createThread('parked');
    c.store.patchThread(parked.id, { workStatus: 'parked', nextStep: 'Later' });
    c.store.insertTask({ threadId: running.id, machine: 'pc', project: 'demo', title: 'r', mode: 'auto', model: null, state: 'held', source: 'user' });
    c.store.insertTask({ threadId: old.id, machine: 'pc', project: 'demo', title: 'o', mode: 'auto', model: null, state: 'stopped', source: 'user' });
    c.store.db.prepare('update threads set updated_at = ? where id != ?').run(new Date(now - 8 * DAY).toISOString(), recent.id);
    c.store.db.prepare('update threads set updated_at = ? where id = ?').run(new Date(now - 6 * DAY).toISOString(), recent.id);

    expect(c.threads.autoArchive()).toEqual([]);
    writeSettings(c.store, { autoArchiveDays: 7 });
    const before = c.live.length;
    expect(c.threads.autoArchive()).toEqual([old.id]);
    expect(c.store.getThread(old.id)!.archivedAt).toBe(new Date(now).toISOString());
    expect(c.live.slice(before)).toEqual([{ kind: 'thread', thread: c.store.getThread(old.id) }]);
    expect(c.store.getThread(done.id)!.archivedAt).toBe('2026-01-01T00:00:00.000Z');
    expect(c.store.getThread(parked.id)!.archivedAt).toBeNull();
    writeSettings(c.store, { autoArchiveDays: 14 });
    c.store.patchThread(old.id, { archivedAt: null });
    expect(c.threads.autoArchive()).toEqual([]);
  });

  it('leaves a thread whose router is working or has messages queued', async () => {
    const now = Date.now() + 40 * DAY;
    const { c } = await setup({ now: () => now });
    writeSettings(c.store, { autoArchiveDays: 30 });
    const working = c.store.createThread('working');
    const queued = c.store.createThread('queued');
    const asleep = c.store.createThread('asleep');
    c.store.updateRouter(working.id, { state: 'working' });
    c.store.updateRouter(queued.id, { state: 'idle', queue: [{ text: 'x', kind: 'user', allowBypass: false, forcedMachine: null }] });
    c.store.updateRouter(asleep.id, { state: 'asleep' });
    c.store.db.prepare('update threads set updated_at = ?').run(new Date(now - 31 * DAY).toISOString());
    expect(c.threads.autoArchive()).toEqual([asleep.id]);
  });

  it('leaves a thread the user unarchived until it has been idle that long again', async () => {
    let now = Date.now() + 10 * DAY;
    const { c } = await setup({ now: () => now });
    writeSettings(c.store, { autoArchiveDays: 7 });
    const t = c.store.createThread('old');
    c.store.db.prepare('update threads set updated_at = ?').run(new Date(now - 8 * DAY).toISOString());
    c.store.db.prepare('update threads set created_at = ?').run(new Date(now - 8 * DAY).toISOString());
    expect(c.threads.autoArchive()).toEqual([t.id]);
    // Unarchiving does not touch updatedAt (the list keeps its order), yet the next check leaves the thread alone.
    expect((await call('PATCH', `/api/threads/${t.id}`, { archived: false })).body).toMatchObject({ archivedAt: null });
    expect(c.threads.autoArchive()).toEqual([]);
    now += 6 * DAY;
    expect(c.threads.autoArchive()).toEqual([]);
    now += 2 * DAY;
    expect(c.threads.autoArchive()).toEqual([t.id]);
  });

  it('leaves a thread with a paused task', async () => {
    const now = Date.now() + 10 * DAY;
    const { c } = await setup({ now: () => now });
    writeSettings(c.store, { autoArchiveDays: 7 });
    const t = c.store.createThread('paused');
    c.store.insertTask({ threadId: t.id, machine: 'pc', project: 'demo', title: 'p', mode: 'auto', model: null, state: 'paused', source: 'user' });
    c.store.db.prepare('update threads set updated_at = ?').run(new Date(now - 8 * DAY).toISOString());
    expect(c.threads.autoArchive()).toEqual([]);
  });

  it('unarchives a thread when the user posts to it, telling every client', async () => {
    const { c } = await setup();
    const t = c.store.createThread('t');
    c.store.patchThread(t.id, { archivedAt: c.store.nowIso() });
    await c.threads.post(t.id, '@pc hello', 'refuse');
    expect(c.store.getThread(t.id)!.archivedAt).toBeNull();
    expect(liveThreads(c).some(x => x.id === t.id && x.archivedAt === null)).toBe(true);
  });

  it('unarchives a thread when one of its tasks starts waiting for the user', async () => {
    const { c } = await setup();
    const t = c.store.createThread('t');
    const task = await newTask(t.id, 'tool Bash {"command":"ls"}');
    c.store.patchThread(t.id, { archivedAt: c.store.nowIso() });
    await waitUntil(() => stateOf(c, task.id) === 'waiting');
    expect(c.store.getThread(t.id)!.archivedAt).toBeNull();
    expect(liveThreads(c).some(x => x.id === t.id && x.archivedAt === null)).toBe(true);
  });

  it('runs when the coordinator starts and then on its timer', async () => {
    const now = Date.now() + 10 * DAY;
    const { c } = await setup({ now: () => now, autoArchiveEveryMs: 50 });
    writeSettings(c.store, { autoArchiveDays: 7 });
    const t = c.store.createThread('idle');
    c.store.db.prepare('update threads set updated_at = ?').run(new Date(now - 8 * DAY).toISOString());
    await waitUntil(() => c.store.getThread(t.id)!.archivedAt !== null);
  });
});
