import type { AccountInfo, MachineStatus } from '@switchboard/protocol';

// What the Claude accounts section says about each machine (Settings → Claude accounts). Pure (accounts.test.ts).

const PLAN_NAMES: Record<string, string> = {
  max_5x: 'Max 5x', max_20x: 'Max 20x', max: 'Max', pro: 'Pro', team: 'Team', enterprise: 'Enterprise', free: 'Free',
};

/** "Max 5x", "Team"… from Claude's planTier or subscriptionType; null when neither is known. */
export function planLabel(a: Pick<AccountInfo, 'plan' | 'planTier'> | null | undefined): string | null {
  if (!a) return null;
  const raw = a.planTier ?? a.plan;
  if (!raw) return null;
  return PLAN_NAMES[raw] ?? PLAN_NAMES[a.plan ?? ''] ?? raw;
}

export interface AccountView {
  /** The headline: the account's email, or what is in use instead. */
  title: string;
  /** Organisation and plan, or an explanation. */
  detail: string | null;
  /** A second line when the sign-in Claude stores is not the one in use. */
  stored: string | null;
  tone: 'ok' | 'warn' | 'danger' | 'muted';
  /** Sign in is the main button (nothing is signed in, or the runner cannot say). */
  needsSignIn: boolean;
  /** The runner could bill something other than a Claude subscription. */
  notSubscription: boolean;
}

const orgPlan = (org: string | null, plan: string | null) => [org, plan].filter(Boolean).join(' · ') || null;

/** How one machine's account reads. A machine whose runner does not report one (older code) says so. */
export function accountView(m: Pick<MachineStatus, 'account' | 'canManageAccount' | 'state'>): AccountView {
  const a = m.account;
  const base = { stored: null, notSubscription: false };
  if (!a) {
    return { ...base, title: 'Account not shown', tone: 'muted', needsSignIn: false,
      detail: m.canManageAccount ? 'Waiting for the machine to say.' : 'Update and restart this machine’s runner to see and change its account here.' };
  }
  const notSubscription = a.apiProvider !== null && a.apiProvider !== 'firstParty';
  if (a.credential === 'token') {
    const s = a.stored;
    return {
      title: 'A saved runner token', tone: 'warn', needsSignIn: false, notSubscription,
      detail: 'Claude on this machine uses a long-lived token set up earlier. It does not say whose account it is, and it takes priority over the sign-in below. Switch account to use a sign-in instead.',
      stored: s ? `Stored sign-in, not used: ${s.email ?? 'unknown'}${orgPlan(s.orgName, planLabel(s)) ? ` · ${orgPlan(s.orgName, planLabel(s))}` : ''}` : 'No stored sign-in.',
    };
  }
  if (a.credential === 'login') {
    return { ...base, notSubscription, title: a.email ?? 'Signed in', tone: notSubscription ? 'warn' : 'ok', needsSignIn: false, detail: orgPlan(a.orgName, planLabel(a)) };
  }
  if (a.credential === 'none') return { ...base, notSubscription, title: 'Signed out', tone: 'danger', needsSignIn: true, detail: 'Tasks and the router cannot run here until Claude is signed in.' };
  return { ...base, notSubscription, title: 'Could not tell', tone: 'muted', needsSignIn: true, detail: 'Claude did not answer. It may not be installed on this machine.' };
}

/** What to tell the user after a login code is refused or the sign-in could not start (the coordinator's message, plainly). */
export const cleanAccountError = (message: string): string => message.replace(/^[a-z_]+:\s*/i, '');
