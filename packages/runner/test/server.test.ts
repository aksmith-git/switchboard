import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION, type ExitEvent, type OutEvent, type ProcInfo, type ReplyErr, type SessionEvent, type SpawnResult } from '@switchboard/protocol';
import { userLine } from './fake.ts';
import { startRunner, TestClient, TOKEN, type Harness } from './harness.ts';

let h: Harness | null = null;
afterEach(async () => { await h?.close(); h = null; });

const isResult = (procId: string) => (m: { t: string }) =>
  m.t === 'out' && (m as OutEvent).procId === procId && (m as OutEvent).line.includes('"type":"result"');

describe('runner server: connection rules', () => {
  it('requires hello first', async () => {
    h = await startRunner();
    const c = await TestClient.connect(h.wsUrl);
    const r = await c.request('list');
    expect((r as ReplyErr).error.code).toBe('not_hello');
    expect((await c.closed).code).toBe(4000);
  });

  it('refuses a protocol version mismatch', async () => {
    h = await startRunner();
    const c = await TestClient.connect(h.wsUrl);
    const r = await c.request('hello', { protocolVersion: 99 });
    expect((r as ReplyErr).error.code).toBe('version_mismatch');
    expect((await c.closed).code).toBe(4001);
  });

  it('rejects a wrong token with 401 and a caller Tailscale does not allow with 403', async () => {
    h = await startRunner();
    await expect(TestClient.connect(h.wsUrl, 'wrong')).rejects.toThrow('HTTP 401');
    await h.close();
    h = await startRunner({ allowCaller: false });
    await expect(TestClient.connect(h.wsUrl)).rejects.toThrow('HTTP 403');
  });

  it('serves /health only with the token', async () => {
    h = await startRunner();
    expect((await fetch(`${h.httpUrl}/health`)).status).toBe(401);
    const res = await fetch(`${h.httpUrl}/health`, { headers: { authorization: `Bearer ${TOKEN}` } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { machine: string }).machine).toBe('test');
  });
});

