import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import type { LiveMessage } from '@switchboard/protocol';
import { buildApi } from '../src/api/server.ts';
import { writeSettings } from '../src/push.ts';
import { startCoordinator, stateOf, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

const LOGIN = 'user@example.com';
let runner: TestRunner | null = null;
let coordinator: TestCoordinator | null = null;
let app: FastifyInstance | null = null;
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  await app?.close();
  await coordinator?.close();
  await runner?.stop();
  app = null;
  coordinator = null;
  runner = null;
});

async function setup(wsPingMs = 30_000) {
  runner = await startTestRunner('pc');
  coordinator = await startCoordinator([runner]);
  app = await buildApi(coordinator, { allowedLogins: [LOGIN], vapidPublicKey: null, wsPingMs });
  await app.listen({ port: 0, host: '127.0.0.1' });
  return { c: coordinator, url: `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws` };
}

function open(url: string, headers: Record<string, string>): Promise<{ ws: WebSocket; messages: LiveMessage[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    sockets.push(ws);
    const messages: LiveMessage[] = [];
    ws.on('message', raw => messages.push(JSON.parse(raw.toString()) as LiveMessage));
    ws.on('error', () => {});
    ws.once('error', reject);
    ws.once('open', () => resolve({ ws, messages }));
  });
}

describe('/ws', () => {
  it('says hello, then streams task events, text deltas, task changes and usage', async () => {
    const { c, url } = await setup();
    const { messages } = await open(url, { 'tailscale-user-login': LOGIN });
    await waitUntil(() => messages.length > 0);
    expect(messages[0]).toMatchObject({ kind: 'hello', serverTime: expect.any(String) });
    const thread = c.store.createThread('t');
    const task = await c.tasks.create({
      threadId: thread.id, machine: 'pc', project: 'demo', prompt: 'hello', mode: 'auto', ifOffline: 'refuse', source: 'user',
    });
    await waitUntil(() => stateOf(c, task.id) === 'idle');
    await waitUntil(() => messages.some(m => m.kind === 'task' && m.task.id === task.id && m.task.state === 'idle'));
    expect([...new Set(messages.map(m => m.kind))]).toEqual(expect.arrayContaining(['hello', 'thread_event', 'task_event', 'task_delta', 'task', 'usage']));
    const seqs = messages.flatMap(m => (m.kind === 'task_event' && m.taskId === task.id ? [m.event.seq] : []));
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
  });

  it('refuses a connection without an allowed login', async () => {
    const { url } = await setup();
    await expect(open(url, {})).rejects.toThrow();
    await expect(open(url, { 'tailscale-user-login': 'mallory@example.com' })).rejects.toThrow();
  });

  it('pings each client and stops sending to a closed one', async () => {
    const { c, url } = await setup(100);
    const before = c.bus.listenerCount('live');
    const { ws } = await open(url, { 'tailscale-user-login': LOGIN });
    let pings = 0;
    ws.on('ping', () => { pings++; });
    await waitUntil(() => pings >= 2);
    expect(c.bus.listenerCount('live')).toBe(before + 1);
    ws.close();
    await waitUntil(() => c.bus.listenerCount('live') === before);
  });

  it('takes presence reports: no pushes while a client is in use, until it closes', async () => {
    const { c, url } = await setup();
    const note = { kind: 'turn_done' as const, title: 't', body: 'b', url: '/', tag: 'x' };
    const { ws } = await open(url, { 'tailscale-user-login': LOGIN });
    // Junk and other messages are ignored.
    ws.send('not json');
    ws.send(JSON.stringify({ kind: 'presence', device: 'tv', endpoint: null, active: true }));
    ws.send(JSON.stringify({ kind: 'presence', device: 'phone', endpoint: 'https://push.example/device', active: true }));
    const quiet = () => c.presence.recipients([{ endpoint: 'https://push.example/device' }]).length === 0;
    await waitUntil(quiet);
    c.pushes.length = 0;
    await c.notifier.notify(note);
    expect(c.pushes).toEqual([]);
    writeSettings(c.store, { quietWhileOnDesktop: false });
    await c.notifier.notify(note);
    expect(c.pushes).toHaveLength(1);
    writeSettings(c.store, { quietWhileOnDesktop: true });
    ws.close();
    await waitUntil(() => !quiet());
    c.pushes.length = 0;
    await c.notifier.notify(note);
    expect(c.pushes).toHaveLength(1);
  });
});
