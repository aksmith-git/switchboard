import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountService, loginUrl, parseStatus } from '../src/account.ts';
import { FAKE_CLAUDE } from './fake.ts';

const dirs: string[] = [];
const services: AccountService[] = [];
afterEach(() => { for (const s of services.splice(0)) s.loginCancel(); });

function setup(o: { token?: boolean; signedInAs?: string | null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sb-account-'));
  dirs.push(dir);
  const authFile = join(dir, 'auth.json');
  if (o.signedInAs) writeFileSync(authFile, JSON.stringify({ email: o.signedInAs, orgName: 'Old Org', subscriptionType: 'max', planTier: 'max_5x' }));
  const env: NodeJS.ProcessEnv = { ...process.env, FAKE_CLAUDE_AUTH_FILE: authFile, FAKE_CLAUDE_LOGIN_EMAIL: 'team@example.com' };
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  if (o.token) env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token';
  const stateFile = join(dir, 'account.json');
  let changed = 0;
  const service = new AccountService({
    locator: { get: async () => ({ path: process.execPath, version: '9.9.9', prefixArgs: [FAKE_CLAUDE] }) },
    env, stateFile, platform: process.platform, onChange: () => { changed++; }, urlTimeoutMs: 5000, codeTimeoutMs: 5000,
  });
  services.push(service);
  return { service, env, stateFile, authFile, changed: () => changed };
}

describe('parseStatus and loginUrl', () => {
  it('reads the account fields from claude auth status, and refuses other text', () => {
    expect(parseStatus('{"loggedIn":true,"email":"a@example.com","orgName":"Org","subscriptionType":"team","planTier":"team","apiProvider":"firstParty"}'))
      .toEqual({ loggedIn: true, email: 'a@example.com', orgName: 'Org', plan: 'team', planTier: 'team', apiProvider: 'firstParty' });
    expect(parseStatus('Not logged in')).toBeNull();
    expect(parseStatus(undefined)).toBeNull();
  });

  it('finds the sign-in address after the words around it', () => {
    expect(loginUrl("Opening browser to sign in…\nIf the browser didn't open, visit: https://claude.example.com/oauth/authorize?code=true&state=abc\nPaste code here > "))
      .toBe('https://claude.example.com/oauth/authorize?code=true&state=abc');
    expect(loginUrl('Opening browser')).toBeNull();
  });
});

describe('AccountService', () => {
  it('reads the signed-in account', async () => {
    const { service } = setup({ signedInAs: 'me@example.com' });
    expect(await service.status()).toMatchObject({ credential: 'login', loggedIn: true, email: 'me@example.com', orgName: 'Old Org', plan: 'max', planTier: 'max_5x', tokenOverrides: false, stored: null });
  });

  it('says signed out when there is no sign-in', async () => {
    const { service } = setup();
    expect(await service.status()).toMatchObject({ credential: 'none', loggedIn: false, email: null });
  });

  it('with the long-lived token in use, says so, names nobody, and shows the stored sign-in it hides', async () => {
    const { service } = setup({ token: true, signedInAs: 'stored@example.com' });
    expect(await service.status()).toEqual({
      credential: 'token', loggedIn: true, email: null, orgName: null, plan: null, planTier: null, apiProvider: 'firstParty', tokenOverrides: true,
      stored: { email: 'stored@example.com', orgName: 'Old Org', plan: 'max', planTier: 'max_5x' },
    });
  });

  it('signs in with the code: the new account shows, and the token stops overriding it (kept in the state file)', async () => {
    const { service, env, stateFile, changed } = setup({ token: true, signedInAs: 'stored@example.com' });
    const { url } = await service.loginStart();
    expect(url).toBe('https://claude.example.com/oauth/authorize?code=true&state=fake');
    const after = await service.loginCode('good#code');
    expect(after).toMatchObject({ credential: 'login', email: 'team@example.com', orgName: 'New Org', plan: 'team', tokenOverrides: false });
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toEqual({ tokenDisabled: true });
    expect(AccountService.tokenDisabled(stateFile)).toBe(true);
    expect(changed()).toBe(1);
  });

  it('keeps the token and the old account when the code is wrong', async () => {
    const { service, env, stateFile } = setup({ token: true, signedInAs: 'stored@example.com' });
    await service.loginStart();
    await expect(service.loginCode('wrong')).rejects.toMatchObject({ code: 'account_error' });
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBe('test-oauth-token');
    expect(existsSync(stateFile)).toBe(false);
    expect((await service.status()).stored?.email).toBe('stored@example.com');
  });

  it('needs a login to be waiting before it takes a code, and a cancelled one is gone', async () => {
    const { service } = setup();
    await expect(service.loginCode('good#code')).rejects.toMatchObject({ code: 'account_error' });
    await service.loginStart();
    service.loginCancel();
    await expect(service.loginCode('good#code')).rejects.toMatchObject({ code: 'account_error' });
  });

  it('signs out, and with a token in use stops using it so the machine shows signed out', async () => {
    const { service, env } = setup({ token: true, signedInAs: 'stored@example.com' });
    expect(await service.logout()).toMatchObject({ credential: 'none', loggedIn: false });
    expect(env.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
  });

  it('never puts the token in the login command environment', async () => {
    const { service } = setup({ token: true });
    // The fake's status would say oauth_token if the token had reached it; a login then a status shows the real account.
    await service.loginStart();
    expect(await service.loginCode('good#code')).toMatchObject({ credential: 'login', email: 'team@example.com' });
  });
});