describe('runner server: requests', () => {
  it('rejects unknown fields and unknown projects', async () => {
    h = await startRunner();
    const c = await TestClient.connect(h.wsUrl);
    await c.hello();
    const smuggled = await c.request('spawn', { kind: 'task', project: 'demo', mode: 'auto', args: ['--dangerously-skip-permissions'] });
    expect((smuggled as ReplyErr).error.code).toBe('bad_request');
    const traversal = await c.request('spawn', { kind: 'task', project: '../demo', mode: 'auto' });
    expect((traversal as ReplyErr).error.code).toBe('bad_request');
    const unknown = await c.request('spawn', { kind: 'task', project: 'other', mode: 'auto' });
    expect((unknown as ReplyErr).error.code).toBe('unknown_project');
    const router = await c.request('spawn', {
      kind: 'router', routerId: 't1', systemPrompt: 'x', mcp: { url: 'http://127.0.0.1:1/mcp', token: 'k'.repeat(40) },
    });
    expect((router as ReplyErr).error.code).toBe('router_not_enabled');
  });

  it('spawns a task, streams its output and reports its session id', async () => {
    h = await startRunner();
    const c = await TestClient.connect(h.wsUrl);
    await c.hello();
    const { procId, sessionId } = await c.call<SpawnResult>('spawn', { kind: 'task', project: 'demo', mode: 'auto' });
    await c.call('attach', { procId, fromSeq: 1 });
    await c.call('send', { procId, line: userLine('hi there') });
    const result = (await c.waitFor(isResult(procId))) as OutEvent;
    expect(result.line).toContain('echo: hi there');
    const session = (await c.waitFor(m => m.t === 'session' && m.procId === procId)) as SessionEvent;
    expect(session.sessionId).toBe(sessionId);
    const bad = await c.request('send', { procId, line: '{"type":"shell"}' });
    expect((bad as ReplyErr).error.code).toBe('bad_line');
  });

  it('replays every line in order after a reconnect', async () => {
    h = await startRunner();
    const a = await TestClient.connect(h.wsUrl);
    await a.hello();
    const { procId } = await a.call<SpawnResult>('spawn', { kind: 'task', project: 'demo', mode: 'auto' });
    await a.call('attach', { procId, fromSeq: 1 });
    await a.call('send', { procId, line: userLine('slow 20') });
    await a.waitFor(m => m.t === 'out' && m.seq >= 3);
    await a.close();

    const b = await TestClient.connect(h.wsUrl);
    await b.hello();
    await b.call('attach', { procId, fromSeq: 1 });
    await b.waitFor(isResult(procId), 15_000);
    const seqs = b.messages.filter((m): m is OutEvent => m.t === 'out' && m.procId === procId).map(m => m.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
  });

  it('ends a process on kill and reports it in list', async () => {
    h = await startRunner();
    const c = await TestClient.connect(h.wsUrl);
    await c.hello();
    const { procId } = await c.call<SpawnResult>('spawn', { kind: 'task', project: 'demo', mode: 'auto' });
    await c.call('kill', { procId, graceMs: 5000 });
    const exit = (await c.waitFor(m => m.t === 'exit' && m.procId === procId)) as ExitEvent;
    expect(exit.code).toBe(0);
    const list = await c.call<ProcInfo[]>('list');
    expect(list.find(p => p.procId === procId)?.state).toBe('exited');
  });

  it('reports a crash to every connection', async () => {
    h = await startRunner();
    const c = await TestClient.connect(h.wsUrl);
    const watcher = await TestClient.connect(h.wsUrl);
    await c.hello();
    await watcher.hello();
    const { procId } = await c.call<SpawnResult>('spawn', { kind: 'task', project: 'demo', mode: 'auto' });
    await c.call('send', { procId, line: userLine('crash') });
    const exit = (await watcher.waitFor(m => m.t === 'exit' && m.procId === procId)) as ExitEvent;
    expect(exit.code).toBe(3);
    expect(exit.stderrTail).toContain('boom');
    const again = await c.request('send', { procId, line: userLine('x') });
    expect((again as ReplyErr).error.code).toBe('proc_exited');
  });

  it('lists sessions of an allowed project (none yet)', async () => {
    h = await startRunner();
    const c = await TestClient.connect(h.wsUrl);
    await c.hello();
    expect(await c.call('listSessions', { project: 'demo' })).toEqual([]);
    const r = await c.request('listSessions', { project: 'other' });
    expect((r as ReplyErr).error.code).toBe('unknown_project');
  });
});

describe('PUT /uploads', () => {
  const put = (h: Harness, query: string, body: string, token = TOKEN) =>
    fetch(`${h.httpUrl}/uploads?${query}`, { method: 'PUT', body, headers: { authorization: `Bearer ${token}` } });

  it('writes the file into the project and answers its path, size and lines', async () => {
    h = await startRunner();
    const res = await put(h, 'project=demo&name=notes.txt', 'one\ntwo\n');
    expect(res.status).toBe(200);
    const r = await res.json() as { path: string; size: number; lines: number };
    expect(r).toMatchObject({ size: 8, lines: 2 });
    expect(r.path).toMatch(/^\.switchboard\/uploads\/\d{4}-\d{2}-\d{2}-notes\.txt$/);
    expect(readFileSync(join(h.projectDir, r.path), 'utf8')).toBe('one\ntwo\n');
  });

  it('refuses a wrong token, an unknown project and a bad name', async () => {
    h = await startRunner();
    expect((await put(h, 'project=demo&name=a.txt', 'x', 'w'.repeat(40))).status).toBe(401);
    expect((await put(h, 'project=nope&name=a.txt', 'x')).status).toBe(404);
    expect((await put(h, 'project=demo&name=..', 'x')).status).toBe(400);
    expect((await put(h, 'project=demo', 'x')).status).toBe(400);
  });

  it('refuses a caller Tailscale does not allow with 403', async () => {
    h = await startRunner({ allowCaller: false });
    expect((await put(h, 'project=demo&name=a.txt', 'x')).status).toBe(403);
  });

  it('streams a big body and reports its size and lines', async () => {
    h = await startRunner();
    const chunk = Buffer.alloc(1024 * 1024, 'x\n');
    const body = Readable.from((function* () { for (let i = 0; i < 20; i++) yield chunk; })());
    const res = await fetch(`${h.httpUrl}/uploads?project=demo&name=big.txt`, {
      method: 'PUT', body: Readable.toWeb(body) as ReadableStream, duplex: 'half', headers: { authorization: `Bearer ${TOKEN}` },
    } as RequestInit);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ size: 20 * 1024 * 1024, lines: 10 * 1024 * 1024 });
  }, 60_000);

  it('says it can take uploads in its hello', async () => {
    h = await startRunner();
    const c = await TestClient.connect(h.wsUrl);
    const hello = await c.call<{ features?: string[] }>('hello', { protocolVersion: PROTOCOL_VERSION });
    expect(hello.features).toContain('uploads');
  });
});

describe('runner server: titles', () => {
  it('says it can make titles, and answers a title request with Claude reply', async () => {
    h = await startRunner();
    const c = await TestClient.connect(h.wsUrl);
    const hello = await c.call<{ features?: string[] }>('hello', { protocolVersion: PROTOCOL_VERSION });
    expect(hello.features).toContain('title');
    expect(hello.features).toContain('task-mcp');
    expect(await c.call('title', { text: 'Please fix the login page totals', model: 'haiku' })).toEqual({ title: '"Title: Please fix the login."' });
    // A title is not a process the runner holds.
    expect(h.procs.list()).toEqual([]);
  });

  it('refuses an empty or oversized text and a bad model', async () => {
    h = await startRunner();
    const c = await TestClient.connect(h.wsUrl);
    await c.hello();
    for (const fields of [{ text: '' }, { text: 'x'.repeat(4001) }, { text: 'hi', model: 'Bad Model' }, { text: 'hi', extra: 1 }]) {
      const r = await c.request('title', fields);
      expect(r.ok ? 'ok' : (r as ReplyErr).error.code).toBe('bad_request');
    }
  });

  it('answers an error when Claude fails', async () => {
    h = await startRunner();
    const c = await TestClient.connect(h.wsUrl);
    await c.hello();
    const crashed = await c.request('title', { text: 'title-crash now' }) as ReplyErr;
    expect(crashed.error).toEqual({ code: 'internal', message: 'Claude exited with code 3 before suggesting a title' });
    const login = await c.request('title', { text: 'title-login now' }) as ReplyErr;
    expect(login.error).toEqual({ code: 'internal', message: 'Claude could not suggest a title (success)' });
  });
});
