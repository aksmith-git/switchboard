import { describe, expect, it } from 'vitest';
import type { ApprovalInfo, StoredEvent, TaskEventBody, ThreadEventBody } from '@switchboard/protocol';
import { currentCall, lastQuestion, openCards, pendingApprovals, questionText, scrolledPast, taskCreatedText, taskEntries, threadEntries, threadRows } from '../src/transcript.ts';

const at = '2026-12-08T00:00:00.000Z';
const ev = <T>(bodies: T[]): StoredEvent<T>[] => bodies.map((body, i) => ({ seq: i + 1, at, body }));

const approval = (id: string, extra: Partial<ApprovalInfo> = {}): ApprovalInfo => ({
  id, taskId: 'k1', threadId: 'th1', requestId: `r-${id}`, kind: 'permission', toolName: 'Bash', input: { command: 'ls' },
  summary: 'ls', reason: null, state: 'pending', note: null, createdAt: at, decidedAt: null, ...extra,
});

describe('task transcript', () => {
  it('pairs each tool call with its result', () => {
    const entries = taskEntries(ev<TaskEventBody>([
      { type: 'user_message', text: 'list files', source: 'user' },
      { type: 'tool_use', toolUseId: 'u1', name: 'Bash', summary: 'ls', input: { command: 'ls' } },
      { type: 'tool_result', toolUseId: 'u1', isError: false, text: 'a.txt' },
      { type: 'assistant_text', text: 'One file.' },
      { type: 'turn_done', result: 'One file.', isError: false, costUsd: 0.01, durationMs: 1200 },
    ]), {});
    expect(entries.map(e => e.kind)).toEqual(['user', 'tool', 'assistant', 'turn']);
    expect(entries.filter(e => e.kind === 'user' || e.kind === 'assistant').map(e => 'at' in e && e.at)).toEqual([at, at]);
    expect(entries[1]).toMatchObject({ name: 'Bash', result: { isError: false, text: 'a.txt' } });
  });

  it('shows an approval with its live state, else the state its events record', () => {
    const events = ev<TaskEventBody>([
      { type: 'approval_requested', approval: approval('a1') },
      { type: 'approval_decided', approvalId: 'a1', state: 'denied', note: 'not now' },
      { type: 'approval_requested', approval: approval('a2') },
    ]);
    const entries = taskEntries(events, { a2: approval('a2', { state: 'allowed' }) });
    expect(entries.map(e => e.kind === 'approval' && [e.approval.id, e.approval.state, e.approval.note])).toEqual([
      ['a1', 'denied', 'not now'], ['a2', 'allowed', null],
    ]);
  });

  it('keeps open cards at the end until they are answered, then where they were asked', () => {
    // A subagent asks while the task carries on: its card must not end up buried under the task's later work.
    const events = ev<TaskEventBody>([
      { type: 'user_message', text: 'go', source: 'user' },
      { type: 'approval_requested', approval: approval('a1', { agentId: 'ag1', agentName: 'Check the locks' }) },
      { type: 'tool_use', toolUseId: 'u1', name: 'Bash', summary: 'Bash: make', input: { command: 'make' } },
      { type: 'assistant_text', text: 'Built.' },
      { type: 'turn_done', result: 'Built.', isError: false, costUsd: 0.01, durationMs: 10 },
    ]);
    expect(taskEntries(events, {}).map(e => e.seq)).toEqual([1, 3, 4, 5, 2]);
    expect(taskEntries(events, { a1: approval('a1', { state: 'allowed' }) }).map(e => e.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it('does not mark the task\'s own call as waiting for a subagent\'s approval', () => {
    const entries = taskEntries(ev<TaskEventBody>([
      { type: 'tool_use', toolUseId: 'u1', name: 'Bash', summary: 'Bash: make', input: { command: 'make' } },
      { type: 'approval_requested', approval: approval('a1', { agentId: 'ag1' }) },
    ]), {});
    expect(entries.some(e => e.kind === 'tool' && e.waiting)).toBe(false);
    expect(openCards(entries).map(a => a.id)).toEqual(['a1']);
  });

  it('marks the call an open approval asks about as waiting, and finds the current call', () => {
    const events = ev<TaskEventBody>([
      { type: 'tool_use', toolUseId: 'u1', name: 'Bash', summary: 'Bash: ls', input: { command: 'ls' } },
      { type: 'tool_result', toolUseId: 'u1', isError: false, text: 'a' },
      { type: 'tool_use', toolUseId: 'u2', name: 'Bash', summary: 'Bash: npm test', input: { command: 'npm test' } },
      { type: 'approval_requested', approval: approval('a1', { input: { command: 'npm test' } }) },
    ]);
    const entries = taskEntries(events, {});
    expect(entries.map(e => e.kind === 'tool' && e.waiting)).toEqual([false, true, false]);
    expect(currentCall(entries)).toMatchObject({ toolUseId: 'u2' });
    expect(openCards(entries).map(a => a.id)).toEqual(['a1']);
    // Decided: no longer waiting, no open card.
    const decided = taskEntries(events, { a1: approval('a1', { state: 'allowed' }) });
    expect(decided.some(e => e.kind === 'tool' && e.waiting)).toBe(false);
    expect(openCards(decided)).toEqual([]);
    // A finished turn has no current call.
    expect(currentCall(taskEntries(ev<TaskEventBody>([
      { type: 'tool_use', toolUseId: 'u1', name: 'Bash', summary: 'ls', input: {} },
      { type: 'turn_done', result: '', isError: true, costUsd: 0, durationMs: null },
    ]), {}))).toBeNull();
  });

  it('notes the states that need explaining, mode changes and notices, and skips the rest', () => {
    const entries = taskEntries(ev<TaskEventBody>([
      { type: 'state', state: 'working', detail: null },
      { type: 'state', state: 'failed', detail: 'boom' },
      { type: 'mode', mode: 'bypass', source: 'user' },
      { type: 'notice', text: 'resumed' },
      { type: 'auto_blocked', toolName: 'Bash', toolUseId: null, summary: 'rm -rf build', input: {} },
    ]), {});
    expect(entries).toEqual([
      { kind: 'status', seq: 2, text: 'Failed: boom', tone: 'danger' },
      { kind: 'status', seq: 3, text: 'Switched to Bypass by you', tone: 'danger' },
      { kind: 'status', seq: 4, text: 'resumed', tone: 'muted' },
      { kind: 'blocked', seq: 5, toolName: 'Bash', summary: 'rm -rf build' },
    ]);
  });

  it('shows a notice as plain text: Claude writes markdown in them (as recorded from a live model switch)', () => {
    const entries = taskEntries(ev<TaskEventBody>([{ type: 'notice', text: 'Set model to `sonnet (claude-sonnet-5-5)`' }]), {});
    expect(entries).toEqual([{ kind: 'status', seq: 1, text: 'Set model to sonnet (claude-sonnet-5-5)', tone: 'muted' }]);
  });
});

describe('another task and a script', () => {
  it('say who switched a mode', () => {
    const entries = taskEntries(ev<TaskEventBody>([
      { type: 'mode', mode: 'auto', source: 'task' },
      { type: 'mode', mode: 'bypass', source: 'script' },
      { type: 'mode', mode: 'auto', source: 'router' },
    ]), {});
    expect(entries.map(e => (e.kind === 'status' ? e.text : ''))).toEqual(['Switched to Auto by another task', 'Switched to Bypass by a script', 'Switched to Auto by the router']);
  });

  it('mark a script\'s message to the thread, and say who started a task', () => {
    const entries = threadEntries(ev<ThreadEventBody>([
      { type: 'user_message', text: 'from cron', target: null, bypass: false, source: 'script' },
      { type: 'user_message', text: 'mine', target: null, bypass: false },
    ]));
    expect(entries[0]).toMatchObject({ kind: 'user', source: 'script' });
    expect(entries[1]).not.toHaveProperty('source');
    const t = { title: 'Docs', machine: 'pc', project: 'demo' };
    expect(taskCreatedText({ ...t, source: 'router' })).toBe('Started task “Docs” on pc · demo');
    expect(taskCreatedText({ ...t, source: 'task' })).toBe('Another task started task “Docs” on pc · demo');
    expect(taskCreatedText({ ...t, source: 'script' }, ['"', '"'])).toBe('A script started task "Docs" on pc · demo');
  });
});

describe('thread conversation', () => {
  it('shows messages, router replies, task cards and a failed router', () => {
    const entries = threadEntries(ev<ThreadEventBody>([
      { type: 'user_message', text: '@pc! deploy', target: 'pc', bypass: true },
      { type: 'task_created', taskId: 'k1', machine: 'pc', project: 'demo', title: 'deploy', source: 'user' },
      { type: 'task_state', taskId: 'k1', state: 'working', detail: null },
      { type: 'router_text', text: 'On it.' },
      { type: 'router_state', state: 'idle', detail: null },
      { type: 'router_state', state: 'failed', detail: 'exit 1' },
    ]));
    expect(entries.map(e => e.kind)).toEqual(['user', 'task', 'router', 'status']);
    // The machine chip shows the target, so the prefix is left out of the text.
    expect(entries[0]).toMatchObject({ text: 'deploy', target: 'pc', bypass: true });
    // Messages carry when they were sent, for their time line.
    expect(entries[0]).toMatchObject({ at });
    expect(entries[2]).toMatchObject({ kind: 'router', at });
    expect(entries[3]).toMatchObject({ text: 'The router stopped working: exit 1', tone: 'danger' });
  });

  it('groups consecutive tasks into one task list', () => {
    const task = (taskId: string) => ({ type: 'task_created' as const, taskId, machine: 'pc', project: 'demo', title: taskId, source: 'router' as const });
    const rows = threadRows(threadEntries(ev<ThreadEventBody>([
      { type: 'user_message', text: 'go', target: null, bypass: false },
      task('k1'), task('k2'),
      { type: 'router_text', text: 'Started two.' },
      task('k3'),
    ])));
    expect(rows.map(r => (r.kind === 'tasks' ? r.tasks.map(t => t.taskId).join('+') : r.kind))).toEqual(['user', 'k1+k2', 'router', 'k3']);
    expect(rows[1].seq).toBe(2);
  });

  it('finds the last message to pin at the top of the router tab', () => {
    expect(lastQuestion([])).toBeNull();
    const rows = threadRows(threadEntries(ev<ThreadEventBody>([
      { type: 'user_message', text: 'first', target: null, bypass: false },
      { type: 'router_text', text: 'Done.' },
      { type: 'user_message', text: '@pc! second', target: 'pc', bypass: true },
      { type: 'router_text', text: 'On it.' },
      { type: 'task_created', taskId: 'k1', machine: 'pc', project: 'demo', title: 'x', source: 'router' },
    ])));
    expect(lastQuestion(rows)).toMatchObject({ seq: 3, text: 'second', target: 'pc', bypass: true });
    expect(lastQuestion(rows.filter(r => r.kind !== 'user'))).toBeNull();
  });

  it('finds the last message to pin in a task tab', () => {
    const entries = taskEntries(ev<TaskEventBody>([
      { type: 'user_message', text: 'first', source: 'user' },
      { type: 'assistant_text', text: 'ok' },
      { type: 'user_message', text: 'second', source: 'router' },
      { type: 'assistant_text', text: 'doing it' },
    ]), {});
    expect(lastQuestion(entries)).toMatchObject({ text: 'second', source: 'router' });
    expect(lastQuestion(entries.filter(e => e.kind !== 'user'))).toBeNull();
  });

  it('shows a pinned message with only attachments by their names', () => {
    const att = (name: string) => ({ id: 'up_aaaaaaaaaaaaaaaa', name, mime: 'image/png', size: 1, kind: 'inline' as const });
    const row = { kind: 'user' as const, seq: 1, text: '  ', target: null, bypass: false, attachments: [att('a.png')] };
    expect(questionText(row)).toBe('a.png');
    expect(questionText({ ...row, attachments: [att('a.png'), att('b.png')] })).toBe('2 attachments');
    expect(questionText({ ...row, text: 'look' })).toBe('look');
  });

  it('pins only once the message has scrolled wholly out of view above', () => {
    expect(scrolledPast(99, 100)).toBe(true);
    expect(scrolledPast(101, 100)).toBe(true); // within a pixel (fractional layout)
    expect(scrolledPast(120, 100)).toBe(false);
  });

  it('lists pending approvals oldest first, for one thread or all', () => {
    const list = {
      a: approval('a', { createdAt: '2026-12-08T00:00:02.000Z' }),
      b: approval('b', { createdAt: '2026-12-08T00:00:01.000Z', threadId: 'th2' }),
      c: approval('c', { state: 'allowed' }),
    };
    expect(pendingApprovals(list).map(a => a.id)).toEqual(['b', 'a']);
    expect(pendingApprovals(list, 'th1').map(a => a.id)).toEqual(['a']);
  });
});

describe('attachments in the transcript', () => {
  const record = { id: 'up_aaaaaaaaaaaaaaaa', name: 'a.txt', mime: 'text/plain', size: 3, kind: 'saved' as const };

  it('gives a task user row its attachments, and none when the event has no field', () => {
    const entries = taskEntries(ev<TaskEventBody>([
      { type: 'user_message', text: 'look', source: 'user', attachments: [{ ...record, path: 'uploads/a.txt', lines: 1 }] },
      { type: 'user_message', text: 'plain', source: 'user' },
    ]), {});
    expect(entries).toMatchObject([
      { kind: 'user', text: 'look', attachments: [{ ...record, path: 'uploads/a.txt', lines: 1 }] },
      { kind: 'user', text: 'plain', attachments: [] },
    ]);
  });

  it('gives a thread user row its attachments, also with only the @machine prefix for text', () => {
    const entries = threadEntries(ev<ThreadEventBody>([
      { type: 'user_message', text: '', target: null, bypass: false, attachments: [record] },
      { type: 'user_message', text: '@pc', target: 'pc', bypass: false, attachments: [record] },
      { type: 'user_message', text: 'hi', target: null, bypass: false },
    ]));
    expect(entries).toMatchObject([
      { kind: 'user', text: '', attachments: [record] },
      { kind: 'user', text: '', target: 'pc', attachments: [record] },
      { kind: 'user', text: 'hi', attachments: [] },
    ]);
  });
});
