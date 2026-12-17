import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import { PROTOCOL_VERSION, type OutEvent, type ProcInfo, type SpawnResult } from '@switchboard/protocol';
import { MachineLink, type LinkOptions } from '../src/machines/link.ts';
import { FAST_LINK, RUNNER_TOKEN, startTestRunner, userLine, waitUntil, type TestRunner } from './runners.ts';

let runner: TestRunner | null = null;
let link: MachineLink | null = null;
afterEach(async () => { await link?.stop(); await runner?.stop(); link = null; runner = null; });

function connect(r: TestRunner, opts: Partial<LinkOptions> = {}): MachineLink {
  link = new MachineLink({ name: 'pc', url: r.url, token: RUNNER_TOKEN, protocolVersion: PROTOCOL_VERSION, ...FAST_LINK, ...opts });
  link.start();
  return link;
}

describe('MachineLink', () => {
  it('says hello, goes online, and makes requests', async () => {
    runner = await startTestRunner('pc');
    const l = connect(runner);
    await waitUntil(() => l.state === 'online');
    expect(l.hello).toMatchObject({ machine: 'pc', protocolVersion: PROTOCOL_VERSION, runnerVersion: '0.0.0-test' });
    expect(await l.request<ProcInfo[]>({ op: 'list' })).toEqual([]);
    expect((await l.fetchHealth()).projects).toEqual(['demo']);
  });

  it('passes runner errors through with their codes', async () => {
    runner = await startTestRunner('pc');
    const l = connect(runner);
    await waitUntil(() => l.state === 'online');
    await expect(l.request({ op: 'spawn', kind: 'task', project: 'nope', mode: 'auto' })).rejects.toMatchObject({ code: 'unknown_project' });
  });

  it('streams output and exit events of a process', async () => {
    runner = await startTestRunner('pc');
    const l = connect(runner);
    await waitUntil(() => l.state === 'online');
    const out: OutEvent[] = [];
    l.on('out', e => out.push(e));
    const { procId } = await l.request<SpawnResult>({ op: 'spawn', kind: 'task', project: 'demo', mode: 'auto' });
    await l.request({ op: 'attach', procId, fromSeq: 1 });
    await l.request({ op: 'send', procId, line: userLine('hi') });
    await waitUntil(() => out.some(e => e.line.includes('"type":"result"')));
    expect(out.every(e => e.procId === procId)).toBe(true);
  });

  it('reconnects by itself after the socket drops', async () => {
    runner = await startTestRunner('pc');
    const l = connect(runner);
    let ready = 0;
    l.on('ready', () => { ready++; });
    await waitUntil(() => ready === 1);
    l.terminate();
    await waitUntil(() => ready === 2);
    expect(l.state).toBe('online');
  });

  it('goes offline while the runner is down, refuses requests, and comes back', async () => {
    runner = await startTestRunner('pc');
    const l = connect(runner);
    await waitUntil(() => l.state === 'online');
    await runner.stop();
    await waitUntil(() => l.state === 'offline' || l.state === 'connecting');
    await expect(l.request({ op: 'list' })).rejects.toMatchObject({ code: 'offline' });
    await runner.start();
    await waitUntil(() => l.state === 'online', 5000);
  });

  it('marks a wrong token as unauthorized', async () => {
    runner = await startTestRunner('pc');
    const l = connect(runner, { token: 'x'.repeat(40) });
    await waitUntil(() => l.state === 'unauthorized');
    expect(l.detail).toContain('HTTP 401');
  });

  it('marks a protocol mismatch as incompatible and says which runner to update', async () => {
    runner = await startTestRunner('pc');
    const l = connect(runner, { protocolVersion: 99 });
    await waitUntil(() => l.state === 'incompatible');
    expect(l.detail).toContain('update the pc runner');
  });

  it('tries an incompatible runner again soon, since that is a runner not yet restarted after a deploy', async () => {
    runner = await startTestRunner('pc');
    const l = connect(runner, { protocolVersion: 99, incompatibleRetryMs: 100 });
    await waitUntil(() => l.state === 'incompatible');
    let attempts = 0;
    l.on('state', s => { if (s === 'connecting') attempts++; });
    await waitUntil(() => attempts >= 2, 5000);
    expect(l.state === 'incompatible' || l.state === 'connecting').toBe(true);
  });

  it('waits longer before trying again after a refusal (a wrong token)', async () => {
    runner = await startTestRunner('pc');
    const l = connect(runner, { token: 'x'.repeat(40), incompatibleRetryMs: 100, refusedRetryMs: 60_000 });
    await waitUntil(() => l.state === 'unauthorized');
    let attempts = 0;
    l.on('state', s => { if (s === 'connecting') attempts++; });
    await new Promise(r => setTimeout(r, 500));
    expect(attempts).toBe(0);
  });

  it('refuses a runner that says it is another machine', async () => {
    runner = await startTestRunner('pc', { machineName: 'mac' });
    const l = connect(runner);
    await waitUntil(() => l.state === 'incompatible');
    expect(l.detail).toContain('"mac"');
  });

  it('drops a runner that stops answering pings, and connects again', async () => {
    // A stand-in runner that says hello but never answers a ping: the socket stays open, so only the heartbeat notices.
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, autoPong: false });
    let connections = 0;
    wss.on('connection', ws => {
      connections++;
      ws.on('message', raw => {
        const m = JSON.parse(raw.toString()) as { id: string; op: string };
        if (m.op === 'hello') ws.send(JSON.stringify({ t: 'reply', id: m.id, ok: true, result: { machine: 'pc', protocolVersion: PROTOCOL_VERSION, runnerVersion: '0.0.0-test' } }));
      });
    });
    await new Promise(resolve => wss.once('listening', resolve));
    try {
      const l = new MachineLink({ name: 'pc', url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`, token: RUNNER_TOKEN, protocolVersion: PROTOCOL_VERSION, ...FAST_LINK, heartbeatMs: 100 });
      link = l;
      const states: string[] = [];
      l.on('state', s => states.push(s));
      l.start();
      await waitUntil(() => states.includes('offline') && connections >= 2, 5000);
    } finally {
      await link?.stop();
      link = null;
      for (const c of wss.clients) c.terminate();
      await new Promise(resolve => wss.close(resolve));
    }
  });

  it('stays online when its own event loop stalls right after a ping (a busy or suspended coordinator, not a dead runner)', async () => {
    runner = await startTestRunner('pc');
    const l = connect(runner);
    await waitUntil(() => l.state === 'online');
    const states: string[] = [];
    l.on('state', s => states.push(s));
    // Blocks the event loop for longer than a heartbeat just after the link's next ping, before its pong can be read.
    const ping = WebSocket.prototype.ping;
    let stalls = 2;
    WebSocket.prototype.ping = function (this: WebSocket, ...args: Parameters<WebSocket['ping']>) {
      ping.apply(this, args);
      if (stalls-- > 0) { const end = Date.now() + FAST_LINK.heartbeatMs * 1.5; while (Date.now() < end) { /* busy */ } }
    };
    try {
      await waitUntil(() => stalls < 0, 10_000);
      await new Promise(r => setTimeout(r, FAST_LINK.heartbeatMs * 3));
    } finally {
      WebSocket.prototype.ping = ping;
    }
    expect(states).toEqual([]);
    expect(await l.request<ProcInfo[]>({ op: 'list' })).toEqual([]);
  });
});
