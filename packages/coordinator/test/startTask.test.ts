import { afterEach, describe, expect, it } from 'vitest';
import { START_TASK_TOOL, type StartTaskRequest } from '@switchboard/protocol';
import { startCoordinator, stateOf, taskEvents, threadEvents, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil as waitBriefly, type TestRunner } from './runners.ts';
import type { TestCoordinatorOptions } from './coordinator.ts';

// A task starts another task through its own MCP server (start_task): the user approves a card on the asking task, the
// new task appears in the same thread (source task, parentTaskId), the asking task reads its result, and the router hears.

const SPAWN_WAIT = 30_000;
const waitUntil = (cond: () => boolean) => waitBriefly(cond, SPAWN_WAIT);

const runners: TestRunner[] = [];
const coordinators: TestCoordinator[] = [];
afterEach(async () => {
  for (const c of coordinators.splice(0)) await c.close();
  for (const r of runners.splice(0)) await r.stop();
});

async function setup(opts: Partial<TestCoordinatorOptions> = {}) {
  const pc = await startTestRunner('pc', { projects: ['demo', 'other'] });
  const mac = await startTestRunner('mac', { projects: ['ios'], router: true });
  runners.push(pc, mac);
  const c = await startCoordinator([pc, mac], { api: true, initTimeoutMs: SPAWN_WAIT, ...opts });
  coordinators.push(c);
  c.tasks.mcpUrl = () => `${c.apiUrl}/mcp/task`;
  return { c, thread: c.store.createThread('New thread') };
}

const mcpLine = (name: string, args: unknown) => `mcp ${name} ${JSON.stringify(args)}`;
const newTask = (c: TestCoordinator, threadId: string, prompt: string, mode: 'auto' | 'bypass' = 'auto') =>
  c.tasks.create({ threadId, machine: 'pc', project: 'demo', prompt, title: 'Parent', mode, ifOffline: 'refuse', source: 'user' });
const pendingCard = (c: TestCoordinator, taskId: string) => c.store.listApprovals({ taskId, state: 'pending' })[0];
/** The asking task's last reply ("router: <tool>: <answer>", as the fake Claude puts it). */
const lastReply = (c: TestCoordinator, taskId: string) => c.store.lastTurnResult(taskId) ?? '';
const childrenOf = (c: TestCoordinator, threadId: string, parentId: string) =>
  c.store.listTasks({ threadId }).filter(t => t.parentTaskId === parentId);

