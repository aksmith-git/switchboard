// Starts the real runner with the real Claude Code on this machine and runs one haiku turn through it.
// Usage: npm run test:live
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import WebSocket from 'ws';
import { PROTOCOL_VERSION, type OutEvent, type RunnerMessage, type SessionSummary, type SpawnResult } from '@switchboard/protocol';

const root = mkdtempSync(join(tmpdir(), 'sb-smoke-'));
const project = join(root, 'smoke');
mkdirSync(project);
const token = randomBytes(24).toString('hex');
const port = 7790;
const configPath = join(root, 'runner.json');
writeFileSync(configPath, JSON.stringify({
  machine: 'smoke', listen: [`127.0.0.1:${port}`], token, allowedCaller: 'nobody', allowLocalhost: true,
  projects: { smoke: project }, dataDir: join(root, 'data'),
}));

const runner = spawn(process.execPath, [resolve(import.meta.dirname, '../packages/runner/src/main.ts'), configPath], { stdio: ['ignore', 'inherit', 'inherit'] });
const failures: string[] = [];
const check = (ok: boolean, what: string) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what); };
const auth = { authorization: `Bearer ${token}` };

async function waitForHealth(): Promise<Record<string, unknown>> {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { headers: auth });
      if (res.ok) return (await res.json()) as Record<string, unknown>;
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error('runner did not start');
}

try {
  const health = await waitForHealth();
  check(health.claude !== null, `claude found: ${JSON.stringify(health.claude)}`);
  check(health.signedIn === true, `signed in: ${String(health.signedIn)}`);

  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1`, { headers: auth });
  const messages: RunnerMessage[] = [];
  const waiters: Array<{ pred: (m: RunnerMessage) => boolean; done: (m: RunnerMessage) => void }> = [];
  ws.on('message', raw => {
    const m = JSON.parse(raw.toString()) as RunnerMessage;
    messages.push(m);
    const matched = waiters.filter(w => w.pred(m));
    for (const w of matched) { waiters.splice(waiters.indexOf(w), 1); w.done(m); }
  });
  await new Promise<void>((r, j) => { ws.once('open', () => r()); ws.once('error', j); });
  const waitFor = (pred: (m: RunnerMessage) => boolean, ms: number) => new Promise<RunnerMessage>((done, fail) => {
    const found = messages.find(pred);
    if (found) { done(found); return; }
    waiters.push({ pred, done });
    setTimeout(() => fail(new Error('timed out')), ms).unref();
  });
  let n = 0;
  const call = async <T>(op: string, fields: Record<string, unknown> = {}): Promise<T> => {
    const id = `s${++n}`;
    const reply = waitFor(m => m.t === 'reply' && m.id === id, 60_000);
    ws.send(JSON.stringify({ id, op, ...fields }));
    const r = await reply;
    if (r.t !== 'reply' || !r.ok) throw new Error(`${op} failed: ${JSON.stringify(r)}`);
    return r.result as T;
  };

  await call('hello', { protocolVersion: PROTOCOL_VERSION });
  const { procId, sessionId } = await call<SpawnResult>('spawn', { kind: 'task', project: 'smoke', mode: 'auto', model: 'haiku' });
  await call('attach', { procId, fromSeq: 1 });
  await call('send', {
    procId,
    line: JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Reply with exactly the word: pong' }] }, parent_tool_use_id: null, session_id: '' }),
  });
  const resultLine = (await waitFor(m => m.t === 'out' && m.procId === procId && m.line.includes('"type":"result"'), 180_000)) as OutEvent;
  const result = JSON.parse(resultLine.line) as { is_error: boolean; result: string };
  check(result.is_error === false && /pong/i.test(result.result), 'one turn answered "pong"');
  const init = messages.find((m): m is OutEvent => m.t === 'out' && m.line.includes('"subtype":"init"'));
  check(init !== undefined && (JSON.parse(init.line) as { permissionMode: string }).permissionMode === 'auto', 'auto permission mode');
  check(messages.some(m => m.t === 'session' && m.sessionId === sessionId), 'session id reported and matching');

  const sessions = await call<SessionSummary[]>('listSessions', { project: 'smoke' });
  check(sessions.some(s => s.sessionId === sessionId), 'the new session is listed');

  await call('kill', { procId, graceMs: 10_000 });
  const exit = await waitFor(m => m.t === 'exit' && m.procId === procId, 20_000);
  check(exit.t === 'exit' && exit.code === 0, 'kill ended the process with exit 0');
  ws.close();
} catch (e) {
  failures.push(String(e));
  console.error(e);
} finally {
  runner.kill();
}
console.log(failures.length === 0 ? 'PASS' : `FAIL (${failures.length})`);
process.exit(failures.length === 0 ? 0 : 1);
