import { describe, expect, it } from 'vitest';
import type { LiveMessage, TaskEventBody } from '@switchboard/protocol';
import { ApprovalService, responseLine } from '../src/approvals.ts';
import { Bus } from '../src/bus.ts';
import type { CanUseTool } from '../src/claude/lines.ts';
import { makeOwner } from '../src/owner.ts';
import type { ApprovalRow } from '../src/store/store.ts';
import { Notifier } from '../src/push.ts';
import { openDb } from '../src/store/db.ts';
import { Store, taskStream } from '../src/store/store.ts';

const bash: CanUseTool = { subtype: 'can_use_tool', toolName: 'Bash', input: { command: 'git push' }, toolUseId: 't1', decisionReason: null, description: null, suggestions: null, agentId: null };
// As real Claude Code 2.1.337 asked for `npm --version` (the plan 6 probe).
const NPM_SUGGESTIONS = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm --version' }], behavior: 'allow', destination: 'localSettings' }];
const npm: CanUseTool = { ...bash, input: { command: 'npm --version' }, suggestions: NPM_SUGGESTIONS };
const question: CanUseTool = {
  subtype: 'can_use_tool', toolName: 'AskUserQuestion', toolUseId: 't2', decisionReason: null, description: null, suggestions: null, agentId: null,
  input: { questions: [{ question: 'Tea or coffee?', header: 'Drink', options: [{ label: 'Tea' }, { label: 'Coffee' }], multiSelect: false }] },
};

function setup() {
  const store = new Store(openDb(':memory:'));
  store.savePushSubscription('https://push.example/a', { p256dh: 'p', auth: 'a' });
  const pushes: Array<{ kind: string; title: string; body: string }> = [];
  const notifier = new Notifier({ store, sender: { send: async (_t, p) => { pushes.push(JSON.parse(p) as { kind: string; title: string; body: string }); return 'ok'; } } });
  const bus = new Bus();
  const live: LiveMessage[] = [];
  bus.on('live', m => live.push(m));
  const sent: string[] = [];
  let failing = false;
  const approvals = new ApprovalService({
    store, bus, notifier, reminderMs: 100,
    send: async (_taskId, line) => { if (failing) throw new Error('offline'); sent.push(line); },
  });
  const thread = store.createThread('A');
  const task = store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 'Fix it', mode: 'auto', model: null, state: 'working', source: 'user' });
  return { store, approvals, pushes, live, sent, task, setFailing: (v: boolean) => { failing = v; } };
}

const response = (line: string) => (JSON.parse(line) as { response: { response: unknown } }).response.response;

