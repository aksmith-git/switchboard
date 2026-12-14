import { pickRouterMachine, routerSkip, skipText, type MachineStatus, type RouterCandidate, type UsageInfo } from '@switchboard/protocol';

// Where routers start now, for Settings' "Default router machine" row. The rule is the coordinator's (protocol
// routerMachine.ts); the app only supplies what it knows of each machine. Pure (routerMachine.test.ts).

/** A machine's Claude account is at the session or weekly limit now (the coordinator already marks passed resets). */
export function limitedNow(machine: string, usage: readonly UsageInfo[]): boolean {
  const u = usage.find(x => x.machine === machine);
  return !!u?.limits.some(l => (l.limit === 'five_hour' || l.limit === 'seven_day') && l.status === 'rejected');
}

export function candidates(machines: readonly MachineStatus[], usage: readonly UsageInfo[]): RouterCandidate[] {
  return machines.map(m => ({
    name: m.name, routerCapable: m.routerCapable, online: m.state === 'online' || m.state === 'needs_login',
    needsLogin: m.state === 'needs_login', limited: limitedNow(m.name, usage),
  }));
}

/** One line under the setting: where routers start now, and why that is not the default when it is not. */
export function placementNote(machines: readonly MachineStatus[], usage: readonly UsageInfo[], preferred: string | null): string {
  const cands = candidates(machines, usage);
  if (!cands.some(c => c.routerCapable)) return 'No machine here can host a router yet.';
  const pick = pickRouterMachine(cands, preferred);
  if (!pick.machine) return 'Routers cannot start: no machine that can host one is online.';
  if (preferred && pick.machine !== preferred) {
    const why = pick.why ?? (cands.find(c => c.name === preferred) ? routerSkip(cands.find(c => c.name === preferred)!) : null);
    return `Routers start on the ${pick.machine} for now${why ? `: ${skipText(preferred, why)}` : ''}. They go back to the ${preferred} when it is usable.`;
  }
  return `Routers start on the ${pick.machine}${pick.usable ? '' : ', but it is not usable now'}.`;
}
