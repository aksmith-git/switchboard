import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { TaskEventBody } from '@switchboard/protocol';
import { CODEX_CONTEXT_MAX, codexContext, SessionService, sourceLabel } from '../src/sessions.ts';
import { taskStream } from '../src/store/store.ts';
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

describe('importing sessions', () => {
  const bodies = (c: TestCoordinator, taskId: string) => c.store.readEvents<TaskEventBody>(taskStream(taskId), 0, 1000).map(e => e.body);

  it('lists Claude Code and Codex sessions together, newest first, with where they came from', async () => {
    const { pc, sessions } = await setup();
    const claude = randomUUID();
    const codex = randomUUID();
    pc.writeSession('demo', claude, ['fix the order total'], 30);
    pc.writeCodexSession('demo', codex, ['add a dark mode', 'Added a toggle.'], 10, 'Dark mode');
    const list = await sessions.list('pc', 'demo', { agents: ['claude', 'codex'], limit: 100 });
    expect(list.map(s => [s.sessionId, s.title, s.agent, s.origin])).toEqual([[codex, 'Dark mode', 'codex', 'cli'], [claude, 'fix the order total', 'claude', null]]);
    // Recent sessions and the router still see Claude Code only.
    expect((await sessions.list('pc', 'demo')).map(s => s.sessionId)).toEqual([claude]);
  });

  it('imports a Claude Code session as a resting fork whose tab shows the earlier conversation', async () => {
    const { pc, c, sessions } = await setup();
    const id = randomUUID();
    pc.writeSession('demo', id, ['fix the order total', 'and the tax line'], 90);
    const res = await sessions.import({ machine: 'pc', project: 'demo', sessions: [{ sessionId: id, agent: 'claude' }], mode: 'auto', source: 'user' });
    expect(c.store.getThread(res.threadId)!.title).toBe('fix the order total');
    const [task] = res.tasks;
    // Nothing runs, so no usage is spent, until a message is sent.
    expect(task).toMatchObject({ state: 'asleep', procId: null, importedFrom: { agent: 'claude', sessionId: id, messages: 2 } });
    expect(pc.procs.list()).toHaveLength(0);
    const events = bodies(c, task.id);
    expect(events.map(b => b.type)).toEqual(['notice', 'user_message', 'user_message', 'notice']);
    expect(events[1]).toMatchObject({ type: 'user_message', text: 'fix the order total', imported: true });
    expect(events[0]).toMatchObject({ text: 'Imported from Claude Code: 2 messages.' });
    await c.tasks.message(task.id, 'carry on', 'user');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const t = c.store.getTask(task.id)!;
    expect([t.resumeSessionId, t.fork]).toEqual([id, true]);
    expect(t.sessionId).not.toBe(id);
  });

  it('imports a Codex session as a Claude task that gets the history with the first message only', async () => {
    const { pc, c, sessions } = await setup();
    const id = randomUUID();
    pc.writeCodexSession('demo', id, ['add a dark mode', 'Added a toggle in settings.'], 5);
    const thread = c.store.createThread('Mine');
    const res = await sessions.import({ machine: 'pc', project: 'demo', sessions: [{ sessionId: id, agent: 'codex' }], threadId: thread.id, mode: 'auto', source: 'user' });
    expect(res.threadId).toBe(thread.id);
    const [task] = res.tasks;
    expect(task).toMatchObject({ state: 'asleep', title: 'add a dark mode', importedFrom: { agent: 'codex', sessionId: id, origin: 'cli' } });
    const row = c.store.getTask(task.id)!;
    expect(row.resumeSessionId).toBeNull();
    expect(row.importContext).toContain('<imported_codex_conversation>');
    expect(bodies(c, task.id).filter(b => 'imported' in b).map(b => b.type)).toEqual(['user_message', 'assistant_text']);

    await c.tasks.message(task.id, 'now add a test', 'user');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const replies = () => bodies(c, task.id).filter(b => b.type === 'assistant_text' && !b.imported).map(b => (b as { text: string }).text);
    expect(replies()[0]).toContain('Added a toggle in settings.');
    expect(replies()[0]).toContain('now add a test');
    expect(c.store.getTask(task.id)!.importContext).toBeNull();
    // The stored message is what the user typed, without the history.
    expect(bodies(c, task.id).findLast(b => b.type === 'user_message')).toMatchObject({ text: 'now add a test' });
    await c.tasks.message(task.id, 'second', 'user');
    await waitUntil(() => replies().length === 2 && stateOf(c, task.id) === 'idle');
    expect(replies()[1]).not.toContain('imported_codex_conversation');
  });

  it('imports several sessions into one new thread, and makes nothing when one cannot be read', async () => {
    const { pc, c, sessions } = await setup();
    const a = randomUUID();
    const b = randomUUID();
    pc.writeSession('demo', a, ['first chat']);
    pc.writeCodexSession('demo', b, ['second chat']);
    const before = c.store.listThreads().length;
    await expect(sessions.import({ machine: 'pc', project: 'demo', sessions: [{ sessionId: a, agent: 'claude' }, { sessionId: randomUUID(), agent: 'codex' }], mode: 'auto', source: 'user' }))
      .rejects.toMatchObject({ status: 404 });
    expect(c.store.listThreads().length).toBe(before);
    const res = await sessions.import({
      machine: 'pc', project: 'demo', mode: 'auto', source: 'user',
      sessions: [{ sessionId: a, agent: 'claude' }, { sessionId: b, agent: 'codex' }, { sessionId: a, agent: 'claude' }],
    });
    expect(c.store.getThread(res.threadId)!.title).toBe('Imported chats');
    expect(res.tasks.map(t => t.title)).toEqual(['first chat', 'second chat']);
    await expect(sessions.import({ machine: 'pc', project: 'demo', sessions: [{ sessionId: a, agent: 'claude' }], threadId: randomUUID(), mode: 'auto', source: 'user' }))
      .rejects.toMatchObject({ status: 404 });
  });

  it('refuses Codex sessions on a runner too old to read them', async () => {
    const pc = await startTestRunner('pc', { projects: ['demo'], features: ['uploads', 'title', 'task-mcp'] });
    runners.push(pc);
    const c = await startCoordinator([pc]);
    coordinators.push(c);
    const sessions = new SessionService({ store: c.store, machines: c.machines, tasks: c.tasks });
    const id = randomUUID();
    pc.writeSession('demo', id, ['old runner chat']);
    pc.writeCodexSession('demo', randomUUID(), ['hidden']);
    expect((await sessions.list('pc', 'demo', { agents: ['claude', 'codex'], limit: 100 })).map(s => s.sessionId)).toEqual([id]);
    await expect(sessions.import({ machine: 'pc', project: 'demo', sessions: [{ sessionId: randomUUID(), agent: 'codex' }], mode: 'auto', source: 'user' }))
      .rejects.toMatchObject({ status: 409, message: expect.stringContaining('too old') });
    expect((await sessions.import({ machine: 'pc', project: 'demo', sessions: [{ sessionId: id, agent: 'claude' }], mode: 'auto', source: 'user' })).tasks).toHaveLength(1);
  });
});

