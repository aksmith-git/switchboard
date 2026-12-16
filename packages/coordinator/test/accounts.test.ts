import { afterEach, describe, expect, it } from 'vitest';
import { startCoordinator, TEST_LOGIN, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

const runners: TestRunner[] = [];
const coordinators: TestCoordinator[] = [];
afterEach(async () => {
  for (const c of coordinators.splice(0)) await c.close();
  for (const r of runners.splice(0)) await r.stop();
});

const post = (c: TestCoordinator, path: string, body: unknown = {}) =>
  fetch(`${c.apiUrl}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'tailscale-user-login': TEST_LOGIN, 'x-switchboard-client': 'web' }, body: JSON.stringify(body) });

describe('Claude accounts per machine', () => {
  it('shows each machine\'s account in its status, and that the runner can manage it', async () => {
    const mac = await startTestRunner('mac', { account: { signedInAs: 'me@example.com', token: true } });
    const pc = await startTestRunner('pc');
    runners.push(mac, pc);
    const c = await startCoordinator([mac, pc], { api: true });
    coordinators.push(c);
    const a = c.machines.status('mac');
    expect(a.canManageAccount).toBe(true);
    expect(a.account).toMatchObject({ credential: 'token', email: null, tokenOverrides: true, stored: { email: 'me@example.com' } });
    // A runner that does not list the account feature is left alone.
    expect(c.machines.status('pc')).toMatchObject({ canManageAccount: false, account: null });
    const res = await post(c, '/api/machines/pc/account/login');
    expect(res.status).toBe(409);
  });

  it('signs a machine in again: the address, then the code, and the status shows the new account and clears needs_login', async () => {
    const mac = await startTestRunner('mac', { account: { signedInAs: null } });
    runners.push(mac);
    const c = await startCoordinator([mac], { api: true });
    coordinators.push(c);
    await waitUntil(() => c.machines.status('mac').state === 'needs_login');
    const started = await post(c, '/api/machines/mac/account/login', { email: 'team@example.com' });
    expect(started.status).toBe(200);
    expect(await started.json()).toEqual({ url: 'https://claude.example.com/oauth/authorize?code=true&state=fake' });
    const wrong = await post(c, '/api/machines/mac/account/code', { code: 'nope' });
    expect(wrong.status).toBe(409);
    await post(c, '/api/machines/mac/account/login');
    const ok = await post(c, '/api/machines/mac/account/code', { code: 'good#code' });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ name: 'mac', state: 'online', account: { credential: 'login', email: 'team@example.com', plan: 'team' } });
    expect(c.machines.status('mac').state).toBe('online');
    const out = await post(c, '/api/machines/mac/account/logout');
    expect(await out.json()).toMatchObject({ state: 'needs_login', account: { credential: 'none' } });
  });

  it('refuses a code with odd characters and an unknown machine', async () => {
    const mac = await startTestRunner('mac', { account: { signedInAs: null } });
    runners.push(mac);
    const c = await startCoordinator([mac], { api: true });
    coordinators.push(c);
    expect((await post(c, '/api/machines/mac/account/code', { code: 'a b; rm -rf' })).status).toBe(400);
    expect((await post(c, '/api/machines/nope/account/login')).status).toBe(400);
  });
});
