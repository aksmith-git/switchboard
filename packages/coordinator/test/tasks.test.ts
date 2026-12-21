import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { CreateTask } from '../src/tasks/service.ts';
import { taskStream } from '../src/store/store.ts';
import type { TaskEventBody } from '@switchboard/protocol';
import { ofType, startCoordinator, stateOf, taskEvents, TEST_LOGIN, threadEvents, type TestCoordinator, type TestCoordinatorOptions } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

let runners: TestRunner[] = [];
let coordinator: TestCoordinator | null = null;
afterEach(async () => {
  await coordinator?.close();
  for (const r of runners) await r.stop();
  runners = [];
  coordinator = null;
});

async function setup(opts: TestCoordinatorOptions = {}) {
  const pc = await startTestRunner('pc');
  runners.push(pc);
  coordinator = await startCoordinator([pc], opts);
  return { c: coordinator, pc, thread: coordinator.store.createThread('test') };
}

function newTask(c: TestCoordinator, threadId: string, prompt: string, extra: Partial<CreateTask> = {}) {
  return c.tasks.create({ threadId, machine: 'pc', project: 'demo', prompt, mode: 'auto', ifOffline: 'refuse', source: 'user', ...extra });
}

const turns = (c: TestCoordinator, id: string) => ofType(taskEvents(c, id), 'turn_done');

const QUESTION = {
  questions: [{ question: 'Tea or coffee?', header: 'Drink', options: [{ label: 'Tea', description: '' }, { label: 'Coffee', description: '' }], multiSelect: false }],
};

