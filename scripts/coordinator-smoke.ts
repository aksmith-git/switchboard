// Starts the real runner and the real coordinator on this machine and drives real Claude turns through the client API:
// a haiku turn, a question answered through an approval, a Fable turn (to see its usage windows), and a stop.
// Usage: npm run test:live:coordinator   (costs a few cents of usage)
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CLIENT_HEADER, WEB_CLIENT, type ApprovalInfo, type MachineStatus, type StoredEvent, type TaskEventBody, type TaskInfo, type ThreadInfo, type UsageInfo } from '@switchboard/protocol';

const root = mkdtempSync(join(tmpdir(), 'sb-coord-smoke-'));
const project = join(root, 'smoke');
mkdirSync(project);
const token = randomBytes(24).toString('hex');
const RUNNER_PORT = 7791;
const API_PORT = 7792;
const LOGIN = 'smoke@localhost';
writeFileSync(join(root, 'runner.json'), JSON.stringify({
  machine: 'smoke', listen: [`127.0.0.1:${RUNNER_PORT}`], token, allowedCaller: 'nobody', allowLocalhost: true,
  projects: { smoke: project }, dataDir: join(root, 'runner-data'),
}));
writeFileSync(join(root, 'coordinator.json'), JSON.stringify({
  listen: `127.0.0.1:${API_PORT}`, allowedLogins: [LOGIN],
  machines: { smoke: { url: `ws://127.0.0.1:${RUNNER_PORT}`, token } }, dataDir: join(root, 'coordinator-data'),
}));

const start = (main: string, config: string): ChildProcess =>
  spawn(process.execPath, [resolve(import.meta.dirname, main), join(root, config)], { stdio: ['ignore', 'inherit', 'inherit'] });
const runner = start('../packages/runner/src/main.ts', 'runner.json');
const coordinator = start('../packages/coordinator/src/main.ts', 'coordinator.json');

const failures: string[] = [];
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what); };

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`http://127.0.0.1:${API_PORT}${path}`, {
    method,
    // It stands in for the web app (a throwaway coordinator), so it sends the app's client header: what it makes is the user's.
    headers: { 'tailscale-user-login': LOGIN, [CLIENT_HEADER]: WEB_CLIENT, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${await res.text()}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** The smoke test runs on one machine at a time: all the readings' limits as one list. */
const mergeUsage = (all: UsageInfo[]): { limits: UsageInfo['limits'] } => ({ limits: all.flatMap(u => u.limits) });

async function poll<T>(what: string, fn: () => Promise<T | null | undefined>, ms = 180_000): Promise<T> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      // Not up yet.
    }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const settled = (id: string) => poll(`task ${id} to settle`, async () => {
  const t = await api<TaskInfo>('GET', `/api/tasks/${id}`);
  return ['idle', 'waiting', 'failed', 'interrupted', 'paused'].includes(t.state) ? t : null;
});

async function lastResult(id: string): Promise<string> {
  const { events } = await api<{ events: StoredEvent<TaskEventBody>[] }>('GET', `/api/tasks/${id}/events?limit=1000`);
  const turns = events.map(e => e.body).filter((b): b is Extract<TaskEventBody, { type: 'turn_done' }> => b.type === 'turn_done');
  return turns.at(-1)?.result ?? '';
}

try {
  const machine = await poll('the smoke runner to come online', async () =>
    (await api<MachineStatus[]>('GET', '/api/machines')).find(m => m.name === 'smoke' && m.state === 'online'));
  check(machine.claudeVersion !== null, `runner online with Claude ${machine.claudeVersion}`);
  const thread = await api<ThreadInfo>('POST', '/api/threads', { title: 'Coordinator smoke' });
  const newTask = (prompt: string, model: string) =>
    api<TaskInfo>('POST', `/api/threads/${thread.id}/tasks`, { machine: 'smoke', project: 'smoke', model, prompt });

  // 1. A plain turn on haiku.
  const pong = await newTask('Reply with the single word: pong', 'haiku');
  const t1 = await settled(pong.id);
  check(t1.state === 'idle', `haiku turn ended idle (state ${t1.state}${t1.detail ? `: ${t1.detail}` : ''})`);
  check(/pong/i.test(await lastResult(pong.id)), 'haiku replied pong');
  check(t1.costUsd > 0, `cost recorded: $${t1.costUsd}`);
  const usage1 = mergeUsage(await api<UsageInfo[]>('GET', '/api/usage'));
  check(usage1.limits.some(l => l.limit === 'five_hour'), `usage read: ${usage1.limits.map(l => `${l.limit} ${l.percent}%`).join(', ')}`);

  // 2. A question answered through an approval.
  const ask = await newTask(
    'Use the AskUserQuestion tool to ask me one question, "Tea or coffee?", with the options Tea and Coffee. After I answer, reply with only my answer.',
    'haiku',
  );
  const t2 = await settled(ask.id);
  check(t2.state === 'waiting', `question task waits for the user (state ${t2.state})`);
  const approval = (await api<ApprovalInfo[]>('GET', '/api/approvals?state=pending')).find(a => a.taskId === ask.id);
  check(approval?.kind === 'question', `the approval is a question (${approval?.summary ?? 'none'})`);
  if (approval) {
    const questions = (approval.input as { questions?: Array<{ question: string }> }).questions ?? [];
    const decided = await api<ApprovalInfo>('POST', `/api/approvals/${approval.id}`, {
      decision: 'allow', answers: { [questions[0]?.question ?? 'Tea or coffee?']: 'Tea' },
    });
    check(decided.state === 'allowed', 'the answer was accepted');
    const t2b = await settled(ask.id);
    check(t2b.state === 'idle' && /tea/i.test(await lastResult(ask.id)), 'Claude got the answer Tea');
  }

  // 3. One Fable turn, to see which usage windows it reports (spec section 14, item 7).
  const fable = await newTask('Reply with the single word: ok', 'fable');
  const t3 = await settled(fable.id);
  check(t3.state === 'idle', `Fable turn ended idle (state ${t3.state}${t3.detail ? `: ${t3.detail}` : ''})`);
  const usage3 = mergeUsage(await api<UsageInfo[]>('GET', '/api/usage'));
  console.log(`usage windows after the Fable turn: ${usage3.limits.map(l => `${l.limit} (${l.label}) ${l.percent}%`).join(', ')}`);

  // 4. Stop an idle task: the process ends and the task says so.
  const stopped = await api<TaskInfo>('POST', `/api/tasks/${pong.id}/stop`);
  check(stopped.state === 'stopped', `stop: state ${stopped.state}`);
} catch (e) {
  check(false, (e as Error).message);
} finally {
  coordinator.kill();
  runner.kill();
}
console.log(failures.length === 0 ? 'PASS' : `FAILED (${failures.length})`);
process.exit(failures.length === 0 ? 0 : 1);
