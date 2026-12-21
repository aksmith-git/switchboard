import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { StoredEvent, TaskEventBody } from '@switchboard/protocol';
import { openDb, SCHEMA_VERSION } from '../src/store/db.ts';
import { Store, taskStream, threadStream, type RouterRow } from '../src/store/store.ts';

/** Undoes migration 12 (who made a thread), back to the imported sessions schema. */
/** Undoes migration 13 (the agent that runs a task). */
/** Undoes migration 13 (subagent approvals), back to the version 13 schema. */
const TO_V13 = 'alter table approvals drop column agent_id; alter table approvals drop column agent_name;';
const TO_V12 = `${TO_V13} alter table tasks drop column agent;`;
const TO_V11 = `${TO_V12} alter table threads drop column started_by;`;
/** Undoes migration 11 (imported sessions), back to the shared files schema. */
const TO_V10 = `${TO_V11} alter table tasks drop column imported_from; alter table tasks drop column import_context;`;
/** Undoes migration 7 (the task MCP token), back to the plan 9 schema. */
/** Undoes migration 10 (shared files), back to the thread groups schema. */
const TO_V9 = `${TO_V10} drop table shared_files;`;
const TO_V8 = `${TO_V9} drop table thread_groups; alter table threads drop column position;`;
const TO_V6 = `${TO_V8} drop index tasks_token; alter table tasks drop column token_hash;`;
/** Undoes migrations 7 and 6 (plan 9), back to the plan 8 schema. */
const TO_V5 = `${TO_V6} alter table tasks drop column pending_attachments; drop table uploads;`;
/** Undoes migrations 7 to 5 (plan 8), back to the plan 7 schema. */
const TO_V4 = `${TO_V5} alter table tasks drop column commands_version; drop table task_commands; drop table project_commands;`;
/** Undoes migrations 7 to 4 (plan 7), back to the plan 6 schema. */
const TO_V3 = `${TO_V4} drop index events_at; alter table threads drop column pinned; alter table threads drop column "group";
  alter table threads drop column archived_at; alter table threads drop column unarchived_at; alter table threads drop column task_model; alter table threads drop column task_effort;
  alter table tasks drop column effort; drop table turn_costs;`;

function memoryStore(start = Date.parse('2026-12-08T00:00:00Z')) {
  let now = start;
  const store = new Store(openDb(':memory:'), () => now);
  return { store, tick: (ms = 1000) => { now += ms; } };
}

function addTask(store: Store, threadId: string) {
  return store.insertTask({ threadId, machine: 'pc', project: 'demo', title: 'Fix it', mode: 'auto', model: null, state: 'queued', source: 'user', pendingPrompt: 'fix it' });
}

