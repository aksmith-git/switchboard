import { describe, expect, it } from 'vitest';
import { parseCoordinatorConfig } from '../../coordinator/src/config.ts';
import { parseRunnerConfig } from '../../runner/src/config.ts';
import {
  coordinatorPort, DEFAULT_PORTS, hubConfigs, LOCAL_VAPID_SUBJECT, localConfigs, machineRunnerConfig, tailnetConfigs, parseJoinInfo, parseProjectRoots, parseProjects, tailnetPeer, tailnetSelf, withMachine,
  type HubInput, type MachineInput,
} from '../src/configs.ts';

const hub: HubInput = {
  owner: 'Sam',
  logins: ['sam@example.com'],
  name: 'hub',
  hubHost: 'hub',
  serveUrl: 'https://hub.tail1234.ts.net',
  home: '/Users/sam',
  token: 'h'.repeat(43),
  vapid: { publicKey: 'BPUB', privateKey: 'PRIV' },
  projects: { scratch: '/Users/sam/code/scratch' },
  projectRoots: [],
};

const laptop: MachineInput = {
  name: 'laptop',
  address: '100.64.0.2',
  token: 'l'.repeat(43),
  hubHost: 'hub',
  projects: { switchboard: 'C:\\code\\switchboard' },
  projectRoots: [{ path: 'C:\\code', tag: 'code' }],
  logFile: 'C:\\Users\\sam\\.switchboard\\logs\\runner.log',
};

describe('hubConfigs', () => {
  it('writes a coordinator and a hub runner config that both accept, with matching tokens', () => {
    const { coordinator, runner } = hubConfigs(hub);
    const co = parseCoordinatorConfig(coordinator);
    const r = parseRunnerConfig(runner);
    expect(co.machines).toEqual({ hub: { url: 'ws://127.0.0.1:7710', token: r.token } });
    expect(co.owner).toEqual({ name: 'Sam' });
    expect(co.listen).toBe('127.0.0.1:7700');
    expect(co.allowedLogins).toEqual(['sam@example.com']);
    expect(co.router.machine).toBe('hub');
    expect(co.vapid).toEqual({ publicKey: 'BPUB', privateKey: 'PRIV', subject: 'https://hub.tail1234.ts.net' });
  });

  it('keeps the hub runner on loopback, hosting routers, with no Keychain token unless asked', () => {
    const r = parseRunnerConfig(hubConfigs(hub).runner);
    expect(r).toMatchObject({
      machine: 'hub', listen: ['127.0.0.1:7710'], allowedCaller: 'hub', allowLocalhost: true, projects: hub.projects,
      routerDir: '/Users/sam/.switchboard/routers', claudeTokenKeychainItem: null, logFile: null,
    });
    expect(parseRunnerConfig(hubConfigs({ ...hub, claudeTokenKeychainItem: 'claude-runner-token' }).runner).claudeTokenKeychainItem)
      .toBe('claude-runner-token');
  });

  it('leaves the owner out when none is given, so Claude is told about "the user"', () => {
    expect(parseCoordinatorConfig(hubConfigs({ ...hub, owner: null }).coordinator).owner).toBeNull();
  });

  it('refuses a bad machine name and an empty login list', () => {
    expect(() => hubConfigs({ ...hub, name: 'My Mac' })).toThrow(/machine name/);
    expect(() => hubConfigs({ ...hub, logins: [] })).toThrow(/login/);
  });
});

describe('machineRunnerConfig and withMachine', () => {
  it('puts a machine runner on its Tailscale address, letting in only the hub', () => {
    const r = parseRunnerConfig(machineRunnerConfig(laptop));
    expect(r).toMatchObject({
      machine: 'laptop', listen: ['100.64.0.2:7710'], allowedCaller: 'hub', allowLocalhost: false,
      projects: laptop.projects, projectRoots: laptop.projectRoots, routerDir: null, logFile: laptop.logFile,
    });
  });

  it('adds any number of machines to the coordinator, refusing a taken name unless replacing', () => {
    let co = hubConfigs(hub).coordinator;
    co = withMachine(co, { name: 'laptop', address: '100.64.0.2', token: laptop.token });
    co = withMachine(co, { name: 'linux-box', address: '100.64.0.3', token: 'x'.repeat(43) });
    const parsed = parseCoordinatorConfig(co);
    expect(Object.keys(parsed.machines)).toEqual(['hub', 'laptop', 'linux-box']);
    expect(parsed.machines.laptop).toEqual({ url: 'ws://100.64.0.2:7710', token: laptop.token });
    expect(() => withMachine(co, { name: 'laptop', address: '100.64.0.9', token: laptop.token })).toThrow(/already/);
    expect(parseCoordinatorConfig(withMachine(co, { name: 'laptop', address: '100.64.0.9', token: laptop.token }, true)).machines.laptop.url)
      .toBe('ws://100.64.0.9:7710');
  });
});

describe('parseProjects', () => {
  it('reads name=folder pairs, keeping = and spaces in the folder', () => {
    expect(parseProjects(['my-app=C:\\code\\My App', 'odd=/a=b'])).toEqual({ 'my-app': 'C:\\code\\My App', odd: '/a=b' });
  });

  it('refuses a bad name, a missing folder and a repeated name', () => {
    expect(() => parseProjects(['My App=C:\\x'])).toThrow(/project name/);
    expect(() => parseProjects(['demo='])).toThrow(/folder/);
    expect(() => parseProjects(['demo=/a', 'demo=/b'])).toThrow(/twice/);
  });
});

