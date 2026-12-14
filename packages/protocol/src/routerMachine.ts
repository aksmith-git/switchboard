// Where a thread's router runs: the user's default machine while it is usable, otherwise the first machine that is.
// One rule for the coordinator (router/service.ts) and the app (Settings shows where routers start now).

/** Why a machine cannot host a router now. */
export type RouterSkip = 'not_capable' | 'offline' | 'signed_out' | 'limit';

export interface RouterCandidate {
  name: string;
  /** Its runner has a router folder (routerDir). */
  routerCapable: boolean;
  online: boolean;
  /** Connected, but Claude is signed out there. */
  needsLogin: boolean;
  /** Its Claude account is at a usage limit now (a reading says rejected and the reset has not passed). */
  limited: boolean;
}

export const routerSkip = (c: RouterCandidate): RouterSkip | null =>
  !c.routerCapable ? 'not_capable' : !c.online ? 'offline' : c.needsLogin ? 'signed_out' : c.limited ? 'limit' : null;

export interface RouterPick {
  /** Where a router starts now; null when no machine that can host one is even online. */
  machine: string | null;
  /** The default (null: none chosen). */
  preferred: string | null;
  /** Why the default was not picked (null: it was, or there is none). */
  why: RouterSkip | null;
  /** The pick is fully usable (false: nothing is, and this is the best effort: it will fail visibly). */
  usable: boolean;
}

/**
 * The default machine when it is usable; else the first usable machine; else (nothing usable) the default if it is
 * online, else any online router-capable machine, so the user sees why the router does not answer.
 */
export function pickRouterMachine(candidates: readonly RouterCandidate[], preferred: string | null): RouterPick {
  const pref = preferred ? candidates.find(c => c.name === preferred) : undefined;
  const why = pref ? routerSkip(pref) : null;
  if (pref && why === null) return { machine: pref.name, preferred, why: null, usable: true };
  const usable = candidates.find(c => routerSkip(c) === null);
  if (usable) return { machine: usable.name, preferred, why, usable: true };
  const online = (pref && pref.online && pref.routerCapable ? pref : null) ?? candidates.find(c => c.online && c.routerCapable);
  return { machine: online?.name ?? null, preferred, why, usable: false };
}

/** "the pc is offline", "Claude is signed out on the pc", "the pc is at its usage limit". */
export function skipText(machine: string, why: RouterSkip): string {
  switch (why) {
    case 'offline': return `the ${machine} is offline`;
    case 'signed_out': return `Claude is signed out on the ${machine}`;
    case 'limit': return `the ${machine} is at its usage limit`;
    case 'not_capable': return `the ${machine} cannot host a router`;
  }
}
