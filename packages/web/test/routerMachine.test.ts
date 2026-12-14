import { describe, expect, it } from 'vitest';
import type { MachineStatus, UsageInfo } from '@switchboard/protocol';
import { limitedNow, placementNote } from '../src/routerMachine.ts';

const machine = (name: string, o: Partial<MachineStatus> = {}): MachineStatus => ({
  name, state: 'online', detail: null, hostname: null, os: null, runnerVersion: null, claudeVersion: null, projects: [], projectDetails: [],
  busy: 0, routerCapable: true, lastSeen: null, stats: null, ...o,
});
const limit = (m: string, status: string): UsageInfo => ({ machine: m, readAt: null, limits: [{ limit: 'five_hour', label: 'Session (5hr)', percent: 100, resetsAt: null, status }] });

describe('placementNote', () => {
  it('says routers start on the default when it is usable', () => {
    expect(placementNote([machine('mac'), machine('pc')], [], 'pc')).toBe('Routers start on the pc.');
  });

  it('says why they are elsewhere, and that they go back', () => {
    expect(placementNote([machine('mac'), machine('pc', { state: 'offline' })], [], 'pc')).toBe('Routers start on the mac for now: the pc is offline. They go back to the pc when it is usable.');
    expect(placementNote([machine('mac'), machine('pc', { state: 'needs_login' })], [], 'pc')).toContain('Claude is signed out on the pc');
    expect(placementNote([machine('mac'), machine('pc')], [limit('pc', 'rejected')], 'pc')).toContain('the pc is at its usage limit');
  });

  it('with no default, the first usable machine', () => {
    expect(placementNote([machine('mac'), machine('pc')], [], null)).toBe('Routers start on the mac.');
  });

  it('says when nothing can host a router', () => {
    expect(placementNote([machine('mac', { routerCapable: false })], [], null)).toBe('No machine here can host a router yet.');
    expect(placementNote([machine('mac', { state: 'offline' })], [], 'mac')).toBe('Routers cannot start: no machine that can host one is online.');
  });
});

describe('limitedNow', () => {
  it('counts only a rejected session or weekly window', () => {
    expect(limitedNow('pc', [limit('pc', 'rejected')])).toBe(true);
    expect(limitedNow('pc', [limit('pc', 'allowed')])).toBe(false);
    expect(limitedNow('mac', [limit('pc', 'rejected')])).toBe(false);
  });
});