describe('parseProjectRoots', () => {
  it('tags each root with its folder name unless a tag is given, numbering clashes', () => {
    expect(parseProjectRoots(['~/code', 'D:\\Work\\Client Projects\\', '/srv/code', '/opt/x=tools'])).toEqual([
      { path: '~/code', tag: 'code' },
      { path: 'D:\\Work\\Client Projects\\', tag: 'client-projects' },
      { path: '/srv/code', tag: 'code-2' },
      { path: '/opt/x', tag: 'tools' },
    ]);
  });

  it('refuses a bad tag and a repeated explicit tag', () => {
    expect(() => parseProjectRoots(['/a=Bad Tag'])).toThrow(/tag/);
    expect(() => parseProjectRoots(['/a=t', '/b=t'])).toThrow(/tag t/);
  });
});

describe('tailnetSelf and tailnetPeer', () => {
  const status = {
    MagicDNSSuffix: 'tail1234.ts.net',
    Self: { UserID: 7, TailscaleIPs: ['100.64.0.1', 'fd7a:115c:a1e0::1'], DNSName: 'hub.tail1234.ts.net.' },
    User: { 7: { LoginName: 'sam@example.com' } },
    Peer: {
      a: { DNSName: 'ipad.tail1234.ts.net.', TailscaleIPs: ['100.64.0.9'] },
      b: { DNSName: 'laptop.tail1234.ts.net.', TailscaleIPs: ['100.64.0.2'] },
    },
  };

  it('finds this machine\'s login, name, address and app address', () => {
    expect(tailnetSelf(status)).toEqual({ login: 'sam@example.com', host: 'hub', address: '100.64.0.1', serveUrl: 'https://hub.tail1234.ts.net' });
  });

  it('finds a peer by its machine name, ignoring case', () => {
    expect(tailnetPeer(status, 'Laptop')).toEqual({ host: 'laptop', address: '100.64.0.2' });
    expect(() => tailnetPeer(status, 'other')).toThrow(/other/);
  });

  it('says so when Tailscale is not up', () => {
    expect(() => tailnetSelf({ Self: { UserID: 1, TailscaleIPs: [], DNSName: '' } })).toThrow(/Tailscale/);
  });
});

describe('parseJoinInfo', () => {
  it('accepts a join file and refuses anything else', () => {
    const info = { name: 'laptop', token: 't'.repeat(43), hubHost: 'hub' };
    expect(parseJoinInfo(info)).toEqual(info);
    expect(() => parseJoinInfo({ ...info, token: 'short' })).toThrow(/join file/);
    expect(() => parseJoinInfo({ ...info, name: 'Laptop!' })).toThrow(/machine name/);
    expect(() => parseJoinInfo(null)).toThrow(/join file/);
  });
});

describe('localConfigs and tailnetConfigs', () => {
  const local = {
    owner: null, name: 'box', dataDir: '/tmp/sb/home', routerDir: '/tmp/sb/home/routers', token: 't'.repeat(43),
    vapid: { publicKey: 'BPUB', privateKey: 'PRIV' }, projects: {}, projectRoots: [{ path: '/tmp/sb/projects', tag: 'projects' }],
    ports: { coordinator: 17700, runner: 17710, lock: 17719 },
  };

  it('writes a one-computer setup: local access, everything on loopback, its own ports and data folder', () => {
    const { coordinator, runner } = localConfigs(local);
    const co = parseCoordinatorConfig(coordinator);
    const r = parseRunnerConfig(runner);
    expect(co).toMatchObject({ access: 'local', listen: '127.0.0.1:17700', allowedLogins: [], dataDir: '/tmp/sb/home', router: { machine: 'box' } });
    expect(co.machines).toEqual({ box: { url: 'ws://127.0.0.1:17710', token: r.token } });
    expect(co.vapid?.subject).toBe(LOCAL_VAPID_SUBJECT);
    expect(r).toMatchObject({ listen: ['127.0.0.1:17710'], allowLocalhost: true, lockPort: 17719, dataDir: '/tmp/sb/home', routerDir: '/tmp/sb/home/routers' });
  });

  it('leaves the defaults out of a default setup', () => {
    const { coordinator, runner } = localConfigs({ ...local, dataDir: null, ports: DEFAULT_PORTS });
    expect(coordinator).not.toHaveProperty('dataDir');
    expect(runner).not.toHaveProperty('dataDir');
    expect(runner).not.toHaveProperty('lockPort');
    expect(coordinator.listen).toBe('127.0.0.1:7700');
    expect(coordinatorPort(coordinator)).toBe(7700);
  });

  it('turns a local setup into a hub, keeping tokens, keys, ports and data, and letting in the hub\'s own login', () => {
    const before = localConfigs(local);
    const self = { login: 'sam@example.com', host: 'hub', serveUrl: 'https://hub.tail1234.ts.net' };
    const { coordinator, runner } = tailnetConfigs(before.coordinator, before.runner, self, ['other@example.com']);
    const co = parseCoordinatorConfig(coordinator);
    const r = parseRunnerConfig(runner);
    expect(co.access).toBe('tailnet');
    expect(co.allowedLogins).toEqual(['sam@example.com', 'other@example.com']);
    expect(co.vapid).toEqual({ publicKey: 'BPUB', privateKey: 'PRIV', subject: 'https://hub.tail1234.ts.net' });
    expect(co.machines).toEqual(before.coordinator.machines);
    expect(co.listen).toBe('127.0.0.1:17700');
    expect(r.allowedCaller).toBe('hub');
    expect(r.token).toBe(before.runner.token);
    // Run again: nothing doubles up.
    const again = tailnetConfigs(coordinator, runner, self);
    expect(again.coordinator.allowedLogins).toEqual(['sam@example.com', 'other@example.com']);
  });
});
