import { describe, expect, it } from 'vitest';
import type { AccountInfo } from '@switchboard/protocol';
import { accountView, cleanAccountError, planLabel } from '../src/accounts.ts';

const info = (o: Partial<AccountInfo>): AccountInfo => ({
  credential: 'login', loggedIn: true, email: 'me@example.com', orgName: 'Example Org', plan: 'max', planTier: 'max_5x', apiProvider: 'firstParty',
  tokenOverrides: false, stored: null, ...o,
});

describe('planLabel', () => {
  it('names the plan from the tier, else the subscription type, else shows it as it is', () => {
    expect(planLabel({ plan: 'max', planTier: 'max_5x' })).toBe('Max 5x');
    expect(planLabel({ plan: 'team', planTier: null })).toBe('Team');
    expect(planLabel({ plan: 'team', planTier: 'default_claude_team' })).toBe('Team');
    expect(planLabel({ plan: null, planTier: null })).toBeNull();
    expect(planLabel(null)).toBeNull();
  });
});

describe('accountView', () => {
  it('shows the signed-in account with its organisation and plan', () => {
    expect(accountView({ account: info({}), canManageAccount: true, state: 'online' })).toMatchObject({
      title: 'me@example.com', detail: 'Example Org · Max 5x', tone: 'ok', needsSignIn: false, notSubscription: false,
    });
  });

  it('says a long-lived token is in use, that it names nobody, and what sign-in is stored behind it', () => {
    const v = accountView({
      account: info({ credential: 'token', email: null, orgName: null, plan: null, planTier: null, tokenOverrides: true, stored: { email: 'stored@example.com', orgName: 'Stored Org', plan: 'max', planTier: 'max_5x' } }),
      canManageAccount: true, state: 'online',
    });
    expect(v.title).toBe('A saved runner token');
    expect(v.tone).toBe('warn');
    expect(v.stored).toBe('Stored sign-in, not used: stored@example.com · Stored Org · Max 5x');
  });

  it('says signed out and offers to sign in', () => {
    expect(accountView({ account: info({ credential: 'none', loggedIn: false, email: null }), canManageAccount: true, state: 'needs_login' }))
      .toMatchObject({ title: 'Signed out', tone: 'danger', needsSignIn: true });
  });

  it('warns when Claude would not bill a subscription', () => {
    expect(accountView({ account: info({ apiProvider: 'bedrock' }), canManageAccount: true, state: 'online' }).notSubscription).toBe(true);
  });

  it('asks for an update when the runner cannot report an account', () => {
    expect(accountView({ account: null, canManageAccount: false, state: 'online' }).detail).toContain('Update and restart');
  });
});

describe('cleanAccountError', () => {
  it('drops a leading error code', () => {
    expect(cleanAccountError('conflict: Claude did not accept the code. Start again.')).toBe('Claude did not accept the code. Start again.');
    expect(cleanAccountError('Plain text')).toBe('Plain text');
  });
});
