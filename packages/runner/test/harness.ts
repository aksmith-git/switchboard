import { mkdirSync, mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { PROTOCOL_VERSION, type ReplyErr, type ReplyOk, type RunnerMessage } from '@switchboard/protocol';
import { ProcManager } from '../src/procManager.ts';
import { resolveProject } from '../src/projects.ts';
import { createRunnerServer, type RunnerServer } from '../src/server.ts';
import { createSessionStore } from '../src/sessions.ts';
import { fakeLocator } from './fake.ts';

export const TOKEN = 't'.repeat(40);

export interface Harness {
  wsUrl: string;
  httpUrl: string;
  projectDir: string;
  procs: ProcManager;
  close(): Promise<void>;
}

export async function startRunner(opts: { allowCaller?: boolean; openUrl?: (url: string) => Promise<unknown> } = {}): Promise<Harness> {
  const root = mkdtempSync(join(tmpdir(), 'sb-runner-'));
  const dataDir = join(root, 'data');
  const projectDir = join(root, 'demo');
  const projectsDir = join(root, 'claude-projects');
  mkdirSync(dataDir); mkdirSync(projectDir); mkdirSync(projectsDir);
  const projects = { demo: projectDir };
  const procs = new ProcManager({
    dataDir, locator: fakeLocator(), resolveProject: n => resolveProject(projects, n), routerDir: null,
    env: process.env, platform: process.platform, isClaudeProcess: async () => false,
    killTree: pid => { try { process.kill(pid); } catch { /* gone */ } },
  });
  await procs.recover();
  const runner: RunnerServer = createRunnerServer({
    machine: 'test', token: TOKEN, runnerVersion: '0.0.0', procs,
    callers: { isAllowed: async () => opts.allowCaller ?? true },
    ...(opts.openUrl ? { openUrl: opts.openUrl } : {}),
    resolveProject: n => resolveProject(projects, n),
    sessions: createSessionStore({ projectsDir, projects, platform: process.platform }),
    health: async () => ({
      machine: 'test', hostname: 'host', os: process.platform, runnerVersion: '0.0.0', protocolVersion: PROTOCOL_VERSION,
      claude: null, signedIn: null, projects: ['demo'], projectDetails: [{ name: 'demo', path: projectDir, root: null }],
      busy: 0, routerCapable: false, stats: { cpu: null, memUsed: 1, memTotal: 2, uptime: 3, busy: 0 },
    }),
  });
  await new Promise<void>(r => runner.server.listen(0, '127.0.0.1', r));
  const { port } = runner.server.address() as AddressInfo;
  return {
    wsUrl: `ws://127.0.0.1:${port}/v1`,
    httpUrl: `http://127.0.0.1:${port}`,
    projectDir,
    procs,
    close: async () => { await runner.close(); await procs.shutdown(); },
  };
}

export class TestClient {
  readonly messages: RunnerMessage[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  readonly #ws: WebSocket;
  #n = 0;
  #waiters: Array<{ pred: (m: RunnerMessage) => boolean; resolve: (m: RunnerMessage) => void }> = [];

  static connect(url: string, token = TOKEN): Promise<TestClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });
      const client = new TestClient(ws);
      ws.once('open', () => resolve(client));
      ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
      ws.once('error', reject);
    });
  }

  private constructor(ws: WebSocket) {
    this.#ws = ws;
    ws.on('message', raw => {
      const m = JSON.parse(raw.toString()) as RunnerMessage;
      this.messages.push(m);
      const matched = this.#waiters.filter(w => w.pred(m));
      this.#waiters = this.#waiters.filter(w => !matched.includes(w));
      for (const w of matched) w.resolve(m);
    });
    this.closed = new Promise(r => ws.on('close', (code, reason) => r({ code, reason: reason.toString() })));
  }

  request(op: string, fields: Record<string, unknown> = {}): Promise<ReplyOk | ReplyErr> {
    const id = `r${++this.#n}`;
    const reply = this.waitFor(m => m.t === 'reply' && m.id === id) as Promise<ReplyOk | ReplyErr>;
    this.#ws.send(JSON.stringify({ id, op, ...fields }));
    return reply;
  }

  async call<T>(op: string, fields: Record<string, unknown> = {}): Promise<T> {
    const r = await this.request(op, fields);
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    return r.result as T;
  }

  async hello(): Promise<void> {
    await this.call('hello', { protocolVersion: PROTOCOL_VERSION });
  }

  waitFor(pred: (m: RunnerMessage) => boolean, timeoutMs = 10_000): Promise<RunnerMessage> {
    const found = this.messages.find(pred);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      this.#waiters.push({ pred, resolve });
      setTimeout(() => reject(new Error('timed out waiting for a message')), timeoutMs).unref();
    });
  }

  close(): Promise<{ code: number; reason: string }> {
    this.#ws.close();
    return this.closed;
  }
}
