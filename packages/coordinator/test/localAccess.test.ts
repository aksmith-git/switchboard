import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { checkLocal } from '../src/api/auth.ts';
import { buildApi } from '../src/api/server.ts';
import { parseCoordinatorConfig } from '../src/config.ts';
import { startCoordinator, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, type TestRunner } from './runners.ts';

// "access": "local" (a one-computer try-out with no Tailscale): only a browser or script on this computer, talking to
// the coordinator directly, gets in.

const req = (headers: Record<string, string>, remoteAddress = '127.0.0.1') => ({ headers: { host: '127.0.0.1:7700', ...headers }, socket: { remoteAddress } });

describe('checkLocal', () => {
  it('lets in a direct request from this computer, with or without a same-address Origin', () => {
    expect(checkLocal(req({}))).toBe('local');
    expect(checkLocal(req({ origin: 'http://127.0.0.1:7700' }))).toBe('local');
    expect(checkLocal(req({ host: 'localhost:7700', origin: 'http://localhost:7700' }))).toBe('local');
    expect(checkLocal(req({ host: '[::1]:7700' }, '::1'))).toBe('local');
    expect(checkLocal(req({}, '::ffff:127.0.0.1'))).toBe('local');
  });

  it('refuses another machine, whatever the headers say', () => {
    expect(() => checkLocal(req({}, '100.64.0.2'))).toThrow(/this computer only/);
    expect(() => checkLocal(req({}, '192.168.1.20'))).toThrow(/this computer only/);
  });

  it('refuses anything a proxy forwarded: tailscale serve or funnel, a tunnel, a reverse proxy', () => {
    for (const h of ['tailscale-user-login', 'x-forwarded-for', 'x-forwarded-host', 'forwarded', 'x-real-ip']) {
      expect(() => checkLocal(req({ [h]: 'user@example.com' }))).toThrow(/this computer only/);
    }
  });

  it('refuses another host name (DNS rebinding) and a page from another site (Origin)', () => {
    expect(() => checkLocal(req({ host: 'evil.example.com' }))).toThrow();
    expect(() => checkLocal(req({ host: 'hub.tail1234.ts.net' }))).toThrow();
    expect(() => checkLocal({ headers: {}, socket: { remoteAddress: '127.0.0.1' } })).toThrow();
    expect(() => checkLocal(req({ origin: 'https://evil.example.com' }))).toThrow();
    expect(() => checkLocal(req({ origin: 'null' }))).toThrow();
    expect(() => checkLocal(req({ origin: 'http://127.0.0.1:9999' }))).toThrow();
    expect(() => checkLocal(req({ origin: 'http://localhost:7700' }))).toThrow();
  });
});

describe('the local access config', () => {
  const machines = { box: { url: 'ws://127.0.0.1:7710', token: 'b'.repeat(40) } };

  it('needs no logins, but keeps the coordinator and every runner on this computer', () => {
    expect(parseCoordinatorConfig({ access: 'local', machines }).access).toBe('local');
    expect(() => parseCoordinatorConfig({ access: 'local', listen: '0.0.0.0:7700', machines })).toThrow(/127\.0\.0\.1/);
    expect(() => parseCoordinatorConfig({ access: 'local', listen: '100.64.0.1:7700', machines })).toThrow(/127\.0\.0\.1/);
    expect(() => parseCoordinatorConfig({ access: 'local', machines: { ...machines, pc: { url: 'ws://100.64.0.2:7710', token: 'p'.repeat(40) } } }))
      .toThrow(/machines\.pc/);
  });

  it('still needs a login in tailnet mode, the default', () => {
    expect(parseCoordinatorConfig({ allowedLogins: ['user@example.com'], machines }).access).toBe('tailnet');
    expect(() => parseCoordinatorConfig({ machines })).toThrow(/allowedLogins/);
    expect(() => parseCoordinatorConfig({ access: 'open', allowedLogins: ['user@example.com'], machines })).toThrow();
  });
});

describe('the API in local mode', () => {
  let runner: TestRunner | null = null;
  let coordinator: TestCoordinator | null = null;
  let app: FastifyInstance | null = null;
  afterEach(async () => {
    await app?.close();
    await coordinator?.close();
    await runner?.stop();
    app = null; coordinator = null; runner = null;
  });

  it('answers this computer and refuses tailscale serve, other sites and other host names; /mcp keeps its own token check', async () => {
    runner = await startTestRunner('pc');
    coordinator = await startCoordinator([runner]);
    app = await buildApi(coordinator, { allowedLogins: [], access: 'local', vapidPublicKey: null });
    const get = (headers: Record<string, string>) => app!.inject({ method: 'GET', url: '/api/threads', headers: { host: '127.0.0.1:7700', ...headers } });
    expect((await get({})).statusCode).toBe(200);
    expect((await get({ 'tailscale-user-login': 'user@example.com' })).statusCode).toBe(403);
    expect((await get({ origin: 'https://evil.example.com' })).statusCode).toBe(403);
    expect((await get({ host: 'evil.example.com' })).statusCode).toBe(403);
    const post = await app.inject({ method: 'POST', url: '/api/threads', headers: { host: '127.0.0.1:7700', origin: 'https://evil.example.com' }, payload: { title: 'x' } });
    expect(post.statusCode).toBe(403);
    expect(coordinator.store.listThreads()).toHaveLength(0);
    // The MCP servers are not opened up: without a session token they still refuse.
    const mcp = await app.inject({ method: 'POST', url: '/mcp', headers: { host: '127.0.0.1:7700' }, payload: {} });
    expect(mcp.statusCode).toBeGreaterThanOrEqual(400);
  });

  it('in tailnet mode still refuses a direct request with no login', async () => {
    runner = await startTestRunner('pc');
    coordinator = await startCoordinator([runner]);
    app = await buildApi(coordinator, { allowedLogins: ['user@example.com'], vapidPublicKey: null });
    expect((await app.inject({ method: 'GET', url: '/api/threads', headers: { host: '127.0.0.1:7700' } })).statusCode).toBe(401);
  });
});
