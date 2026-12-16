import { describe, expect, it } from 'vitest';
import type { ApprovalInfo, StoredEvent, TaskEventBody, TaskInfo, ThreadEventBody } from '@switchboard/protocol';
import { exportFileName, routerMarkdown, taskMarkdown, threadMarkdown } from '../src/exportThread.ts';

const at = '2026-12-09T10:15:00.000Z';
const ev = <T>(seq: number, body: T): StoredEvent<T> => ({ seq, at, body });

const router: StoredEvent<ThreadEventBody>[] = [
  ev(1, { type: 'user_message', text: 'Check the release\nand the notes', target: null, bypass: false }),
  ev(2, { type: 'router_text', text: 'Starting **two** tasks.' }),
  ev(3, { type: 'task_created', taskId: 't1', machine: 'pc', project: 'demo', title: 'Run tests', source: 'router' }),
  ev(4, { type: 'task_state', taskId: 't1', state: 'working', detail: null }),
  ev(5, { type: 'user_message', text: 'deploy', target: 'mac', bypass: true, project: 'ios' }),
];

const taskEvents: StoredEvent<TaskEventBody>[] = [
  ev(1, { type: 'user_message', text: 'Run the tests', source: 'router' }),
  ev(2, { type: 'assistant_text', text: 'Running them now.' }),
  ev(3, { type: 'tool_use', toolUseId: 'u1', name: 'Bash', summary: 'npm test', input: {} }),
  ev(4, { type: 'approval_requested', approval: { toolName: 'Bash', summary: 'npm test' } as ApprovalInfo }),
  ev(5, { type: 'approval_decided', approvalId: 'a1', state: 'allowed', note: null }),
  ev(6, { type: 'tool_result', toolUseId: 'u1', isError: false, text: 'ok ```inner``` done' }),
  ev(7, { type: 'state', state: 'idle', detail: null }),
  ev(8, { type: 'turn_done', result: 'done', isError: false, costUsd: 0.1234, durationMs: 1000 }),
];

const task = (over: Partial<TaskInfo> = {}): TaskInfo => ({
  id: 't1', threadId: 'th', machine: 'pc', project: 'demo', title: 'Run tests', mode: 'auto', model: 'sonnet', effort: 'high',
  state: 'idle', detail: null, sessionId: null, procId: null, pausedUntil: null, lastAction: null, costUsd: 0.12, source: 'router',
  parentTaskId: null, commandsVersion: 0, createdAt: '2026-12-09T10:00:00.000Z', updatedAt: at, lastSeq: 8, ...over,
});

describe('routerMarkdown', () => {
  it("quotes the user's messages with their target, keeps the router's markdown, and lists started tasks", () => {
    const md = routerMarkdown(router);
    expect(md).toContain('**You** · 2026-12-09 10:15:00 UTC\n\n> Check the release\n> and the notes');
    expect(md).toContain('**Router**\n\nStarting **two** tasks.');
    expect(md).toContain('*Started task "Run tests" on pc · demo*');
    expect(md).toContain('**You** → @mac!/ios');
    expect(md).not.toContain('working');
  });

  it("names a script's message and a task another task or a script started", () => {
    const md = routerMarkdown([
      ev(1, { type: 'user_message', text: 'nightly', target: null, bypass: false, source: 'script' }),
      ev(2, { type: 'task_created', taskId: 't2', machine: 'pc', project: 'demo', title: 'Child', source: 'task' }),
      ev(3, { type: 'task_created', taskId: 't3', machine: 'pc', project: 'demo', title: 'Cron', source: 'script' }),
    ]);
    expect(md).toContain('**A script** · ');
    expect(md).toContain('*Another task started task "Child" on pc · demo*');
    expect(md).toContain('*A script started task "Cron" on pc · demo*');
    const task = taskMarkdown([ev(1, { type: 'user_message', text: 'go', source: 'task' }), ev(2, { type: 'user_message', text: 'go', source: 'script' })]);
    expect(task).toContain('**A task** · ');
    expect(task).toContain('**A script** · ');
  });
});

describe('taskMarkdown', () => {
  it('writes messages, tool calls in fences longer than any backticks inside, approvals and turns', () => {
    const md = taskMarkdown(taskEvents);
    expect(md).toContain('**Router** · ');
    expect(md).toContain('**Claude**\n\nRunning them now.');
    expect(md).toContain('Tool **Bash**\n\n```\nnpm test\n```');
    expect(md).toContain('Result:\n\n````\nok ```inner``` done\n````');
    expect(md).toContain('*Asked to allow Bash: npm test*');
    expect(md).toContain('*Allowed*');
    expect(md).toContain('*Turn done · $0.12*');
  });
});

describe('threadMarkdown', () => {
  it('puts the title, the Router, then each task oldest first with its facts', () => {
    const md = threadMarkdown({ title: 'Release', createdAt: '2026-12-09T09:00:00Z' }, router, [
      { task: task({ id: 't2', title: 'Later task', createdAt: '2026-12-09T11:00:00.000Z', model: null, effort: null, mode: 'bypass' }), events: [] },
      { task: task(), events: taskEvents },
    ], at);
    expect(md.startsWith('# Release\n\nSwitchboard thread, started 2026-12-09 09:00:00 UTC. Exported 2026-12-09 10:15:00 UTC.\n\n## Router\n\n')).toBe(true);
    expect(md.indexOf('## Task: Run tests')).toBeLessThan(md.indexOf('## Task: Later task'));
    expect(md).toContain('*pc · demo · model sonnet · effort high · $0.12*');
    expect(md).toContain('*pc · demo · Bypass · $0.12*\n\n*No messages.*');
    expect(md.endsWith('\n')).toBe(true);
  });

  it('says so when the router has no messages', () => {
    expect(threadMarkdown({ title: 'Empty', createdAt: at }, [], [], at)).toContain('## Router\n\n*No messages.*');
  });
});

describe('exportFileName', () => {
  it('slugs the title and adds the date', () => {
    expect(exportFileName('Release checklist: v2!', at)).toBe('release-checklist-v2-2026-12-09.md');
    expect(exportFileName('???', at)).toBe('thread-2026-12-09.md');
  });
});
