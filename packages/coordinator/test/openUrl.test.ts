import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApi } from '../src/api/server.ts';
import { clientIp, machineForClient, normalizeIp, parseWhoisNode, type OpenUrlDeps, type TailnetNode } from '../src/machines/openUrl.ts';
import { startCoordinator, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, type TestRunner } from './runners.ts';

const PC_V4 = '100.64.0.2';
const PC_V6 = 'fd7a:115c:a1e0::2';
const HUB_V4 = '100.64.0.1';
const PC: TailnetNode = { addresses: [PC_V4, PC_V6], names: ['pc.tail1234.ts.net', 'pc'] };
const HUB: TailnetNode = { addresses: [HUB_V4, 'fd7a:115c:a1e0::1'], names: ['hub.tail1234.ts.net', 'hub'] };

function deps(over: Partial<OpenUrlDeps> = {}): OpenUrlDeps {
  const nodes: Record<string, TailnetNode> = { [PC_V4]: PC, [PC_V6]: PC, [HUB_V4]: HUB, 'fd7a:115c:a1e0::1': HUB };
  return {
    whois: async ip => nodes[ip] ?? null,
    resolve: async host => (host === 'pc.tail1234.ts.net' ? [PC_V4] : []),
    ownAddresses: () => ['127.0.0.1', HUB_V4, '192.168.1.5'],
    ...over,
  };
}

describe('clientIp', () => {
  it('takes the last X-Forwarded-For entry (the one tailscale serve added)', () => {
    expect(clientIp(PC_V4, '127.0.0.1')).toBe(PC_V4);
    expect(clientIp(`1.2.3.4, ${PC_V4}`, '127.0.0.1')).toBe(PC_V4);
    expect(clientIp([PC_V6], '127.0.0.1')).toBe(PC_V6);
  });
  it('falls back to the socket address, and is null for junk', () => {
    expect(clientIp(undefined, '::ffff:127.0.0.1')).toBe('127.0.0.1');
    expect(clientIp('not-an-ip', '127.0.0.1')).toBeNull();
    expect(clientIp(undefined, undefined)).toBeNull();
  });
  it('normalises mapped, bracketed and zoned addresses', () => {
    expect(normalizeIp('::ffff:100.64.0.2')).toBe(PC_V4);
    expect(normalizeIp('[FD7A:115C:A1E0::2]')).toBe(PC_V6);
    expect(normalizeIp('fe80::1%eth0')).toBe('fe80::1');
  });
});

describe('parseWhoisNode', () => {
  it('reads the addresses and names', () => {
    const json = JSON.stringify({ Node: { Name: 'pc.tail1234.ts.net.', ComputedName: 'PC', Addresses: ['100.64.0.2/32', 'fd7a:115c:a1e0::2/128'] }, UserProfile: {} });
    expect(parseWhoisNode(json)).toEqual({ addresses: [PC_V4, PC_V6], names: ['pc.tail1234.ts.net', 'pc'] });
  });
  it('is null for junk', () => {
    expect(parseWhoisNode('nope')).toBeNull();
    expect(parseWhoisNode('{}')).toBeNull();
  });
});

describe('machineForClient', () => {
  const machines = { mac: { url: 'ws://127.0.0.1:7710' }, pc: { url: `ws://${PC_V4}:7710` } };

  it('finds the runner on the browser\'s node by IPv4 or IPv6', async () => {
    expect(await machineForClient(PC_V4, machines, deps())).toBe('pc');
    expect(await machineForClient(PC_V6, machines, deps())).toBe('pc');
  });
  it('finds the hub\'s own runner (127.0.0.1) when the browser is on the hub', async () => {
    expect(await machineForClient(HUB_V4, machines, deps())).toBe('mac');
    expect(await machineForClient('127.0.0.1', machines, deps())).toBe('mac');
  });
  it('matches a runner URL by MagicDNS name, short name or what it resolves to', async () => {
    expect(await machineForClient(PC_V6, { pc: { url: 'ws://pc.tail1234.ts.net:7710' } }, deps())).toBe('pc');
    expect(await machineForClient(PC_V6, { pc: { url: 'ws://pc:7710' } }, deps())).toBe('pc');
    expect(await machineForClient(PC_V4, { pc: { url: 'ws://pc.tail1234.ts.net:7710' } }, deps({ whois: async () => null }))).toBe('pc');
  });
  it('is null for a browser on no Switchboard machine (a phone), never another machine', async () => {
    expect(await machineForClient('100.64.0.9', machines, deps())).toBeNull();
    expect(await machineForClient(PC_V4, { mac: machines.mac }, deps())).toBeNull();
    expect(await machineForClient(HUB_V4, { pc: machines.pc }, deps())).toBeNull();
  });
});

describe('POST /api/open-url', () => {
  let pc: TestRunner | null = null;
  let coordinator: TestCoordinator | null = null;
  let app: FastifyInstance | null = null;
  afterEach(async () => {
    await app?.close();
    await coordinator?.close();
    await pc?.stop();
    app = coordinator = pc = null;
  });

  async function setup(opened: string[] | null) {
    pc = await startTestRunner('pc', opened ? { openUrl: async url => { opened.push(url); return {}; } } : {});
    // The test runner listens on 127.0.0.1, so it is the hub's own runner: the browser at PC_V4 is on the hub.
    coordinator = await startCoordinator([pc], { openUrlDeps: deps({ ownAddresses: () => [PC_V4] }) });
    app = await buildApi(coordinator, { allowedLogins: ['user@example.com'], vapidPublicKey: null });
  }

  const post = (payload: object, headers: Record<string, string> = {}) =>
    app!.inject({ method: 'POST', url: '/api/open-url', payload, headers: { 'tailscale-user-login': 'user@example.com', ...headers } });

  it('opens the address on the runner of the browser\'s machine', async () => {
    const opened: string[] = [];
    await setup(opened);
    const res = await post({ url: 'https://example.com/a?b=1' }, { 'x-forwarded-for': PC_V4 });
    expect([res.statusCode, res.json()]).toEqual([200, { machine: 'pc' }]);
    expect(opened).toEqual(['https://example.com/a?b=1']);
  });

  it('needs the tailnet login like every other route', async () => {
    const opened: string[] = [];
    await setup(opened);
    const res = await app!.inject({ method: 'POST', url: '/api/open-url', payload: { url: 'https://example.com/' }, headers: { 'x-forwarded-for': PC_V4 } });
    expect(res.statusCode).toBe(401);
    expect(opened).toEqual([]);
  });

  it('refuses other schemes and junk', async () => {
    const opened: string[] = [];
    await setup(opened);
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'https://example.com/a b', 'https://example.com/"x']) {
      expect((await post({ url }, { 'x-forwarded-for': PC_V4 })).statusCode).toBe(400);
    }
    expect(opened).toEqual([]);
  });

  it('fails (so the app opens the link itself) for a browser on no machine, or a runner without open-url', async () => {
    const opened: string[] = [];
    await setup(opened);
    const phone = await post({ url: 'https://example.com/' }, { 'x-forwarded-for': '100.64.0.9' });
    expect(phone.statusCode).toBe(404);
    await app!.close(); await coordinator!.close(); await pc!.stop();
    await setup(null);
    const old = await post({ url: 'https://example.com/' }, { 'x-forwarded-for': PC_V4 });
    expect(old.statusCode).toBe(409);
    expect(opened).toEqual([]);
  });
});