describe('start_task', { timeout: 3 * SPAWN_WAIT }, () => {
  it('asks the user on a card, then starts the task in the same thread, and the asking task reads its result', async () => {
    const { c, thread } = await setup();
    const parent = await newTask(c, thread.id, mcpLine('start_task', { machine: 'pc', project: 'other', prompt: 'hello', title: 'Child' }));
    await waitUntil(() => pendingCard(c, parent.id) !== undefined);
    const card = pendingCard(c, parent.id);
    expect(card.toolName).toBe(START_TASK_TOOL);
    expect(card.kind).toBe('permission');
    expect(card.suggestions).toBeNull();
    const input = card.input as StartTaskRequest;
    expect(input).toMatchObject({ machine: 'pc', project: 'other', mode: 'auto', prompt: 'hello', title: 'Child', depth: 1 });
    expect(input.parent).toEqual({ id: parent.id, title: 'Parent', machine: 'pc', project: 'demo', mode: 'auto' });
    expect(card.reason).toContain('in Auto mode');
    expect(card.summary).toBe('mcp__switchboard__start_task: pc/other: Child');
    await waitUntil(() => c.pushes.some(p => p.body.includes('wants to start a task on the pc in other')));
    expect(stateOf(c, parent.id)).toBe('waiting');
    // Nothing starts before the answer.
    expect(childrenOf(c, thread.id, parent.id)).toEqual([]);

    await c.tasks.decide(card.id, { decision: 'allow' }, 'user');
    await waitUntil(() => stateOf(c, parent.id) === 'idle');
    const [child] = childrenOf(c, thread.id, parent.id);
    expect(child).toMatchObject({ threadId: thread.id, source: 'task', parentTaskId: parent.id, machine: 'pc', project: 'other', title: 'Child', mode: 'auto' });
    expect(lastReply(c, parent.id)).toContain(`"id": "${child.id}"`);
    expect(threadEvents(c, thread.id)).toContainEqual(expect.objectContaining({ type: 'task_created', taskId: child.id, source: 'task' }));
    expect(taskEvents(c, child.id)).toContainEqual(expect.objectContaining({ type: 'user_message', text: 'hello', source: 'task' }));
    // The card's answer never went to Claude (it was not Claude's request).
    expect(c.store.getApproval(card.id)!.state).toBe('allowed');

    await c.tasks.message(parent.id, mcpLine('child_task_result', { taskId: child.id, waitSeconds: 20 }), 'user');
    await waitUntil(() => lastReply(c, parent.id).startsWith('router: child_task_result'));
    expect(lastReply(c, parent.id)).toContain('echo: hello');
    expect(lastReply(c, parent.id)).toContain('"done": true');

    await c.tasks.message(parent.id, mcpLine('child_tasks', {}), 'user');
    await waitUntil(() => lastReply(c, parent.id).startsWith('router: child_tasks'));
    expect(lastReply(c, parent.id)).toContain(child.id);

    // The thread's router hears of the new task as it does of the user's own, naming the task that started it.
    const childNotice = (text: string) => text.startsWith(`[Switchboard] Task "Child" (id ${child.id})`);
    await waitUntil(() => (c.store.getRouter(thread.id)?.queue ?? []).some(m => childNotice(m.text)));
    const notice = c.store.getRouter(thread.id)!.queue.find(m => childNotice(m.text))!;
    expect(notice.text).toContain(`started by task "Parent" (id ${parent.id})`);
  });

  it('starts nothing when the user says no', async () => {
    const { c, thread } = await setup();
    const parent = await newTask(c, thread.id, mcpLine('start_task', { machine: 'pc', project: 'other', prompt: 'hello' }));
    await waitUntil(() => pendingCard(c, parent.id) !== undefined);
    await c.tasks.decide(pendingCard(c, parent.id).id, { decision: 'deny', note: 'do it here instead' }, 'user');
    await waitUntil(() => stateOf(c, parent.id) === 'idle');
    expect(lastReply(c, parent.id)).toContain('"started": false');
    expect(lastReply(c, parent.id)).toContain('"note": "do it here instead"');
    expect(c.store.listTasks({ threadId: thread.id })).toHaveLength(1);
  });

  it('never gives a new task more permission than the asking task has, and says Bypass on the card', async () => {
    const { c, thread } = await setup();
    const auto = await newTask(c, thread.id, mcpLine('start_task', { machine: 'pc', project: 'other', prompt: 'hello', mode: 'bypass' }));
    await waitUntil(() => stateOf(c, auto.id) === 'idle');
    expect(lastReply(c, auto.id)).toContain('cannot run in Bypass');
    expect(c.store.listApprovals({ taskId: auto.id })).toEqual([]);

    const bypass = await newTask(c, thread.id, mcpLine('start_task', { machine: 'pc', project: 'other', prompt: 'hello', mode: 'bypass' }), 'bypass');
    await waitUntil(() => pendingCard(c, bypass.id) !== undefined);
    const card = pendingCard(c, bypass.id);
    expect((card.input as StartTaskRequest).mode).toBe('bypass');
    expect(card.reason).toContain('Bypass mode: it would run every command without asking you');
    await c.tasks.decide(card.id, { decision: 'allow' }, 'user');
    await waitUntil(() => childrenOf(c, thread.id, bypass.id).length === 1);
    expect(childrenOf(c, thread.id, bypass.id)[0].mode).toBe('bypass');
  });

  it('caps how many tasks a task starts and how deep they nest', async () => {
    const { c, thread } = await setup({ maxChildTasks: 1, maxTaskDepth: 1 });
    const start = (prompt: string) => mcpLine('start_task', { machine: 'pc', project: 'other', prompt });
    // The child's own start_task is refused: it is one deep already.
    const parent = await newTask(c, thread.id, start(start('grandchild')));
    await waitUntil(() => pendingCard(c, parent.id) !== undefined);
    await c.tasks.decide(pendingCard(c, parent.id).id, { decision: 'allow' }, 'user');
    await waitUntil(() => stateOf(c, parent.id) === 'idle');
    const [child] = childrenOf(c, thread.id, parent.id);
    await waitUntil(() => stateOf(c, child.id) === 'idle');
    expect(lastReply(c, child.id)).toContain('tasks may nest only 1 deep');
    expect(c.store.listApprovals({ taskId: child.id })).toEqual([]);

    await c.tasks.message(parent.id, start('again'), 'user');
    await waitUntil(() => lastReply(c, parent.id).includes('the limit'));
    expect(c.store.listApprovals({ taskId: parent.id, state: 'pending' })).toEqual([]);
    expect(childrenOf(c, thread.id, parent.id)).toHaveLength(1);
  });

  it('reads and stops only the tasks it started', async () => {
    const { c, thread } = await setup();
    const other = await newTask(c, thread.id, 'work');
    await waitUntil(() => stateOf(c, other.id) === 'idle');
    const parent = await newTask(c, thread.id, [mcpLine('child_task_result', { taskId: other.id }), mcpLine('stop_child_task', { taskId: other.id })].join('\n'));
    await waitUntil(() => stateOf(c, parent.id) === 'idle');
    expect(lastReply(c, parent.id)).toContain(`child_task_result: task ${other.id} is not one this task started`);
    expect(lastReply(c, parent.id)).toContain(`stop_child_task: task ${other.id} is not one this task started`);
    expect(stateOf(c, other.id)).toBe('idle');
  });

  it('can be turned off', async () => {
    const { c, thread } = await setup({ maxChildTasks: 0 });
    const parent = await newTask(c, thread.id, mcpLine('start_task', { machine: 'pc', project: 'other', prompt: 'hello' }));
    await waitUntil(() => stateOf(c, parent.id) === 'idle');
    expect(lastReply(c, parent.id)).toContain('turned off');
  });

  it('allows Switchboard\'s own task tools when Claude asks, without a card (a runner that does not allow them up front)', async () => {
    const { c, thread } = await setup();
    const task = await newTask(c, thread.id, 'tool mcp__switchboard__child_tasks {}');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    expect(lastReply(c, task.id)).toBe('done');
    expect(c.store.listApprovals({ taskId: task.id })).toEqual([]);
    // Any other MCP tool still asks.
    await c.tasks.message(task.id, 'tool mcp__other__thing {}', 'user');
    await waitUntil(() => pendingCard(c, task.id) !== undefined);
    expect(pendingCard(c, task.id).toolName).toBe('mcp__other__thing');
  });

  it('tells tasks to use start_task and never the REST API', async () => {
    const { c } = await setup();
    const init = await c.taskMcp.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { threadId: 'x', taskId: 'y' }) as { result: { instructions: string } };
    expect(init.result.instructions).toContain('use start_task');
    expect(init.result.instructions).toMatch(/Never start work, threads or tasks through Switchboard's REST API/);
  });
});

