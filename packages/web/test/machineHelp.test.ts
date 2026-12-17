import { describe, expect, it } from 'vitest';
import type { MachineState, MachineStatus } from '@switchboard/protocol';
import { helpOs, machineHelp, needsHelp, type MachineHelp } from '../src/machineHelp.ts';

const NOW = Date.parse('2026-01-10T12:00:00Z');

const machine = (over: Partial<MachineStatus> = {}): MachineStatus => ({
  name: 'pc', state: 'offline', detail: null, hostname: 'pc-host', os: 'win32', runnerVersion: '0.9.0', claudeVersion: '2.1.0',
  projects: ['app'], projectDetails: [{ name: 'app', path: '/home/someone/private-project', root: null }], busy: 0,
  routerCapable: true, lastSeen: '2026-01-10T11:40:00Z', stats: null, ...over,
});

const text = (h: MachineHelp): string => JSON.stringify(h);
const commands = (h: MachineHelp): string[] => h.steps.flatMap(s => s.commands.map(c => c.command));

describe('which machines get help', () => {
  it('every state but online, and every machine while the app cannot reach the hub', () => {
    const states: MachineState[] = ['connecting', 'offline', 'needs_login', 'incompatible', 'unauthorized'];
    for (const state of states) expect(needsHelp({ state }, true)).toBe(true);
    expect(needsHelp({ state: 'online' }, true)).toBe(false);
    expect(needsHelp({ state: 'online' }, false)).toBe(true);
    expect(machineHelp(machine({ state: 'online' }), NOW)).toBeNull();
  });
});

describe('an offline machine', () => {
  it('claims no cause, says when it was last heard from, and lists what to check', () => {
    const h = machineHelp(machine(), NOW)!;
    expect(h.cause).toBeNull();
    expect(h.meaning).toMatch(/cause is not known/);
    expect(h.known).toContainEqual({ label: 'Last heard from', value: '20 min ago' });
    expect(h.known).toContainEqual({ label: 'System', value: 'Windows' });
    expect(h.checks.join(' ')).toMatch(/awake/);
    expect(h.checks.join(' ')).toMatch(/Tailscale/);
  });

  it('gives the commands for its own OS only', () => {
    const win = machineHelp(machine(), NOW)!;
    const oses = new Set(win.steps.flatMap(s => s.commands.map(c => c.os)).filter(Boolean));
    expect([...oses]).toEqual(['windows']);
    expect(commands(win)).toContain('npm run setup -- service install');
    expect(commands(win)).toContain('npm run setup -- doctor');
    const mac = machineHelp(machine({ os: 'darwin' }), NOW)!;
    expect(commands(mac)).toContain('tail -n 30 ~/Library/Logs/Switchboard/runner.log');
  });

  it('gives every OS when the hub never learned which it runs', () => {
    const h = machineHelp(machine({ os: null, lastSeen: null, runnerVersion: null }), NOW)!;
    const oses = new Set(h.steps.flatMap(s => s.commands.map(c => c.os)).filter(Boolean));
    expect([...oses].sort()).toEqual(['linux', 'mac', 'windows']);
    expect(h.known).toContainEqual({ label: 'Last heard from', value: 'Not since the hub last started' });
    expect(h.known.map(k => k.label)).not.toContain('System');
  });
});

describe('the other states', () => {
  it('needs login: points at the sign-in in the app when the runner can do it', () => {
    const h = machineHelp(machine({ state: 'needs_login', detail: 'Claude Code is not signed in on this machine', canManageAccount: true }), NOW)!;
    expect(h.title).toMatch(/signed out/);
    expect(h.cause).toBe('Claude Code is not signed in on this machine');
    expect(h.steps[0].text).toMatch(/Settings → Claude accounts/);
    const old = machineHelp(machine({ state: 'needs_login', canManageAccount: false }), NOW)!;
    expect(old.steps.map(s => s.text).join(' ')).not.toMatch(/Claude accounts/);
    expect(commands(old)).toEqual(['claude']);
  });

  it('incompatible: an update for a version mismatch, a config fix for a runner with another name', () => {
    const v = machineHelp(machine({ state: 'incompatible', detail: 'update the pc runner: protocol 3, hub wants 4' }), NOW)!;
    expect(v.title).toBe('The runner needs an update');
    expect(v.cause).toBe('update the pc runner: protocol 3, hub wants 4');
    expect(commands(v)).toEqual(['git pull', 'npm run setup', 'npm run setup -- service install']);
    const n = machineHelp(machine({ state: 'incompatible', detail: 'the runner at ws://100.64.0.2:7710 says it is "mac", not "pc"' }), NOW)!;
    expect(n.title).toBe('A different runner answered');
    expect(n.checks.join(' ')).toMatch(/coordinator\.json/);
    expect(n.known[0]).toEqual({ label: 'State', value: 'Another machine answered' });
    expect(v.known[0]).toEqual({ label: 'State', value: 'Needs an update' });
  });

  it('unauthorized: token and allowedCaller, without showing a token', () => {
    const h = machineHelp(machine({ state: 'unauthorized', detail: 'the pc runner refused the coordinator (HTTP 401): check its token and allowedCaller' }), NOW)!;
    expect(h.checks.join(' ')).toMatch(/token/);
    expect(h.checks.join(' ')).toMatch(/allowedCaller/);
  });

  it('connecting: says it is usually brief and gives the offline steps', () => {
    const h = machineHelp(machine({ state: 'connecting' }), NOW)!;
    expect(h.meaning).toMatch(/few seconds/);
    expect(h.cause).toBeNull();
    expect(commands(h)).toContain('npm run setup -- doctor');
  });

  it('while the app cannot reach the hub: about that link, the state marked as last known', () => {
    const h = machineHelp(machine({ state: 'online' }), NOW, false)!;
    expect(h.title).toBe('Switchboard cannot reach the hub');
    expect(h.cause).toBeNull();
    expect(h.known[0]).toEqual({ label: 'Last known state', value: 'Online' });
  });
});

describe('what the help never shows', () => {
  it('no project folders, hostnames or tokens, in any state', () => {
    const states: MachineState[] = ['connecting', 'offline', 'needs_login', 'incompatible', 'unauthorized'];
    for (const state of states) {
      for (const appOnline of [true, false]) {
        const h = text(machineHelp(machine({ state, os: null }), NOW, appOnline)!);
        expect(h).not.toContain('private-project');
        expect(h).not.toContain('/home/');
        expect(h).not.toContain('pc-host');
      }
    }
  });
});

describe('helpOs', () => {
  it('maps the runner platform, and anything else to unknown', () => {
    expect(helpOs('darwin')).toBe('mac');
    expect(helpOs('linux')).toBe('linux');
    expect(helpOs('win32')).toBe('windows');
    expect(helpOs('freebsd')).toBeNull();
    expect(helpOs(null)).toBeNull();
  });
});