describe('codexContext', () => {
  it('keeps the newest messages that fit and says how many were left out', () => {
    const msgs = Array.from({ length: 30 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: `${i} ${'x'.repeat(20_000)}`, timestamp: null }));
    const ctx = codexContext(msgs, 'vscode', '2026-12-01T00:00:00.000Z');
    expect(ctx.length).toBeLessThan(CODEX_CONTEXT_MAX + 2000);
    expect(ctx).toContain('Codex in VS Code, last active 2026-12-01');
    expect(ctx).toMatch(/\(The \d+ earlier messages are left out\.\)/);
    expect(ctx).toContain('Codex:\n29 ');
    expect(ctx).not.toContain('User:\n0 ');
    expect(codexContext([{ role: 'user', text: 'hi', timestamp: null }], null, null)).not.toContain('left out');
  });
});

describe('sourceLabel', () => {
  it('names where an imported session came from, for the task notice', () => {
    expect(sourceLabel('claude', 'vscode')).toBe('Claude Code in VS Code');
    expect(sourceLabel('claude', 'cli')).toBe('the Claude Code CLI');
    expect(sourceLabel('codex', 'cli')).toBe('the Codex CLI');
    expect(sourceLabel('codex', 'app')).toBe('the Codex desktop app');
    expect(sourceLabel('codex', 'sdk')).toBe('Codex (exec)');
    expect(sourceLabel('claude', null)).toBe('Claude Code');
  });
});