describe('start_task with GPT', { timeout: 3 * SPAWN_WAIT }, () => {
  it('the card says GPT, and the new task runs on Codex in Auto', async () => {
    const { c, thread } = await setup();
    const parent = await newTask(c, thread.id, mcpLine('start_task', { machine: 'pc', project: 'other', prompt: 'hello', agent: 'codex' }));
    await waitUntil(() => pendingCard(c, parent.id) !== undefined);
    const card = pendingCard(c, parent.id);
    expect(card.input).toMatchObject({ agent: 'codex', mode: 'auto' });
    expect(card.reason).toContain('start a new GPT (Codex) task');
    await c.tasks.decide(card.id, { decision: 'allow' }, 'user');
    await waitUntil(() => childrenOf(c, thread.id, parent.id).length === 1);
    const [child] = childrenOf(c, thread.id, parent.id);
    expect(child).toMatchObject({ agent: 'codex', mode: 'auto', source: 'task' });
    await waitUntil(() => stateOf(c, child.id) === 'idle');
    expect(c.store.lastTurnResult(child.id)).toBe('echo: hello');
  });

  it('an Auto task cannot start a GPT task in Bypass: no card, nothing starts', async () => {
    const { c, thread } = await setup();
    const parent = await newTask(c, thread.id, mcpLine('start_task', { machine: 'pc', project: 'other', prompt: 'x', agent: 'codex', mode: 'bypass' }));
    await waitUntil(() => lastReply(c, parent.id).includes('cannot run in Bypass'));
    expect(c.store.listApprovals({ taskId: parent.id })).toEqual([]);
    expect(childrenOf(c, thread.id, parent.id)).toEqual([]);
  });
});
