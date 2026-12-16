import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ThreadEventBody } from '@switchboard/protocol';
import { startCoordinator, stateOf, threadEvents, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil as waitBriefly, type TestRunner } from './runners.ts';

// Renaming through MCP: the router renames its thread or a task in it; a task's own Claude renames its task or its
// thread through the task MCP server (/mcp/task), with a token per process.

const SPAWN_WAIT = 30_000;
const waitUntil = (cond: () => boolean) => waitBriefly(cond, SPAWN_WAIT);

const runners: TestRunner[] = [];
const coordinators: TestCoordinator[] = [];
afterEach(async () => {
  for (const c of coordinators.splice(0)) await c.close();
  for (const r of runners.splice(0)) await r.stop();
});

async function setup(pcFeatures?: string[]) {
  const pc = await startTestRunner('pc', { projects: ['demo'], ...(pcFeatures ? { features: pcFeatures } : {}) });
  const mac = await startTestRunner('mac', { projects: ['ios'], router: true });
  runners.push(pc, mac);
  const c = await startCoordinator([pc, mac], { api: true, initTimeoutMs: SPAWN_WAIT });
  coordinators.push(c);
  c.tasks.mcpUrl = () => `${c.apiUrl}/mcp/task`;
  return { pc, mac, c, thread: c.store.createThread('New thread') };
}

const mcpLine = (name: string, args: unknown) => `mcp ${name} ${JSON.stringify(args)}`;
const routerTexts = (c: TestCoordinator, threadId: string) =>
  threadEvents(c, threadId).filter((e): e is Extract<ThreadEventBody, { type: 'router_text' }> => e.type === 'router_text').map(e => e.text);
const newTask = (c: TestCoordinator, threadId: string, prompt: string) =>
  c.tasks.create({ threadId, machine: 'pc', project: 'demo', prompt, title: 'Old name', mode: 'auto', ifOffline: 'refuse', source: 'user' });
const initOf = (r: TestRunner, procId: string) => readFileSync(join(r.dataDir, 'logs', `${procId}.jsonl`), 'utf8').split('\n').filter(Boolean)
  .map(l => JSON.parse(l) as Record<string, unknown>).find(l => l.subtype === 'init')!;

describe('rename tools', { timeout: 2 * SPAWN_WAIT }, () => {
  it('lets the router rename its thread and a task in it, and every client hears of it', async () => {
    const { c, thread } = await setup();
    const task = await newTask(c, thread.id, 'work');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    await c.threads.post(thread.id, [mcpLine('rename_thread', { title: '  Release notes  ' }), mcpLine('rename_task', { taskId: task.id, title: 'Draft' })].join('\n'), 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.startsWith('router:')));
    expect(c.store.getThread(thread.id)!.title).toBe('Release notes');
    expect(c.store.getTask(task.id)!.title).toBe('Draft');
    expect(c.live).toContainEqual({ kind: 'thread', thread: expect.objectContaining({ id: thread.id, title: 'Release notes' }) });
    expect(c.live).toContainEqual(expect.objectContaining({ kind: 'task', task: expect.objectContaining({ id: task.id, title: 'Draft' }) }));
  });

  it('refuses an empty title, and a task of another thread', async () => {
    const { c, thread } = await setup();
    const other = c.store.createThread('Other');
    const task = await newTask(c, other.id, 'work');
    c.threads.rename(thread.id, 'Kept');
    await c.threads.post(thread.id, [mcpLine('rename_thread', { title: '   ' }), mcpLine('rename_task', { taskId: task.id, title: 'Mine now' })].join('\n'), 'refuse');
    await waitUntil(() => routerTexts(c, thread.id).some(t => t.startsWith('router:')));
    const reply = routerTexts(c, thread.id).find(t => t.startsWith('router:'))!;
    expect(reply).toContain('rename_thread: Invalid arguments: title');
    expect(reply).toContain(`rename_task: there is no task ${task.id} in this thread`);
    expect(c.store.getThread(thread.id)!.title).toBe('Kept');
    expect(c.store.getTask(task.id)!.title).toBe('Old name');
  });

  it('lets a task rename itself and its thread through its own MCP server, without a permission card', async () => {
    const { c, pc, thread } = await setup();
    const task = await newTask(c, thread.id, [mcpLine('rename_task', { title: 'Fix the totals' }), mcpLine('rename_thread', { title: 'Totals' })].join('\n'));
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    expect(c.store.getTask(task.id)!.title).toBe('Fix the totals');
    expect(c.store.getThread(thread.id)!.title).toBe('Totals');
    expect(c.store.listApprovals({ taskId: task.id })).toEqual([]);
    const init = initOf(pc, c.store.getTask(task.id)!.procId!);
    expect(init.mcp_servers).toEqual([{ name: 'switchboard', status: 'connected' }]);
    expect(init.tools).toEqual(expect.arrayContaining(['mcp__switchboard__rename_task', 'mcp__switchboard__rename_thread', 'mcp__switchboard__share_file']));
    const argv = init.argv as string[];
    expect(argv[argv.indexOf('--allowedTools') + 1]).toBe('mcp__switchboard__rename_task,mcp__switchboard__rename_thread,mcp__switchboard__share_file,mcp__switchboard__start_task,mcp__switchboard__child_tasks,mcp__switchboard__child_task_result,mcp__switchboard__stop_child_task');
    expect(argv).not.toContain('--strict-mcp-config');
    // Only the hash of the token is kept.
    expect(c.store.getTask(task.id)!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('answers 401 to an unknown task token, and 405 to a GET', async () => {
    const { c } = await setup();
    const call = (token: string) => fetch(`${c.apiUrl}/mcp/task`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect((await call('x'.repeat(64))).status).toBe(401);
    expect((await fetch(`${c.apiUrl}/mcp/task`)).status).toBe(405);
  });

  it('gives no MCP server to a task on a runner without the task-mcp feature', async () => {
    const { c, pc, thread } = await setup(['uploads', 'title']);
    const task = await newTask(c, thread.id, 'plain');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const init = initOf(pc, c.store.getTask(task.id)!.procId!);
    expect(init.mcp_servers).toEqual([]);
    expect(init.argv).not.toContain('--mcp-config');
    expect(c.store.getTask(task.id)!.tokenHash).toBeNull();
  });
});
