import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApi } from '../src/api/server.ts';
import { startCoordinator, TEST_LOGIN, type TestCoordinator } from './coordinator.ts';

const coordinators: TestCoordinator[] = [];
const apps: FastifyInstance[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
  for (const c of coordinators.splice(0)) await c.close();
});

function webDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sb-web-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>Switchboard</title>');
  writeFileSync(join(dir, 'assets', 'index-abc123.js'), 'console.log(1)');
  writeFileSync(join(dir, 'sw.js'), 'self.addEventListener("push", () => {})');
  return dir;
}

async function setup(dir: string | null) {
  const c = await startCoordinator([], { waitOnline: false });
  coordinators.push(c);
  const app = await buildApi(c, { allowedLogins: [TEST_LOGIN], vapidPublicKey: null, webDir: dir });
  apps.push(app);
  const get = (url: string, login: string | null = TEST_LOGIN, accept = 'text/html') =>
    app.inject({ method: 'GET', url, headers: { accept, ...(login ? { 'tailscale-user-login': login, 'x-switchboard-client': 'web' } : {}) } });
  return { get };
}

describe('the web app', () => {
  it('serves the built app, with the page for every app route', async () => {
    const { get } = await setup(webDir());
    for (const url of ['/', '/threads/0b6f3f9e-2a4c-4f1e-9b7d-3c2a1e0f9d8c', '/tasks/0b6f3f9e-2a4c-4f1e-9b7d-3c2a1e0f9d8c', '/usage']) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.body).toContain('<title>Switchboard</title>');
    }
  });

  it('caches hashed assets for good and the service worker never', async () => {
    const { get } = await setup(webDir());
    const asset = await get('/assets/index-abc123.js', TEST_LOGIN, '*/*');
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect((await get('/sw.js', TEST_LOGIN, '*/*')).headers['cache-control']).toBe('no-cache');
  });

  it('keeps JSON 404s for the API and missing files, and the login check for the app', async () => {
    const { get } = await setup(webDir());
    const api = await get('/api/nope', TEST_LOGIN, 'application/json');
    expect(api.statusCode).toBe(404);
    expect(api.json()).toEqual({ error: { code: 'not_found', message: 'not found' } });
    expect((await get('/assets/missing.js', TEST_LOGIN, '*/*')).statusCode).toBe(404);
    expect((await get('/', null)).statusCode).toBe(401);
  });

  it('serves no page when there is no web build', async () => {
    const { get } = await setup(null);
    expect((await get('/')).statusCode).toBe(404);
  });
});
