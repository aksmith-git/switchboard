import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionService } from '../src/sessions.ts';
import { startCoordinator, stateOf, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

const runners: TestRunner[] = [];
const coordinators: TestCoordinator[] = [];
afterEach(async () => {
  for (const c of coordinators.splice(0)) await c.close();
  for (const r of runners.splice(0)) await r.stop();
});

async function setup() {
  const pc = await startTestRunner('pc', { projects: ['demo'] });
  runners.push(pc);
  const c = await startCoordinator([pc]);
  coordinators.push(c);
  return { pc, c, sessions: new SessionService({ store: c.store, machines: c.machines, tasks: c.tasks }) };
}

describe('SessionService', () => {
  it('lists sessions newest first and marks recently changed ones as open elsewhere', async () => {
    const { pc, sessions } = await setup();
    const old = randomUUID();
    const recent = randomUUID();
    pc.writeSession('demo', old, ['fix the order total'], 90);
    pc.writeSession('demo', recent, ['write the release notes'], 0);
    const list = await sessions.list('pc', 'demo');
    expect(list.map(s => [s.sessionId, s.title, s.openElsewhere])).toEqual([
      [recent, 'write the release notes', true], [old, 'fix the order total', false],
    ]);
    expect(list[0]).toMatchObject({ machine: 'pc', project: 'demo' });
  });

  it('previews a session and refuses unknown sessions, projects and offline machines', async () => {
    const { pc, sessions } = await setup();
    const id = randomUUID();
    pc.writeSession('demo', id, ['first', 'second']);
    expect((await sessions.preview('pc', 'demo', id, 10)).map(m => m.text)).toEqual(['first', 'second']);
    await expect(sessions.preview('pc', 'demo', randomUUID(), 10)).rejects.toMatchObject({ status: 404 });
    await expect(sessions.list('pc', 'other')).rejects.toMatchObject({ code: 'unknown_project' });
    await pc.stop();
    await expect(sessions.list('pc', 'demo')).rejects.toMatchObject({ status: 409, code: 'offline' });
  });

  it('forks a session into a new thread named after it', async () => {
    const { pc, c, sessions } = await setup();
    const id = randomUUID();
    pc.writeSession('demo', id, ['fix the order total']);
    const task = await sessions.continue({ machine: 'pc', project: 'demo', sessionId: id, fork: true, prompt: 'carry on', mode: 'auto', source: 'user' });
    expect(c.store.getThread(task.threadId)!.title).toBe('fix the order total');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const t = c.store.getTask(task.id)!;
    expect(t.resumeSessionId).toBe(id);
    expect(t.sessionId).not.toBe(id);
  });

  it('resumes a session in place', async () => {
    const { pc, c, sessions } = await setup();
    const id = randomUUID();
    pc.writeSession('demo', id, ['fix the order total']);
    const task = await sessions.continue({ machine: 'pc', project: 'demo', sessionId: id, fork: false, prompt: 'carry on', mode: 'auto', source: 'user' });
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    expect(c.store.getTask(task.id)!.sessionId).toBe(id);
  });

  it('without a prompt the task waits asleep and the first message starts the fork', async () => {
    const { pc, c, sessions } = await setup();
    const id = randomUUID();
    pc.writeSession('demo', id, ['fix the order total']);
    const thread = c.store.createThread('Mine');
    const task = await sessions.continue({ machine: 'pc', project: 'demo', sessionId: id, fork: true, threadId: thread.id, mode: 'auto', source: 'user' });
    expect(task).toMatchObject({ state: 'asleep', threadId: thread.id, procId: null });
    await c.tasks.message(task.id, 'hello again', 'user');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const t = c.store.getTask(task.id)!;
    expect(t.sessionId).not.toBeNull();
    expect(t.sessionId).not.toBe(id);
  });
});
