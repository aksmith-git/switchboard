// Starts the real runner (hosting routers) and the real coordinator on this machine and drives the router with the real
// Claude: a plain message that makes the router start a task and report its result, an @-prefixed follow-up straight
// to that task, and a fork of the task's session. Router and tasks run on haiku.
// Usage: npm run test:live:router   (costs a few cents of usage)
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { CLIENT_HEADER, WEB_CLIENT, type MachineStatus, type MessageResult, type SessionInfo, type StoredEvent, type TaskInfo, type ThreadEventBody, type ThreadInfo } from '@switchboard/protocol';

const root = mkdtempSync(join(tmpdir(), 'sb-router-smoke-'));
const project = join(root, 'smoke');
mkdirSync(project);
const token = randomBytes(24).toString('hex');
const RUNNER_PORT = 7793;
const API_PORT = 7794;
const LOGIN = 'smoke@localhost';
const runnerData = join(root, 'runner-data');
writeFileSync(join(root, 'runner.json'), JSON.stringify({
  machine: 'smoke', listen: [`127.0.0.1:${RUNNER_PORT}`], token, allowedCaller: 'nobody', allowLocalhost: true,
  projects: { smoke: project }, routerDir: join(root, 'routers'), dataDir: runnerData,
}));
writeFileSync(join(root, 'coordinator.json'), JSON.stringify({
  listen: `127.0.0.1:${API_PORT}`, allowedLogins: [LOGIN], defaultModel: 'haiku', router: { model: 'haiku' },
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

async function poll<T>(what: string, fn: () => Promise<T | null | undefined>, ms = 240_000): Promise<T> {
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

const threadEvents = async (id: string) =>
  (await api<{ events: StoredEvent<ThreadEventBody>[] }>('GET', `/api/threads/${id}/events?limit=1000`)).events.map(e => e.body);
const routerTexts = async (id: string) =>
  (await threadEvents(id)).flatMap(b => (b.type === 'router_text' ? [b.text] : []));
const settled = (id: string) => poll(`task ${id} to settle`, async () => {
  const t = await api<TaskInfo>('GET', `/api/tasks/${id}`);
  return ['idle', 'waiting', 'failed', 'interrupted', 'paused'].includes(t.state) ? t : null;
});
async function lastResult(id: string): Promise<string> {
  const { events } = await api<{ events: StoredEvent<{ type: string; result?: string }>[] }>('GET', `/api/tasks/${id}/events?limit=1000`);
  return events.map(e => e.body).filter(b => b.type === 'turn_done').at(-1)?.result ?? '';
}

try {
  const machine = await poll('the smoke runner to come online', async () =>
    (await api<MachineStatus[]>('GET', '/api/machines')).find(m => m.name === 'smoke' && m.state === 'online'));
  check(machine.routerCapable, 'the runner hosts routers');
  const thread = await api<ThreadInfo>('POST', '/api/threads', {});

  // 1. The router starts a task, is told its result, and reports it.
  const res = await api<MessageResult>('POST', `/api/threads/${thread.id}/messages`, {
    text: 'Start a task on the machine "smoke" in the project "smoke" with this prompt: "Reply with the single word: pong". '
      + 'When it has finished, tell me in one short line what it replied.',
  });
  check(res.target === 'router', 'a message without a prefix goes to the router');
  const task = await poll('the router to start a task', async () =>
    (await api<{ tasks: TaskInfo[] }>('GET', `/api/threads/${thread.id}`)).tasks[0]);
  check(task.source === 'router' && task.machine === 'smoke', `the router started a task (${task.title})`);
  const t1 = await settled(task.id);
  check(t1.state === 'idle' && /pong/i.test(await lastResult(task.id)), 'the task replied pong');
  const report = await poll('the router to report the result', async () => {
    const texts = await routerTexts(thread.id);
    return texts.length >= 2 && texts.slice(1).some(t => /pong/i.test(t)) ? texts : null;
  });
  check(true, `the router reported: ${report.at(-1)}`);

  const logs = readdirSync(join(runnerData, 'logs')).map(f => readFileSync(join(runnerData, 'logs', f), 'utf8'));
  const routerInit = logs.flatMap(l => l.split('\n').filter(Boolean)).map(l => JSON.parse(l) as Record<string, unknown>)
    .find(l => l.subtype === 'init' && l.permissionMode === 'dontAsk');
  const tools = (routerInit?.tools as string[] | undefined) ?? [];
  check(tools.length > 0 && tools.every(t => t.startsWith('mcp__switchboard__')), `the router had only Switchboard tools (${tools.length})`);

  // 2. @smoke goes straight to the thread's task on that machine.
  const direct = await api<MessageResult>('POST', `/api/threads/${thread.id}/messages`, { text: '@smoke Now reply with the single word: ok' });
  check(direct.target === 'task' && direct.task.id === task.id, '@smoke went to the same task');
  await poll('the second turn', async () => /\bok\b/i.test(await lastResult(task.id)));
  check(true, 'the task replied ok');

  // 3. The task's session is listed and can be forked.
  const sessions = await api<SessionInfo[]>('GET', '/api/sessions?machine=smoke&project=smoke');
  const own = sessions.find(s => s.sessionId === t1.sessionId);
  check(own !== undefined, `the task's session is listed (${sessions.length} sessions)`);
  const fork = await api<TaskInfo>('POST', `/api/sessions/${t1.sessionId}/continue`, {
    machine: 'smoke', project: 'smoke', prompt: 'What single word did you reply with first in this conversation? Answer with just that word.',
  });
  const t3 = await settled(fork.id);
  check(t3.sessionId !== t1.sessionId && /pong/i.test(await lastResult(fork.id)), 'the fork has the history and its own session');
} catch (e) {
  check(false, (e as Error).message);
} finally {
  coordinator.kill();
  runner.kill();
}
console.log(failures.length === 0 ? 'PASS' : `FAILED (${failures.length})`);
process.exit(failures.length === 0 ? 0 : 1);