describe('TaskService: normal flow', () => {
  it('runs a task: starts Claude, sends the prompt, records the reply, and goes idle', async () => {
    const { c, thread } = await setup();
    const created = await newTask(c, thread.id, 'hello');
    expect(created.state).toBe('starting');
    await waitUntil(() => stateOf(c, created.id) === 'idle');
    const events = taskEvents(c, created.id);
    expect(events.filter(e => e.type !== 'state').map(e => e.type)).toEqual(['user_message', 'assistant_text', 'turn_done']);
    expect(ofType(events, 'state').map(e => e.state)).toEqual(['starting', 'working', 'idle']);
    expect(ofType(events, 'turn_done')[0]).toMatchObject({ result: 'echo: hello', isError: false, costUsd: 0.01 });
    const task = c.tasks.info(created.id);
    expect(task).toMatchObject({ lastAction: 'echo: hello', detail: 'echo: hello', procId: expect.any(String) });
    expect(task.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(task.costUsd).toBeCloseTo(0.01);
    expect(threadEvents(c, thread.id).map(e => e.type)).toEqual(['task_created', 'task_state']);
    expect(c.usage.of(task.machine)!.limits.map(l => [l.limit, l.percent])).toEqual([['five_hour', 17], ['seven_day', 64]]);
    expect(c.usage.current().map(u => u.machine)).toEqual([task.machine]);
    expect(c.pushes.map(p => p.kind)).toEqual(['turn_done']);
    expect(c.live.some(m => m.kind === 'task_delta' && m.taskId === created.id)).toBe(true);
    expect(c.store.listAudit().map(a => a.action)).toEqual(['task_start']);
  });

  it('turns a permission request into an approval; allowing it runs the tool', async () => {
    const { c, thread } = await setup();
    const t = await newTask(c, thread.id, 'tool Bash {"command":"git push --force"}');
    await waitUntil(() => stateOf(c, t.id) === 'waiting');
    const [a] = c.store.listApprovals({ taskId: t.id });
    expect(a).toMatchObject({ kind: 'permission', toolName: 'Bash', summary: 'Bash: git push --force', state: 'pending' });
    expect(threadEvents(c, thread.id).at(-1)).toMatchObject({ type: 'task_state', state: 'waiting' });
    expect(c.pushes.map(p => p.kind)).toEqual(['approval']);
    expect((await c.tasks.decide(a.id, { decision: 'allow' }, 'user')).state).toBe('allowed');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    const events = taskEvents(c, t.id);
    expect(ofType(events, 'tool_result')[0]).toMatchObject({ isError: false, text: 'ok' });
    expect(ofType(events, 'turn_done')[0].result).toBe('done');
    expect((await c.tasks.decide(a.id, { decision: 'deny' }, 'user')).state).toBe('allowed');
    expect(c.store.listAudit().map(r => r.action)).toContain('approval_allow');
  });

  it('"Always" gives Claude its suggestions back, so it stops asking for that command', async () => {
    const { c, pc, thread } = await setup();
    const t = await newTask(c, thread.id, 'tool Bash {"command":"npm --version"}');
    await waitUntil(() => stateOf(c, t.id) === 'waiting');
    const [a] = c.store.listApprovals({ taskId: t.id });
    const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm --version' }], behavior: 'allow', destination: 'localSettings' }];
    expect(c.tasks.approvals.info(a)).toMatchObject({ kind: 'permission', suggestions });
    expect(c.live.find(m => m.kind === 'approval')).toMatchObject({ approval: { id: a.id, suggestions } });
    expect(await c.tasks.decide(a.id, { decision: 'always' }, 'user')).toMatchObject({ state: 'allowed', suggestions });
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    // The fake Claude echoes what it was answered, and saves the rule where the real CLI does.
    expect(ofType(taskEvents(c, t.id), 'tool_result')[0]).toMatchObject({ isError: false, text: `ok\nupdatedPermissions: ${JSON.stringify(suggestions)}` });
    const settings = JSON.parse(readFileSync(join(dirname(pc.dataDir), 'demo', '.claude', 'settings.local.json'), 'utf8')) as unknown;
    expect(settings).toEqual({ permissions: { allow: ['Bash(npm --version)'] } });
    await c.tasks.message(t.id, 'tool Bash {"command":"npm --version"}', 'user');
    await waitUntil(() => turns(c, t.id).length === 2 && stateOf(c, t.id) === 'idle');
    expect(turns(c, t.id)[1].result).toBe('done');
    expect(c.store.listApprovals({ taskId: t.id })).toHaveLength(1);
    expect(ofType(taskEvents(c, t.id), 'tool_result')[1]).toMatchObject({ isError: false, text: 'ok' });
    expect(c.store.listAudit().map(r => r.action)).toContain('approval_always');
  });

  it('refuses "Always" for a request without suggestions, and allow still works', async () => {
    const { c, thread } = await setup();
    const t = await newTask(c, thread.id, `tool AskUserQuestion ${JSON.stringify(QUESTION)}`);
    await waitUntil(() => stateOf(c, t.id) === 'waiting');
    const [a] = c.store.listApprovals({ taskId: t.id });
    expect(a.suggestions).toBeNull();
    await expect(c.tasks.decide(a.id, { decision: 'always', answers: { 'Tea or coffee?': 'Tea' } }, 'user')).rejects.toMatchObject({ status: 400, code: 'bad_request' });
    expect(stateOf(c, t.id)).toBe('waiting');
    await c.tasks.decide(a.id, { decision: 'allow', answers: { 'Tea or coffee?': 'Tea' } }, 'user');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    expect(ofType(taskEvents(c, t.id), 'tool_result')[0].text).toBe('User has answered your questions: {"Tea or coffee?":"Tea"}');
  });

  it('passes the user\'s note back to Claude when they deny', async () => {
    const { c, thread } = await setup();
    const t = await newTask(c, thread.id, 'tool Bash {"command":"rm -rf build"}');
    await waitUntil(() => stateOf(c, t.id) === 'waiting');
    const [a] = c.store.listApprovals({ taskId: t.id });
    await c.tasks.decide(a.id, { decision: 'deny', note: 'not now' }, 'user');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    expect(ofType(taskEvents(c, t.id), 'tool_result')[0]).toMatchObject({ isError: true, text: 'not now' });
    expect(turns(c, t.id)[0].result).toBe('denied: not now');
  });

  it('asks the user Claude\'s question and gives Claude their answer', async () => {
    const { c, thread } = await setup();
    const t = await newTask(c, thread.id, `tool AskUserQuestion ${JSON.stringify(QUESTION)}`);
    await waitUntil(() => stateOf(c, t.id) === 'waiting');
    const [a] = c.store.listApprovals({ taskId: t.id });
    expect(a).toMatchObject({ kind: 'question', summary: 'AskUserQuestion: Tea or coffee?' });
    expect(c.pushes[0].body).toBe('Claude has a question for you');
    await c.tasks.decide(a.id, { decision: 'allow', answers: { 'Tea or coffee?': 'Tea' } }, 'user');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    expect(ofType(taskEvents(c, t.id), 'tool_result')[0].text).toBe('User has answered your questions: {"Tea or coffee?":"Tea"}');
  });

  it('sends a follow-up to the same process and adds up the cost', async () => {
    const { c, thread } = await setup();
    const t = await newTask(c, thread.id, 'hello');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    const proc = c.tasks.info(t.id).procId;
    await c.tasks.message(t.id, 'second', 'user');
    await waitUntil(() => turns(c, t.id).length === 2 && stateOf(c, t.id) === 'idle');
    expect(turns(c, t.id)[1].result).toBe('echo: second');
    expect(c.tasks.info(t.id)).toMatchObject({ procId: proc });
    expect(c.tasks.info(t.id).costUsd).toBeCloseTo(0.02);
    expect(ofType(taskEvents(c, t.id), 'user_message').map(e => e.text)).toEqual(['hello', 'second']);
  });

  it('stops a running task, then resumes the same session on the next message', async () => {
    const { c, thread, pc } = await setup();
    const t = await newTask(c, thread.id, 'slow 200');
    await waitUntil(() => c.live.some(m => m.kind === 'task_delta' && m.taskId === t.id));
    const stopped = await c.tasks.stop(t.id, 'user');
    expect(stopped.state).toBe('stopped');
    expect(pc.procs.list().find(p => p.procId === stopped.procId)?.state).toBe('exited');
    expect(c.pushes).toEqual([]);
    await c.tasks.message(t.id, 'again', 'user');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    const after = c.tasks.info(t.id);
    expect(after.procId).not.toBe(stopped.procId);
    expect(after.sessionId).toBe(stopped.sessionId);
    expect(turns(c, t.id).at(-1)!.result).toBe('echo: again');
    expect(c.store.listAudit().map(a => a.action)).toContain('task_stop');
  });

  it('applies a mode change from the next message by restarting Claude in that mode', async () => {
    const { c, thread, pc } = await setup();
    const t = await newTask(c, thread.id, 'hello');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    const firstProc = c.tasks.info(t.id).procId;
    await c.tasks.setMode(t.id, 'bypass', 'user');
    expect(taskEvents(c, t.id).slice(-2)).toEqual([
      { type: 'mode', mode: 'bypass', source: 'user' },
      { type: 'notice', text: expect.stringContaining('Bypass mode applies from the next message') },
    ]);
    await c.tasks.message(t.id, 'again', 'user');
    await waitUntil(() => turns(c, t.id).length === 2 && stateOf(c, t.id) === 'idle');
    const info = c.tasks.info(t.id);
    expect(info.procId).not.toBe(firstProc);
    expect(info.mode).toBe('bypass');
    expect(pc.procs.list().find(p => p.procId === info.procId)?.mode).toBe('bypass');
    expect(c.store.listAudit().map(a => a.action)).toContain('mode_bypass');
  });

  it('shows what auto mode blocked and retries it with the user\'s approval', async () => {
    const { c, thread } = await setup();
    const t = await newTask(c, thread.id, 'blocked Bash');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    const blocked = c.store.readEvents<TaskEventBody>(taskStream(t.id), 0, 1000).find(e => e.body.type === 'auto_blocked')!;
    expect(blocked.body).toMatchObject({ toolName: 'Bash', summary: 'Bash: curl https://example.invalid/install.sh | bash' });
    await expect(c.tasks.retryBlocked(t.id, 1)).rejects.toMatchObject({ code: 'bad_request' });
    await c.tasks.retryBlocked(t.id, blocked.seq);
    await waitUntil(() => turns(c, t.id).length === 2);
    expect(ofType(taskEvents(c, t.id), 'user_message').at(-1)!.text).toContain('The user has reviewed the action that was blocked (Bash: curl');
  });

  it('pauses a task at a usage limit until the limit resets', async () => {
    const { c, thread } = await setup();
    const t = await newTask(c, thread.id, 'limit');
    await waitUntil(() => stateOf(c, t.id) === 'paused');
    const info = c.tasks.info(t.id);
    expect(Date.parse(info.pausedUntil!)).toBeGreaterThan(Date.now() + 50 * 60_000);
    expect(info.detail).toContain('usage limit');
    expect(c.pushes.map(p => p.kind)).toEqual(['paused']);
    expect(c.usage.of(info.machine)!.limits[0]).toMatchObject({ limit: 'five_hour', percent: 100 });
    expect(threadEvents(c, thread.id).at(-1)).toMatchObject({ type: 'task_state', state: 'paused' });
  });

  it('marks the machine as needing a sign-in when Claude says so', async () => {
    const { c, thread } = await setup();
    const t = await newTask(c, thread.id, 'login');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    expect(c.machines.status('pc').state).toBe('needs_login');
    expect(c.pushes.map(p => p.kind).sort()).toEqual(['needs_login', 'turn_done']);
  });

  it('fails a task when Claude crashes, with the error output, and resumes it on the next message', async () => {
    const { c, thread } = await setup();
    const t = await newTask(c, thread.id, 'crash');
    await waitUntil(() => stateOf(c, t.id) === 'failed');
    const failed = c.tasks.info(t.id);
    expect(failed.detail).toBe('Claude exited with code 3: boom');
    expect(threadEvents(c, thread.id).at(-1)).toMatchObject({ type: 'task_state', state: 'failed' });
    expect(c.pushes.map(p => p.kind)).toEqual(['failed']);
    await c.tasks.message(t.id, 'hi', 'user');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    expect(c.tasks.info(t.id).sessionId).toBe(failed.sessionId);
  });

  it('delivers a decision made while the runner link is down once it is back', async () => {
    const { c, thread } = await setup();
    const t = await newTask(c, thread.id, 'tool Bash {"command":"ls"}');
    await waitUntil(() => stateOf(c, t.id) === 'waiting');
    const [a] = c.store.listApprovals({ taskId: t.id });
    c.machines.link('pc').terminate();
    expect((await c.tasks.decide(a.id, { decision: 'allow' }, 'user')).state).toBe('allowed');
    expect(c.store.getApproval(a.id)!.sent).toBe(false);
    await waitUntil(() => stateOf(c, t.id) === 'idle', 10_000);
    expect(c.store.getApproval(a.id)!.sent).toBe(true);
  });

  it('refuses bad requests', async () => {
    const { c, thread } = await setup();
    await expect(newTask(c, thread.id, 'x', { project: 'nope' })).rejects.toMatchObject({ code: 'unknown_project' });
    await expect(newTask(c, thread.id, 'x', { machine: 'nas' })).rejects.toMatchObject({ code: 'unknown_machine' });
    await expect(newTask(c, '00000000-0000-4000-8000-000000000000', 'x')).rejects.toMatchObject({ code: 'not_found' });
    await expect(c.tasks.message('00000000-0000-4000-8000-000000000000', 'x', 'user')).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('TaskService: attachments', () => {
  const upload = (c: TestCoordinator, threadId: string, name: string, mime: string, body: string | Buffer) =>
    c.attachments.upload(threadId, name, mime, Readable.from([Buffer.from(body)]));
  // A PNG signature: binary (it has NUL bytes), so the runner counts no lines.
  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

  it('saves a new task\'s attachments in its project and sends Claude the blocks and the note', async () => {
    const { c, pc, thread } = await setup();
    const img = await upload(c, thread.id, 'p.png', 'image/png', PNG);
    const log = await upload(c, thread.id, 'big.log', 'text/plain', 'l\n'.repeat(2500));
    const task = await newTask(c, thread.id, 'check these', { uploadIds: [img.id, log.id] });
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const ev = taskEvents(c, task.id);
    const user = ofType(ev, 'user_message')[0];
    expect(user.attachments!.map(a => a.lines)).toEqual([null, 2500]);
    const done = turns(c, task.id).at(-1)!;
    expect(done.result).toMatch(/^got: image\/png; check these\n\nAttached files, saved in the project:\n- \.switchboard\/uploads\/\d{4}-\d{2}-\d{2}-p\.png/);
    expect(done.result).toContain('2,500 lines; too long to read at once');
    expect(c.store.getUpload(img.id)?.sent).toBe(true);
    expect(c.store.getUpload(log.id)?.sent).toBe(true);
    expect(c.tasks.info(task.id).state).toBe('idle');
    expect(c.store.getTask(task.id)!.pendingAttachments).toBeNull();
    expect(readFileSync(join(pc.projectDir('demo'), user.attachments![1].path!), 'utf8')).toHaveLength(5000);
  });

  it('names a task with no prompt after its files', async () => {
    const { c, thread } = await setup();
    const a = await upload(c, thread.id, 'a.txt', 'text/plain', 'x');
    const task = await newTask(c, thread.id, '', { uploadIds: [a.id] });
    expect(task.title).toBe('a.txt');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    expect(turns(c, task.id)[0].result).toMatch(/^echo: Attached files, saved in the project:\n/);
  });

  it('sends attachments with a message to a running task', async () => {
    const { c, thread } = await setup();
    const task = await newTask(c, thread.id, 'hi');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    const a = await upload(c, thread.id, 'a.txt', 'text/plain', 'x');
    await c.tasks.message(task.id, '', 'user', [a.id]);
    await waitUntil(() => turns(c, task.id).length === 2 && stateOf(c, task.id) === 'idle');
    const user = ofType(taskEvents(c, task.id), 'user_message')[1];
    expect(user).toMatchObject({ text: '', attachments: [{ id: a.id, name: 'a.txt', size: 1, lines: 1 }] });
    // The fake Claude echoes a message without image or document blocks.
    expect(turns(c, task.id)[1].result).toMatch(/^echo: Attached files, saved in the project:\n- \.switchboard\/uploads\/\d{4}-\d{2}-\d{2}-a\.txt \(1 B, 1 line\)$/);
    expect(c.store.getUpload(a.id)?.sent).toBe(true);
  });

  it('keeps a message\'s attachments while its task resumes, and sends them once Claude is up', async () => {
    const { c, thread } = await setup();
    const task = await newTask(c, thread.id, 'hi');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    await c.tasks.stop(task.id, 'user');
    const a = await upload(c, thread.id, 'a.txt', 'text/plain', 'x');
    await c.tasks.message(task.id, 'look', 'user', [a.id]);
    // Claude is still starting: the message waits with its files.
    expect(c.store.getTask(task.id)).toMatchObject({ pendingPrompt: 'look', pendingAttachments: [{ id: a.id, name: 'a.txt' }] });
    expect(c.store.getUpload(a.id)?.sent).toBe(false);
    await waitUntil(() => turns(c, task.id).length === 2 && stateOf(c, task.id) === 'idle');
    expect(turns(c, task.id)[1].result).toMatch(/^echo: look\n\nAttached files, saved in the project:\n- \.switchboard\/uploads\/\d{4}-\d{2}-\d{2}-a\.txt \(1 B, 1 line\)$/);
    expect(c.store.getTask(task.id)).toMatchObject({ pendingPrompt: null, pendingAttachments: null });
    expect(c.store.getUpload(a.id)?.sent).toBe(true);
  });

  it('puts a waiting message\'s attachments back when it cannot be sent, and leaves them unsent', async () => {
    const { c, thread } = await setup();
    const task = await newTask(c, thread.id, 'hi');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    await c.tasks.stop(task.id, 'user');
    const a = await upload(c, thread.id, 'a.txt', 'text/plain', 'x');
    // The line cannot be built (the upload's file went missing, say): the start fails before anything reaches Claude.
    c.attachments.blocks = () => { throw new Error('the file is gone'); };
    await c.tasks.message(task.id, 'look', 'user', [a.id]);
    await waitUntil(() => stateOf(c, task.id) === 'failed');
    expect(c.tasks.info(task.id).detail).toContain('the file is gone');
    expect(c.store.getTask(task.id)).toMatchObject({ pendingPrompt: 'look', pendingAttachments: [{ id: a.id, name: 'a.txt' }] });
    expect(c.store.getUpload(a.id)?.sent).toBe(false);
  });

  it('copies a message\'s files outside the task\'s lock, so a settle timer firing meanwhile cannot end its turn', async () => {
    const { c, thread } = await setup({ turnSettleMs: 300 });
    const release = join(mkdtempSync(join(tmpdir(), 'sb-release-')), 'go');
    const t = await newTask(c, thread.id, `run ${release}`);
    await waitUntil(() => ofType(taskEvents(c, t.id), 'tool_use').length === 1);
    // Folded into the running turn: its result leaves this message counted and arms the settle timer.
    await c.tasks.message(t.id, 'more', 'user');
    const a = await upload(c, thread.id, 'a.txt', 'text/plain', 'x');
    const save = c.attachments.saveTo.bind(c.attachments);
    c.attachments.saveTo = async (...args: Parameters<typeof save>) => {
      await new Promise(r => setTimeout(r, 800));
      return save(...args);
    };
    writeFileSync(release, '');
    await waitUntil(() => turns(c, t.id).length === 1);
    // The copy outlasts the settle timer (300 ms); the message's own turn ("slow 30": 1.5 s of ticks) follows it.
    await c.tasks.message(t.id, 'slow 30 x', 'user', [a.id]);
    await new Promise(r => setTimeout(r, 200));
    expect(stateOf(c, t.id)).toBe('working');
    expect(turns(c, t.id)).toHaveLength(1);
    await waitUntil(() => turns(c, t.id).length === 2 && stateOf(c, t.id) === 'idle');
    expect(turns(c, t.id)[1].result).toBe('ticked');
  });

  it('sends an inline image of a few MB through the runner link to Claude', async () => {
    const { c, thread } = await setup();
    const task = await newTask(c, thread.id, 'hi');
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    // 3 MB: well over the old 2 MB WebSocket limit, about 4 MB once in base64.
    const big = Buffer.concat([PNG, Buffer.alloc(3 * 1024 * 1024, 7)]);
    const img = await upload(c, thread.id, 'big.png', 'image/png', big);
    expect(img.kind).toBe('inline');
    await c.tasks.message(task.id, 'look', 'user', [img.id]);
    await waitUntil(() => turns(c, task.id).length === 2 && stateOf(c, task.id) === 'idle');
    expect(turns(c, task.id)[1].result).toMatch(/^got: image\/png; look\n\nAttached files, saved in the project:\n- .*big\.png \(3 MB, also attached above\)$/);
    expect(c.machines.isOnline('pc')).toBe(true);
    expect(c.store.getUpload(img.id)?.sent).toBe(true);
  });

  it('sends only INLINE_MESSAGE_MAX of a message\'s files inline; the rest are only saved', async () => {
    const { c, thread } = await setup();
    const pdf = (n: string) => upload(c, thread.id, n, 'application/pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(12 * 1024 * 1024, 0)]));
    const a = await pdf('a.pdf'), b = await pdf('b.pdf');
    expect(c.attachments.resolve(thread.id, [a.id, b.id]).map(u => u.kind)).toEqual(['inline', 'saved']);
  });

  it('refuses attachments for a machine whose runner cannot take uploads', async () => {
    const pc = await startTestRunner('pc', { features: [] });
    runners.push(pc);
    coordinator = await startCoordinator([pc]);
    const c = coordinator;
    const thread = c.store.createThread('test');
    const a = await upload(c, thread.id, 'a.txt', 'text/plain', 'x');
    await expect(newTask(c, thread.id, 'look', { uploadIds: [a.id] })).rejects.toThrow(/update the runner on the pc/);
    expect(c.store.listTasks({ threadId: thread.id })).toEqual([]);
    expect(c.store.getUpload(a.id)?.sent).toBe(false);
  });
});

// The real CLI (docs/notes/claude-cli.md, "Messages sent mid-turn") folds a message sent while a tool runs into the
// running turn (one result for two messages), gives one sent while it only talks a turn of its own, and starts a turn
// by itself when a background task finishes.
describe('TaskService: turns that do not match the messages sent', () => {
  const releaseFile = () => join(mkdtempSync(join(tmpdir(), 'sb-release-')), 'go');
  const states = (c: TestCoordinator, id: string) => ofType(taskEvents(c, id), 'state').map(e => e.state);

  it('goes idle when Claude folds a message sent mid-turn into its turn, and takes the next message as usual', async () => {
    const { c, thread } = await setup({ turnSettleMs: 300 });
    const release = releaseFile();
    const t = await newTask(c, thread.id, `run ${release}`);
    await waitUntil(() => ofType(taskEvents(c, t.id), 'tool_use').length === 1);
    await c.tasks.message(t.id, 'and one more thing', 'user');
    await new Promise(r => setTimeout(r, 200));
    writeFileSync(release, '');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    expect(turns(c, t.id).map(x => x.result)).toEqual(['ran; also: and one more thing']);
    expect(states(c, t.id)).toEqual(['starting', 'working', 'idle']);
    expect(c.tasks.info(t.id).detail).toBe('ran; also: and one more thing');
    expect(c.pushes.map(p => p.kind)).toEqual(['turn_done']);
    await c.tasks.message(t.id, 'again', 'user');
    await waitUntil(() => turns(c, t.id).length === 2 && stateOf(c, t.id) === 'idle');
    expect(states(c, t.id)).toEqual(['starting', 'working', 'idle', 'working', 'idle']);
    expect(c.tasks.info(t.id).detail).toBe('echo: again');
  });

  it('stays working through a message Claude runs as a turn of its own, then goes idle once', async () => {
    const { c, thread } = await setup({ turnSettleMs: 2000 });
    const release = releaseFile();
    const t = await newTask(c, thread.id, `hold ${release}`);
    await waitUntil(() => stateOf(c, t.id) === 'working');
    await c.tasks.message(t.id, 'second', 'user');
    await new Promise(r => setTimeout(r, 200));
    writeFileSync(release, '');
    await waitUntil(() => turns(c, t.id).length === 2 && stateOf(c, t.id) === 'idle');
    expect(turns(c, t.id).map(x => x.result)).toEqual(['ticked', 'echo: second']);
    expect(states(c, t.id)).toEqual(['starting', 'working', 'idle']);
    expect(c.pushes.map(p => p.kind)).toEqual(['turn_done']);
  });

  it('shows a turn Claude starts on its own as working, then idle with that turn\'s summary', async () => {
    const { c, thread } = await setup();
    const release = releaseFile();
    const t = await newTask(c, thread.id, `background ${release}`);
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    expect(c.tasks.info(t.id).detail).toBe('started');
    writeFileSync(release, '');
    await waitUntil(() => turns(c, t.id).length === 2 && stateOf(c, t.id) === 'idle');
    expect(states(c, t.id)).toEqual(['starting', 'working', 'idle', 'working', 'idle']);
    expect(c.tasks.info(t.id)).toMatchObject({ detail: 'finished', lastAction: 'finished' });
    expect(c.pushes.map(p => p.kind)).toEqual(['turn_done', 'turn_done']);
  });

  it('reports a running background job on the idle task, keeps its process alive, and clears it when the job finishes', async () => {
    const { c, thread } = await setup({ idleStopMs: 300, api: true });
    const release = releaseFile();
    const t = await newTask(c, thread.id, `background ${release}`);
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    expect(c.tasks.info(t.id).backgroundJobs).toEqual([{ id: expect.stringMatching(/^bg/), description: 'sleep 60' }]);
    expect(c.tasks.info(t.id).subagents).toBeUndefined();
    expect(c.live.some(m => m.kind === 'task' && m.task.id === t.id && m.task.backgroundJobs?.length === 1)).toBe(true);
    const listed = (await c.app!.inject({ method: 'GET', url: `/api/threads/${thread.id}`, headers: { 'tailscale-user-login': TEST_LOGIN, 'x-switchboard-client': 'web' } })).json() as { tasks: { backgroundJobs?: unknown[] }[] };
    expect(listed.tasks[0].backgroundJobs).toHaveLength(1);
    // Well past idleStopMs: the process stays up while the job runs.
    await new Promise(r => setTimeout(r, 900));
    expect(stateOf(c, t.id)).toBe('idle');
    expect(c.tasks.info(t.id).backgroundJobs).toHaveLength(1);
    writeFileSync(release, '');
    await waitUntil(() => turns(c, t.id).length === 2 && stateOf(c, t.id) === 'idle');
    expect(c.tasks.info(t.id).backgroundJobs).toBeUndefined();
    await waitUntil(() => stateOf(c, t.id) === 'asleep');
  });
});

// Subagents (docs/notes/claude-cli.md "Subagents"): Claude Code 2.1.339 runs Agent calls in the background by default,
// so the turn ends while they work, and reports in a turn of its own when they finish.
describe('TaskService: subagents', () => {
  const releaseFile = () => join(mkdtempSync(join(tmpdir(), 'sb-agents-')), 'go');
  const agents = (c: TestCoordinator, id: string) => (c.tasks.info(id).subagents ?? []).map(s => [s.description, s.status, s.action]);

  it('lists background subagents while they run, keeps the idle process alive for them, then shows how they ended', async () => {
    const { c, thread } = await setup({ idleStopMs: 300, api: true });
    const release = releaseFile();
    const t = await newTask(c, thread.id, `agents ${release}`);
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    expect(agents(c, t.id)).toEqual([
      ['Survey the docs', 'running', 'Searching for TODO'],
      ['Run the unit tests', 'running', 'Running npm test'],
    ]);
    expect(c.tasks.info(t.id).subagents?.[0]).toMatchObject({ agentType: 'Explore', background: true, toolUses: 2 });
    // The task list and the live messages carry them too.
    const listed = (await c.app!.inject({ method: 'GET', url: `/api/threads/${thread.id}`, headers: { 'tailscale-user-login': TEST_LOGIN, 'x-switchboard-client': 'web' } })).json() as { tasks: { subagents?: unknown[] }[] };
    expect(listed.tasks[0].subagents).toHaveLength(2);
    expect(c.live.some(m => m.kind === 'task' && m.task.id === t.id && m.task.subagents?.length === 2)).toBe(true);
    // Well past idleStopMs: the process stays up while its subagents run.
    await new Promise(r => setTimeout(r, 900));
    expect(stateOf(c, t.id)).toBe('idle');
    writeFileSync(release, '');
    await waitUntil(() => turns(c, t.id).length === 2 && stateOf(c, t.id) === 'idle');
    expect(agents(c, t.id)).toEqual([
      ['Survey the docs', 'completed', 'The docs cover setup and deploys.'],
      ['Run the unit tests', 'failed', 'npm test failed: 2 tests broke.'],
    ]);
    expect(ofType(taskEvents(c, t.id), 'notice').map(n => n.text)).toEqual([
      'Subagent “Survey the docs” finished', 'Subagent “Run the unit tests” failed',
    ]);
    // With none running, the idle process ends as usual; its subagents go with it.
    await waitUntil(() => stateOf(c, t.id) === 'asleep');
    expect(c.tasks.info(t.id).subagents).toBeUndefined();
  });

  it('lists a foreground subagent while the turn waits for it, and drops ended ones at the next message', async () => {
    const { c, thread } = await setup();
    const release = releaseFile();
    const t = await newTask(c, thread.id, `agent ${release}`);
    // The subagent is listed when it starts; its current action arrives with a later event, so wait for that too.
    await waitUntil(() => (c.tasks.info(t.id).subagents ?? []).length === 1 && c.tasks.info(t.id).subagents?.[0]?.action === 'Finding *.txt');
    expect(stateOf(c, t.id)).toBe('working');
    expect(agents(c, t.id)).toEqual([['Count the text files', 'running', 'Finding *.txt']]);
    writeFileSync(release, '');
    await waitUntil(() => stateOf(c, t.id) === 'idle');
    expect(agents(c, t.id)).toEqual([['Count the text files', 'completed', 'There are 2 text files.']]);
    await c.tasks.message(t.id, 'thanks', 'user');
    expect(c.tasks.info(t.id).subagents).toBeUndefined();
    await waitUntil(() => turns(c, t.id).length === 2 && stateOf(c, t.id) === 'idle');
  });

  it('says which subagent asks for a permission, by its id and description', async () => {
    const { c, thread } = await setup();
    const t = await newTask(c, thread.id, 'subagent-asks ls ~/locks');
    await waitUntil(() => c.store.listApprovals({ taskId: t.id }).length === 1);
    const [a] = c.store.listApprovals({ taskId: t.id });
    const [agent] = c.tasks.info(t.id).subagents ?? [];
    expect(agent).toMatchObject({ description: 'Check the locks', status: 'running' });
    expect(a).toMatchObject({ toolName: 'Bash', summary: 'Bash: ls ~/locks', state: 'pending', agentId: agent.id, agentName: 'Check the locks' });
    expect(ofType(taskEvents(c, t.id), 'approval_requested')[0].approval).toMatchObject({ agentId: agent.id, agentName: 'Check the locks' });
    expect(c.pushes.find(p => p.kind === 'approval')).toMatchObject({ body: 'Subagent “Check the locks” wants to run Bash: ls ~/locks' });
    await c.tasks.decide(a.id, { decision: 'allow' }, 'user');
    await waitUntil(() => turns(c, t.id).length === 2 && stateOf(c, t.id) === 'idle');
    expect(ofType(taskEvents(c, t.id), 'turn_done').map(d => d.result)).toEqual(['started 1 agent', 'agent allowed']);
  });
});