describe('Store', () => {
  it('lists threads with the most recently active first', () => {
    const { store, tick } = memoryStore();
    const a = store.createThread('A');
    tick();
    const b = store.createThread('B');
    tick();
    store.touchThread(a.id);
    expect(store.listThreads().map(t => t.title)).toEqual(['A', 'B']);
    expect(store.getThread(b.id)).toMatchObject({ title: 'B', lastSeq: 0 });
    expect(store.getThread('00000000-0000-4000-8000-000000000000')).toBeNull();
  });

  it("stamps a thread's updatedAt with each of its events' time, and not on task events or task changes", () => {
    const { store, tick } = memoryStore();
    const t = store.createThread('A');
    const task = addTask(store, t.id);
    tick();
    const e = store.appendEvent(threadStream(t.id), { type: 'router_text', text: 'done' });
    expect(store.getThread(t.id)!.updatedAt).toBe(e.at);
    tick();
    store.appendEvent(taskStream(task.id), { type: 'notice', text: 'output' });
    store.updateTask(task.id, { procLastSeq: 4, mode: 'bypass' });
    store.patchThread(t.id, { pinned: true });
    expect(store.getThread(t.id)!.updatedAt).toBe(e.at);
  });

  it('numbers events per stream without gaps and pages them', () => {
    const { store } = memoryStore();
    const t = store.createThread('A');
    for (let i = 1; i <= 5; i++) store.appendEvent(threadStream(t.id), { type: 'notice', text: `n${i}` });
    store.appendEvent(taskStream('x'), { type: 'notice', text: 'other stream' });
    expect(store.readEvents(threadStream(t.id)).map(e => e.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(store.readEvents(threadStream(t.id), 3, 1).map(e => e.body)).toEqual([{ type: 'notice', text: 'n4' }]);
    expect(store.readEvents(taskStream('x')).map(e => e.seq)).toEqual([1]);
    expect(store.getThread(t.id)!.lastSeq).toBe(5);
  });

  it('emits appended events only after the transaction commits, and none on rollback', () => {
    const { store } = memoryStore();
    const seen: Array<[string, StoredEvent<unknown>]> = [];
    store.on('appended', (stream, event) => seen.push([stream, event]));
    store.tx(() => {
      store.appendEvent('s', { n: 1 });
      store.appendEvent('s', { n: 2 });
      expect(seen).toEqual([]);
    });
    expect(seen.map(([, e]) => e.seq)).toEqual([1, 2]);
    expect(() => store.tx(() => { store.appendEvent('s', { n: 3 }); throw new Error('no'); })).toThrow('no');
    expect(store.readEvents('s').map(e => e.seq)).toEqual([1, 2]);
    expect(seen).toHaveLength(2);
  });

  it('inserts, updates and filters tasks', () => {
    const { store, tick } = memoryStore();
    const t = store.createThread('A');
    const task = addTask(store, t.id);
    expect(task).toMatchObject({ state: 'queued', fork: false, procLastSeq: 0, costUsd: 0, pendingPrompt: 'fix it' });
    tick();
    const updated = store.updateTask(task.id, { state: 'working', procId: 'p1', fork: true });
    expect(updated).toMatchObject({ state: 'working', procId: 'p1', fork: true });
    expect(updated.updatedAt > task.updatedAt).toBe(true);
    expect(store.listTasks({ states: ['working'] }).map(x => x.id)).toEqual([task.id]);
    expect(store.listTasks({ states: [] })).toEqual([]);
    expect(store.listTasks({ machine: 'mac' })).toEqual([]);
    expect(() => store.updateTask(task.id, { nope: 1 } as never)).toThrow('not a task column');
    store.appendEvent(taskStream(task.id), { type: 'notice', text: 'x' });
    expect(store.taskInfo(store.getTask(task.id)!)).toMatchObject({ id: task.id, threadId: t.id, lastSeq: 1, state: 'working' });
  });

  it('lists recent tasks across threads by creation time, newest first, up to a limit', () => {
    const { store, tick } = memoryStore();
    const a = store.createThread('A');
    const b = store.createThread('B');
    const first = addTask(store, a.id);
    tick();
    const second = addTask(store, b.id);
    tick();
    const third = addTask(store, a.id);
    tick();
    store.updateTask(first.id, { state: 'working' });
    expect(store.recentTasks(10).map(t => t.id)).toEqual([third.id, second.id, first.id]);
    expect(store.recentTasks(2).map(t => t.id)).toEqual([third.id, second.id]);
    expect(store.recentTasks(10)[2]).toMatchObject({ state: 'working', fork: false });
  });

  it('ignores a repeated approval request and reports the thread', () => {
    const { store } = memoryStore();
    const t = store.createThread('A');
    const task = addTask(store, t.id);
    const a = store.insertApproval({ taskId: task.id, requestId: 'r1', kind: 'permission', toolName: 'Bash', input: { command: 'ls' }, summary: 'Bash: ls', reason: null });
    expect(a).toMatchObject({ threadId: t.id, state: 'pending', sent: false, input: { command: 'ls' } });
    expect(store.insertApproval({ taskId: task.id, requestId: 'r1', kind: 'permission', toolName: 'Bash', input: {}, summary: 'x', reason: null })).toBeNull();
    store.updateApproval(a!.id, { state: 'allowed', response: '{"x":1}' });
    expect(store.listApprovals({ unsent: true }).map(x => x.id)).toEqual([a!.id]);
    store.updateApproval(a!.id, { sent: true });
    expect(store.listApprovals({ unsent: true })).toEqual([]);
    expect(store.listApprovals({ state: 'allowed', taskId: task.id })).toHaveLength(1);
    expect(store.getApprovalByRequest(task.id, 'r1')!.id).toBe(a!.id);
  });

  it('keeps an approval\'s permission suggestions as sent, or null', () => {
    const { store } = memoryStore();
    const task = addTask(store, store.createThread('A').id);
    const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm --version' }], behavior: 'allow', destination: 'localSettings' }];
    const base = { taskId: task.id, kind: 'permission', toolName: 'Bash', input: { command: 'npm --version' }, summary: 'Bash: npm --version', reason: null } as const;
    const a = store.insertApproval({ ...base, requestId: 'r1', suggestions })!;
    expect(store.getApproval(a.id)!.suggestions).toEqual(suggestions);
    expect(store.insertApproval({ ...base, requestId: 'r2' })!.suggestions).toBeNull();
    expect(store.insertApproval({ ...base, requestId: 'r3', suggestions: null })!.suggestions).toBeNull();
  });

  it('adds the suggestions column to a plan 5 database, null for its approvals', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sb-db-')), 'c.db');
    const old = new Store(openDb(file));
    const task = addTask(old, old.createThread('A').id);
    const a = old.insertApproval({ taskId: task.id, requestId: 'r1', kind: 'permission', toolName: 'Bash', input: {}, summary: 'Bash', reason: null })!;
    // Back to the plan 5 schema (version 2), as a deployed coordinator has it.
    old.db.exec(`${TO_V3} alter table approvals drop column suggestions; pragma user_version = 2`);
    old.db.close();
    const upgraded = new Store(openDb(file));
    expect(upgraded.getApproval(a.id)).toMatchObject({ id: a.id, suggestions: null });
    expect((upgraded.db.prepare('pragma user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION);
    upgraded.db.close();
  });

  it('upgrades a plan 6 database: threads unpinned, ungrouped, not archived, with no defaults; tasks with no effort', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sb-db-')), 'c.db');
    const old = new Store(openDb(file));
    const thread = old.createThread('A');
    const task = addTask(old, thread.id);
    old.appendEvent(taskStream(task.id), { type: 'turn_done', result: 'ok', isError: false, costUsd: 0.25, durationMs: 1 });
    old.appendEvent(taskStream(task.id), { type: 'notice', text: 'not a turn' });
    old.db.exec(`${TO_V3} pragma user_version = 3`);
    old.db.close();
    const upgraded = new Store(openDb(file));
    // The cost ledger starts with the turns the plan 6 database recorded as events.
    const day = '2000-01-01T00:00:00.000Z';
    expect(upgraded.stats(day, day)).toMatchObject({ costToday: 0.25, costWeek: 0.25, turnsToday: 1 });
    expect((upgraded.db.prepare('pragma user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION);
    expect(upgraded.getThread(thread.id)).toMatchObject({ title: 'A', pinned: false, group: null, archivedAt: null, taskModel: null, taskEffort: null });
    expect(upgraded.db.prepare('select unarchived_at from threads where id = ?').get(thread.id)).toEqual({ unarchived_at: null });
    expect(upgraded.getTask(task.id)).toMatchObject({ effort: null });
    expect(upgraded.taskInfo(upgraded.getTask(task.id)!)).toMatchObject({ effort: null });
    upgraded.db.close();
  });

  it('upgrades a plan 7 database: tasks at commands version 0 with no command lists', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sb-db-')), 'c.db');
    const old = new Store(openDb(file));
    const task = addTask(old, old.createThread('A').id);
    old.db.exec(`${TO_V4} pragma user_version = 4`);
    old.db.close();
    const upgraded = new Store(openDb(file));
    expect(SCHEMA_VERSION).toBe(14);
    expect((upgraded.db.prepare('pragma user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION);
    expect(upgraded.taskInfo(upgraded.getTask(task.id)!)).toMatchObject({ id: task.id, commandsVersion: 0 });
    expect([upgraded.taskCommands(task.id), upgraded.projectCommands('pc', 'demo')]).toEqual([null, null]);
    upgraded.db.close();
  });

  it('leaves a version 5 database usable by a version 4 coordinator: new columns have defaults, no foreign keys', () => {
    const { store } = memoryStore();
    const thread = store.createThread('A');
    const task = addTask(store, thread.id);
    store.setTaskCommands(task.id, { commands: [{ name: 'compact', description: '', argumentHint: '' }], origin: 'init' });
    // What a plan 7 coordinator writes: tasks without commands_version, and deletes that do not know task_commands.
    store.db.prepare(`insert into tasks (id, thread_id, machine, project, title, mode, state, source, last_activity, created_at, updated_at)
      values ('old-task', ?, 'pc', 'demo', 't', 'auto', 'queued', 'user', 'x', 'x', 'x')`).run(thread.id);
    expect(store.getTask('old-task')!.commandsVersion).toBe(0);
    expect(() => store.db.exec(`delete from tasks where id = '${task.id}'`)).not.toThrow();
  });

  it('keeps each task\'s command list with its version, and one list per machine and project', () => {
    const { store } = memoryStore();
    const thread = store.createThread('A');
    const task = addTask(store, thread.id);
    const compact = { name: 'compact', description: 'Compact', argumentHint: '<instructions>' };
    store.setTaskCommands(task.id, { commands: [compact], origin: 'changed' });
    store.setTaskCommands(task.id, { commands: [compact, { name: 'context', description: '', argumentHint: '' }], origin: 'changed' });
    expect(store.taskCommands(task.id)).toEqual({ commands: [compact, { name: 'context', description: '', argumentHint: '' }], origin: 'changed' });
    expect(store.getTask(task.id)!.commandsVersion).toBe(2);
    store.setProjectCommands('pc', 'demo', { commands: [compact], origin: 'init' });
    store.setProjectCommands('pc', 'demo', { commands: [compact], origin: 'changed' });
    expect(store.projectCommands('pc', 'demo')).toEqual({ commands: [compact], origin: 'changed' });
    expect(store.projectCommands('mac', 'demo')).toBeNull();
    // Deleting the thread removes its tasks' lists; the project's stays.
    store.deleteThread(thread.id);
    expect(store.taskCommands(task.id)).toBeNull();
    expect(store.projectCommands('pc', 'demo')).not.toBeNull();
  });

  it('keeps push subscriptions, audit, and key-value settings', () => {
    const { store, tick } = memoryStore();
    store.savePushSubscription('https://push.example/1', { p256dh: 'a', auth: 'b' });
    store.savePushSubscription('https://push.example/1', { p256dh: 'c', auth: 'd' });
    expect(store.listPushSubscriptions()).toEqual([{ endpoint: 'https://push.example/1', keys: { p256dh: 'c', auth: 'd' } }]);
    store.deletePushSubscription('https://push.example/1');
    expect(store.listPushSubscriptions()).toEqual([]);
    store.audit('task_start', 'user', 'first', { machine: 'pc' });
    tick();
    store.audit('task_stop', 'router', 'second');
    expect(store.listAudit().map(r => [r.action, r.source, r.machine])).toEqual([['task_stop', 'router', null], ['task_start', 'user', 'pc']]);
    expect(store.getKv('missing')).toBeNull();
    store.setKv('settings', { usageAlerts: true });
    expect(store.getKv('settings')).toEqual({ usageAlerts: true });
  });

  it('keeps data and the schema version across reopening a file', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sb-db-')), 'c.db');
    const first = new Store(openDb(file));
    first.createThread('kept');
    first.db.close();
    const second = new Store(openDb(file));
    expect(second.listThreads().map(t => t.title)).toEqual(['kept']);
    expect((second.db.prepare('pragma user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION);
    second.db.close();
  });
});

describe('uploads', () => {
  it('keeps an upload per thread, marks it sent, sweeps old unsent ones and goes with its thread', () => {
    const { store } = memoryStore();
    const t = store.createThread('x');
    const u = store.insertUpload({ id: 'up_aaaaaaaaaaaaaaaa', threadId: t.id, name: 'a.txt', mime: 'text/plain', size: 3 });
    expect(store.getUpload(u.id)).toMatchObject({ threadId: t.id, name: 'a.txt', sent: false });
    store.markUploadsSent([u.id]);
    expect(store.getUpload(u.id)?.sent).toBe(true);
    store.insertUpload({ id: 'up_bbbbbbbbbbbbbbbb', threadId: t.id, name: 'b.txt', mime: 'text/plain', size: 1 });
    expect(store.unsentUploadsBefore(new Date(Date.now() + 1000).toISOString())).toEqual(['up_bbbbbbbbbbbbbbbb']);
    expect(store.threadUploads(t.id).sort()).toEqual(['up_aaaaaaaaaaaaaaaa', 'up_bbbbbbbbbbbbbbbb']);
    store.deleteUploads(['up_bbbbbbbbbbbbbbbb']);
    expect(store.getUpload('up_bbbbbbbbbbbbbbbb')).toBeNull();
    store.deleteThread(t.id);
    expect(store.getUpload(u.id)).toBeNull();
  });

  it('upgrades a version 8 database: the groups in use become the user\'s groups, in name order', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sb-db-')), 'c.db');
    const old = new Store(openDb(file));
    const a = old.createThread('A');
    old.patchThread(a.id, { group: 'work' });
    old.patchThread(old.createThread('B').id, { group: 'Home' });
    old.createThread('C');
    old.db.exec(`${TO_V8} pragma user_version = 8`);
    old.db.close();
    const upgraded = new Store(openDb(file));
    expect(upgraded.listGroups()).toEqual([{ name: 'Home', position: 0 }, { name: 'work', position: 1 }]);
    expect(upgraded.getThread(a.id)).toMatchObject({ group: 'work', position: null });
  });

  it('upgrades a version 9 database: it gains the shared files table', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sb-store-')), 'c.db');
    const old = new Store(openDb(file));
    old.createThread('A');
    old.db.exec(`${TO_V9} pragma user_version = 9`);
    old.db.close();
    const upgraded = new Store(openDb(file));
    expect(upgraded.listThreads()).toHaveLength(1);
    const row = upgraded.insertSharedFile({
      id: 'sf_x', taskId: 't', threadId: 'th', machine: 'pc', project: 'demo', runnerId: 'rs_x', name: 'a.txt', mime: 'text/plain', size: 1,
      expiresAt: '2026-12-20T00:00:00.000Z',
    });
    expect(upgraded.getSharedFile('sf_x')).toEqual(row);
  });

  it('upgrades a version 13 database: its approvals are the tasks\' own (no subagent)', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sb-db-')), 'c.db');
    const old = new Store(openDb(file));
    const task = addTask(old, old.createThread('A').id);
    old.db.exec(`${TO_V13} pragma user_version = 13`);
    old.db.prepare(`insert into approvals (id, task_id, request_id, kind, tool_name, input, summary, state, created_at)
      values ('ap1', ?, 'r1', 'permission', 'Bash', '{}', 'Bash: ls', 'pending', '2026-12-08T00:00:00Z')`).run(task.id);
    old.db.close();
    const upgraded = new Store(openDb(file));
    expect(upgraded.getApproval('ap1')).toMatchObject({ agentId: null, agentName: null });
    const row = upgraded.insertApproval({ taskId: task.id, requestId: 'r2', kind: 'permission', toolName: 'Bash', input: {}, summary: 'Bash: ls', reason: null, agentId: 'a7', agentName: 'Look around' })!;
    expect(upgraded.getApproval(row.id)).toMatchObject({ agentId: 'a7', agentName: 'Look around' });
    upgraded.db.close();
  });

  it('upgrades a version 12 database: every task is a Claude task', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sb-db-')), 'c.db');
    const old = new Store(openDb(file));
    const task = addTask(old, old.createThread('A').id);
    old.db.exec(`${TO_V12} pragma user_version = 12`);
    old.db.close();
    const upgraded = new Store(openDb(file));
    expect(upgraded.getTask(task.id)!.agent).toBe('claude');
    expect('agent' in upgraded.taskInfo(upgraded.getTask(task.id)!)).toBe(false);
    upgraded.db.close();
  });

  it('upgrades a plan 9 database: tasks with no MCP token, found by the hash of a new one', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sb-db-')), 'c.db');
    const old = new Store(openDb(file));
    const task = addTask(old, old.createThread('A').id);
    old.db.exec(`${TO_V6} pragma user_version = 6`);
    old.db.close();
    const upgraded = new Store(openDb(file));
    expect(upgraded.getTask(task.id)!.tokenHash).toBeNull();
    expect(upgraded.taskByTokenHash('a'.repeat(64))).toBeNull();
    upgraded.updateTask(task.id, { tokenHash: 'a'.repeat(64) });
    expect(upgraded.taskByTokenHash('a'.repeat(64))!.id).toBe(task.id);
    upgraded.db.close();
  });

  it('upgrades a version 7 database: every source that is not the router becomes "user"', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sb-db-')), 'c.db');
    const old = new Store(openDb(file));
    const thread = old.createThread('A');
    const task = addTask(old, thread.id);
    const byRouter = addTask(old, thread.id);
    // An older coordinator wrote another name for the person using it; any value but 'router' was theirs.
    old.db.prepare(`update tasks set source = 'owner' where id = ?`).run(task.id);
    old.db.prepare(`update tasks set source = 'router' where id = ?`).run(byRouter.id);
    old.db.prepare(`insert into audit (at, action, source, detail) values ('x', 'thread_delete', 'owner', 'd'), ('x', 'handoff', 'router', 'h')`).run();
    old.appendEvent(taskStream(task.id), { type: 'user_message', text: 'hi', source: 'owner' } as unknown as TaskEventBody);
    old.appendEvent(taskStream(task.id), { type: 'user_message', text: 'go', source: 'router' });
    old.appendEvent(taskStream(task.id), { type: 'notice', text: 'n' });
    old.updateRouter(thread.id, { queue: [
      { kind: 'owner', text: 'a', allowBypass: false, forcedMachine: null }, { kind: 'notice', text: 'b', allowBypass: false, forcedMachine: null },
    ] as unknown as RouterRow['queue'] });
    old.db.exec(`${TO_V8} pragma user_version = 7`);
    old.db.close();
    const upgraded = new Store(openDb(file));
    expect(SCHEMA_VERSION).toBe(14);
    expect([upgraded.getTask(task.id)!.source, upgraded.getTask(byRouter.id)!.source]).toEqual(['user', 'router']);
    expect(upgraded.db.prepare('select source from audit order by id').all()).toEqual([{ source: 'user' }, { source: 'router' }]);
    const events = upgraded.readEvents<TaskEventBody>(taskStream(task.id), 0, 10).map(e => e.body);
    expect(events).toEqual([
      { type: 'user_message', text: 'hi', source: 'user' }, { type: 'user_message', text: 'go', source: 'router' }, { type: 'notice', text: 'n' },
    ]);
    expect(upgraded.getRouter(thread.id)!.queue.map(q => q.kind)).toEqual(['user', 'notice']);
    upgraded.db.close();
  });

  it("keeps a task's pending attachments with its pending prompt", () => {
    const { store } = memoryStore();
    const task = addTask(store, store.createThread('x').id);
    expect(store.getTask(task.id)?.pendingAttachments).toBeNull();
    const rec = { id: 'up_aaaaaaaaaaaaaaaa', name: 'a', mime: 'text/plain', size: 1, kind: 'saved' as const, path: '.switchboard/uploads/a', lines: 1 };
    store.updateTask(task.id, { pendingAttachments: [rec] });
    expect(store.getTask(task.id)?.pendingAttachments).toEqual([rec]);
    expect(store.listTasks({ threadId: task.threadId })[0].pendingAttachments).toEqual([rec]);
    store.updateTask(task.id, { pendingAttachments: null });
    expect(store.getTask(task.id)?.pendingAttachments).toBeNull();
  });
});