describe('ApprovalService', () => {
  it('opens one approval per request and announces it', () => {
    const { approvals, store, task, pushes, live } = setup();
    const row = approvals.open(task, 'r1', bash)!;
    expect(row).toMatchObject({ kind: 'permission', summary: 'Bash: git push', state: 'pending', threadId: task.threadId });
    expect(approvals.open(task, 'r1', bash)).toBeNull();
    expect(store.readEvents<TaskEventBody>(taskStream(task.id)).map(e => e.body.type)).toEqual(['approval_requested']);
    approvals.announce(row, task);
    expect(pushes).toEqual([expect.objectContaining({ kind: 'approval', title: 'PC · Fix it', body: 'Claude wants to run Bash: git push' })]);
    expect(live).toEqual([{ kind: 'approval', approval: expect.objectContaining({ id: row.id, state: 'pending' }) }]);
    expect(approvals.pendingCount(task.id)).toBe(1);
    approvals.stop();
  });

  it('keeps Claude\'s permission suggestions on the approval, its event and its live message', () => {
    const { approvals, store, task, live } = setup();
    const row = approvals.open(task, 'r1', { ...npm, suggestions: NPM_SUGGESTIONS })!;
    expect(approvals.info(row).suggestions).toEqual(NPM_SUGGESTIONS);
    const [event] = store.readEvents<TaskEventBody>(taskStream(task.id));
    expect(event.body).toMatchObject({ type: 'approval_requested', approval: { id: row.id, suggestions: NPM_SUGGESTIONS } });
    approvals.announce(row, task);
    expect(live[0]).toMatchObject({ kind: 'approval', approval: { suggestions: NPM_SUGGESTIONS } });
    expect(approvals.info(approvals.open(task, 'r2', bash)!).suggestions).toBeNull();
    approvals.stop();
  });

  it('says which subagent asked, on the approval, its event, its live message and the push', () => {
    const { approvals, store, task, live, pushes } = setup();
    const row = approvals.open(task, 'r1', { ...bash, agentId: 'a0000000000000007' }, 'Resume the docs fix')!;
    expect(approvals.info(row)).toMatchObject({ agentId: 'a0000000000000007', agentName: 'Resume the docs fix' });
    const [event] = store.readEvents<TaskEventBody>(taskStream(task.id));
    expect(event.body).toMatchObject({ type: 'approval_requested', approval: { agentId: 'a0000000000000007', agentName: 'Resume the docs fix' } });
    approvals.announce(row, task);
    expect(live[0]).toMatchObject({ kind: 'approval', approval: { agentId: 'a0000000000000007' } });
    expect(pushes[0]).toMatchObject({ body: 'Subagent “Resume the docs fix” wants to run Bash: git push' });
    expect(store.getApproval(row.id)).toMatchObject({ agentId: 'a0000000000000007', agentName: 'Resume the docs fix' });
    // The task's own requests have neither (and a name without an agent is not kept).
    const own = approvals.info(approvals.open(task, 'r2', bash, 'ignored')!);
    expect(own).not.toHaveProperty('agentId');
    expect(own).not.toHaveProperty('agentName');
    approvals.stop();
  });

  it('allows with the original input, and the first decision stands', async () => {
    const { approvals, task, sent, store } = setup();
    const row = approvals.open(task, 'r1', bash)!;
    const decided = await approvals.decide(row.id, { decision: 'allow' }, 'user');
    expect(decided).toMatchObject({ state: 'allowed', sent: true });
    expect(JSON.parse(sent[0])).toEqual({
      type: 'control_response', response: { subtype: 'success', request_id: 'r1', response: { behavior: 'allow', updatedInput: { command: 'git push' } } },
    });
    expect((await approvals.decide(row.id, { decision: 'deny' }, 'user')).state).toBe('allowed');
    expect(sent).toHaveLength(1);
    expect(store.listAudit()[0]).toMatchObject({ action: 'approval_allow', source: 'user', taskId: task.id });
    expect(store.readEvents<TaskEventBody>(taskStream(task.id)).at(-1)!.body).toEqual({ type: 'approval_decided', approvalId: row.id, state: 'allowed', note: null });
  });

  it('always: allows and gives Claude its suggestions back as updatedPermissions', async () => {
    const { approvals, task, sent, store, live } = setup();
    const row = approvals.open(task, 'r1', npm)!;
    const decided = await approvals.decide(row.id, { decision: 'always' }, 'user');
    expect(decided).toMatchObject({ state: 'allowed', sent: true, suggestions: NPM_SUGGESTIONS });
    expect(JSON.parse(sent[0])).toEqual({
      type: 'control_response',
      response: { subtype: 'success', request_id: 'r1', response: { behavior: 'allow', updatedInput: { command: 'npm --version' }, updatedPermissions: NPM_SUGGESTIONS } },
    });
    expect(store.listAudit()[0]).toMatchObject({ action: 'approval_always', taskId: task.id, detail: 'Bash: npm --version' });
    expect(store.readEvents<TaskEventBody>(taskStream(task.id)).at(-1)!.body).toEqual({ type: 'approval_decided', approvalId: row.id, state: 'allowed', note: null });
    expect(live.at(-1)).toMatchObject({ kind: 'approval', approval: { id: row.id, state: 'allowed' } });
  });

  it('always: sends only the allow rules and directories, never a mode change or deny rules', async () => {
    const { approvals, task, sent } = setup();
    const setMode = { type: 'setMode', mode: 'bypassPermissions', destination: 'session' };
    const deny = { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'git push' }], behavior: 'deny', destination: 'localSettings' };
    const replace = { type: 'replaceRules', rules: [{ toolName: 'Bash', ruleContent: '*' }], behavior: 'allow', destination: 'userSettings' };
    const row = approvals.open(task, 'r1', { ...npm, suggestions: [setMode, ...NPM_SUGGESTIONS, deny, replace] })!;
    await approvals.decide(row.id, { decision: 'always' }, 'user');
    expect(response(sent[0])).toEqual({ behavior: 'allow', updatedInput: { command: 'npm --version' }, updatedPermissions: NPM_SUGGESTIONS });
  });

  it('always: refused when the only suggestion is a mode change', async () => {
    const { approvals, task, sent, store } = setup();
    const row = approvals.open(task, 'r1', { ...npm, suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }] })!;
    await expect(approvals.decide(row.id, { decision: 'always' }, 'user')).rejects.toMatchObject({ status: 400, code: 'bad_request' });
    expect(store.getApproval(row.id)).toMatchObject({ state: 'pending', response: null });
    expect(sent).toEqual([]);
  });

  it('always: refused without suggestions, and the approval stays open', async () => {
    const { approvals, task, sent, store } = setup();
    const row = approvals.open(task, 'r1', bash)!;
    await expect(approvals.decide(row.id, { decision: 'always' }, 'user')).rejects.toMatchObject({ status: 400, code: 'bad_request' });
    expect(store.getApproval(row.id)).toMatchObject({ state: 'pending', response: null });
    expect(sent).toEqual([]);
    expect(approvals.pendingCount(task.id)).toBe(1);
    const q = approvals.open(task, 'q1', question)!;
    await expect(approvals.decide(q.id, { decision: 'always', answers: { 'Tea or coffee?': 'Tea' } }, 'user')).rejects.toMatchObject({ code: 'bad_request' });
    approvals.stop();
  });

  it('allow and deny with suggestions leave the rules alone', async () => {
    const { approvals, task, sent } = setup();
    await approvals.decide(approvals.open(task, 'r1', npm)!.id, { decision: 'allow' }, 'user');
    await approvals.decide(approvals.open(task, 'r2', npm)!.id, { decision: 'deny', note: 'no' }, 'user');
    expect(response(sent[0])).toEqual({ behavior: 'allow', updatedInput: { command: 'npm --version' } });
    expect(response(sent[1])).toEqual({ behavior: 'deny', message: 'no', interrupt: false });
  });

  it('denies with the user\'s note', async () => {
    const { approvals, task, sent } = setup();
    const row = approvals.open(task, 'r1', bash)!;
    await approvals.decide(row.id, { decision: 'deny', note: 'not on main' }, 'user');
    expect(response(sent[0])).toEqual({ behavior: 'deny', message: 'not on main', interrupt: false });
  });

  it('denies without a note in the owner\'s name', () => {
    const row = { requestId: 'r1', kind: 'permission', input: {}, suggestions: null } as unknown as ApprovalRow;
    expect(response(responseLine(row, { decision: 'deny' }))).toMatchObject({ message: 'The user denied this from Switchboard.' });
    expect(response(responseLine(row, { decision: 'deny' }, makeOwner('Sam')))).toMatchObject({ message: 'Sam denied this from Switchboard.' });
  });

  it('answers a question with the chosen option, and needs an answer to allow', async () => {
    const { approvals, task, sent } = setup();
    const row = approvals.open(task, 'q1', question)!;
    expect(row.kind).toBe('question');
    await expect(approvals.decide(row.id, { decision: 'allow' }, 'user')).rejects.toMatchObject({ code: 'bad_request' });
    await approvals.decide(row.id, { decision: 'allow', answers: { 'Tea or coffee?': 'Tea' } }, 'user');
    expect(response(sent[0])).toEqual({ behavior: 'allow', updatedInput: { ...question.input, answers: { 'Tea or coffee?': 'Tea' } } });
  });

  it('keeps a decision made while the machine is unreachable and sends it later', async () => {
    const { approvals, task, sent, store, setFailing } = setup();
    const row = approvals.open(task, 'r1', bash)!;
    setFailing(true);
    expect(await approvals.decide(row.id, { decision: 'allow' }, 'user')).toMatchObject({ state: 'allowed', sent: false });
    expect(store.listApprovals({ unsent: true })).toHaveLength(1);
    setFailing(false);
    await approvals.resendUnsent(task.id);
    expect(sent).toHaveLength(1);
    expect(store.getApproval(row.id)!.sent).toBe(true);
  });

  it('reminds once after the reminder time, and not after a decision', async () => {
    const { approvals, task, pushes } = setup();
    const a = approvals.open(task, 'r1', bash)!;
    approvals.announce(a, task);
    await new Promise(r => setTimeout(r, 300));
    expect(pushes.map(p => p.kind)).toEqual(['approval', 'reminder']);
    expect(pushes[1].body).toBe('Still waiting: Claude wants to run Bash: git push');
    const b = approvals.open(task, 'r2', bash)!;
    approvals.announce(b, task);
    await approvals.decide(b.id, { decision: 'deny' }, 'user');
    await new Promise(r => setTimeout(r, 300));
    expect(pushes.map(p => p.kind)).toEqual(['approval', 'reminder', 'approval']);
  });

  it('cancels one request or every open one', () => {
    const { approvals, task, store } = setup();
    approvals.open(task, 'r1', bash);
    approvals.open(task, 'r2', bash);
    expect(approvals.cancel(task.id, 'r1')).toMatchObject({ state: 'cancelled' });
    expect(approvals.cancel(task.id, 'r1')).toBeNull();
    expect(approvals.pendingCount(task.id)).toBe(1);
    expect(approvals.cancelAll(task.id).map(r => r.requestId)).toEqual(['r2']);
    expect(store.readEvents<TaskEventBody>(taskStream(task.id)).filter(e => e.body.type === 'approval_decided')).toHaveLength(2);
  });

  it('refuses an unknown approval', async () => {
    const { approvals } = setup();
    await expect(approvals.decide('00000000-0000-4000-8000-000000000000', { decision: 'allow' }, 'user')).rejects.toMatchObject({ code: 'not_found' });
  });
});
