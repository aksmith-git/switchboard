import { afterEach, describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION, type LiveMessage } from '@switchboard/protocol';
import { Bus } from '../src/bus.ts';
import { Machines, type MachinesOptions } from '../src/machines/registry.ts';
import { Notifier } from '../src/push.ts';
import { openDb } from '../src/store/db.ts';
import { Store } from '../src/store/store.ts';
import { FAST_LINK, RUNNER_TOKEN, startTestRunner, waitUntil, type TestRunner } from './runners.ts';

const runners: TestRunner[] = [];
const registries: Machines[] = [];
afterEach(async () => {
  for (const m of registries.splice(0)) await m.stop();
  for (const r of runners.splice(0)) await r.stop();
});

async function runner(name: string, projects?: string[]) {
  const r = await startTestRunner(name, { projects });
  runners.push(r);
  return r;
}

function build(rs: TestRunner[], extra: Partial<MachinesOptions> = {}) {
  const store = extra.store ?? new Store(openDb(':memory:'));
  store.savePushSubscription('https://push.example/a', { p256dh: 'p', auth: 'a' });
  const pushes: Array<{ kind: string }> = [];
  const notifier = new Notifier({ store, sender: { send: async (_t, p) => { pushes.push(JSON.parse(p) as { kind: string }); return 'ok'; } } });
  const bus = new Bus();
  const live: LiveMessage[] = [];
  bus.on('live', m => live.push(m));
  const machines = new Machines({
    machines: Object.fromEntries(rs.map(r => [r.name, { url: r.url, token: RUNNER_TOKEN }])),
    protocolVersion: PROTOCOL_VERSION, store, bus, notifier, link: FAST_LINK, healthEveryMs: 200, ...extra,
  });
  registries.push(machines);
  return { store, pushes, live, machines, bus };
}

describe('Machines', () => {
  it('reports both machines online with their projects', async () => {
    const pc = await runner('pc', ['demo', 'plus-live']);
    const mac = await runner('mac', ['demo', 'ios-app']);
    const { machines } = build([pc, mac]);
    const online: string[] = [];
    machines.on('online', n => online.push(n));
    machines.start();
    await waitUntil(() => machines.isOnline('pc') && machines.isOnline('mac'));
    expect(online.sort()).toEqual(['mac', 'pc']);
    expect(machines.status('pc')).toMatchObject({
      name: 'pc', state: 'online', detail: null, hostname: 'pc-host', claudeVersion: '9.9.9', runnerVersion: '0.0.0-test',
      projects: ['demo', 'plus-live'],
    });
    expect(machines.projects()).toEqual([
      { name: 'demo', machines: ['mac', 'pc'] }, { name: 'ios-app', machines: ['mac'] }, { name: 'plus-live', machines: ['pc'] },
    ]);
    expect(machines.hasProject('pc', 'ios-app')).toBe(false);
    expect(() => machines.link('nas')).toThrow(expect.objectContaining({ code: 'unknown_machine' }));
  });

  it('never says online before the projects and Claude version are known', async () => {
    const pc = await runner('pc', ['demo']);
    const { machines, live } = build([pc]);
    machines.start();
    await waitUntil(() => machines.isOnline('pc'));
    const states = live.flatMap(m => (m.kind === 'machine' ? [m.machine] : []));
    expect(states.some(s => s.state === 'connecting')).toBe(true);
    for (const s of states.filter(s => s.state === 'online')) {
      expect(s).toMatchObject({ claudeVersion: '9.9.9', projects: ['demo'] });
    }
  });

  it('shows needs_login and pushes once when Claude is signed out', async () => {
    const pc = await runner('pc');
    pc.signedIn = false;
    const { machines, pushes } = build([pc]);
    machines.start();
    await waitUntil(() => machines.status('pc').state === 'needs_login');
    await new Promise(r => setTimeout(r, 500));
    expect(pushes.map(p => p.kind)).toEqual(['needs_login']);
    pc.signedIn = true;
    await waitUntil(() => machines.status('pc').state === 'online');
    machines.markNeedsLogin('pc');
    expect(machines.status('pc').state).toBe('needs_login');
    expect(pushes).toHaveLength(2);
  });

  it('goes offline when a runner stops, keeps its last projects, and comes back', async () => {
    const pc = await runner('pc');
    const { machines, live } = build([pc]);
    const offline: string[] = [];
    machines.on('offline', n => offline.push(n));
    machines.start();
    await waitUntil(() => machines.isOnline('pc'));
    await pc.stop();
    await waitUntil(() => machines.status('pc').state === 'offline' || machines.status('pc').state === 'connecting');
    expect(offline).toEqual(['pc']);
    expect(machines.isOnline('pc')).toBe(false);
    expect(machines.hasProject('pc', 'demo')).toBe(true);
    expect(live.some(m => m.kind === 'machine' && m.machine.state !== 'online')).toBe(true);
    await pc.start();
    await waitUntil(() => machines.isOnline('pc'), 5000);
  });

  it('remembers the last health across a coordinator restart', async () => {
    const pc = await runner('pc');
    const first = build([pc]);
    first.machines.start();
    await waitUntil(() => first.machines.isOnline('pc'));
    await first.machines.stop();
    const second = build([pc], { store: first.store });
    expect(second.machines.hasProject('pc', 'demo')).toBe(true);
    expect(second.machines.status('pc')).toMatchObject({ state: 'offline', projects: ['demo'] });
  });

  it('reports each project folder and the machine stats, with slots and the tasks holding them', async () => {
    const pc = await runner('pc', ['demo']);
    const { machines, store, live } = build([pc], { slots: 3 });
    expect(machines.status('pc').stats).toBeNull();
    machines.start();
    await waitUntil(() => machines.isOnline('pc'));
    const s = machines.status('pc');
    expect(s.projectDetails).toEqual([{ name: 'demo', path: expect.stringContaining('demo'), root: null }]);
    expect(s.stats).toEqual({ cpu: 12.5, memUsed: 8e9, memTotal: 16e9, uptime: 3600, slots: 3, busy: 0 });
    const thread = store.createThread('t');
    store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 'x', mode: 'auto', model: null, state: 'working', source: 'user' });
    expect(machines.status('pc').stats?.busy).toBe(1);
    pc.stats = { ...pc.stats, cpu: 80 };
    await waitUntil(() => machines.status('pc').stats?.cpu === 80);
    await waitUntil(() => live.filter(m => m.kind === 'machine').some(m => m.kind === 'machine' && m.machine.stats?.cpu === 80));
    expect(live.filter(m => m.kind === 'machine').at(-1)).toMatchObject({ machine: { stats: { cpu: 80, busy: 1 } } });
    await pc.stop();
    await waitUntil(() => !machines.isOnline('pc'));
    expect(machines.status('pc').stats).toBeNull();
  });

  it('republishes a machine when a task takes or frees one of its slots', async () => {
    const pc = await runner('pc', ['demo']);
    const { machines, store, live, bus } = build([pc], { healthEveryMs: 60_000 });
    machines.start();
    await waitUntil(() => machines.isOnline('pc'));
    const thread = store.createThread('t');
    const row = store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 'x', mode: 'auto', model: null, state: 'working', source: 'user' });
    const machineMessages = () => live.flatMap(m => (m.kind === 'machine' ? [m.machine] : []));
    const before = machineMessages().length;
    bus.publish({ kind: 'task', task: store.taskInfo(row) });
    expect(machineMessages().slice(before).map(m => m.stats?.busy)).toEqual([1]);
    bus.publish({ kind: 'task', task: store.taskInfo(row) });
    expect(machineMessages()).toHaveLength(before + 1);
    store.updateTask(row.id, { state: 'idle' });
    bus.publish({ kind: 'task', task: store.taskInfo(store.getTask(row.id)!) });
    expect(machineMessages().slice(before).map(m => m.stats?.busy)).toEqual([1, 0]);
  });

  it('names the projects of a health saved by a protocol 1 runner', async () => {
    const pc = await runner('pc');
    const store = new Store(openDb(':memory:'));
    store.setKv('machine_health:pc', { machine: 'pc', projects: ['demo', 'x'], busy: 0, routerCapable: false });
    const { machines } = build([pc], { store });
    expect(machines.status('pc').projectDetails).toEqual([{ name: 'demo', path: '', root: null }, { name: 'x', path: '', root: null }]);
    expect(machines.status('pc').stats).toBeNull();
  });

  it('marks a runner speaking another protocol version as incompatible', async () => {
    const pc = await runner('pc');
    const { machines } = build([pc], { protocolVersion: 99 });
    machines.start();
    await waitUntil(() => machines.status('pc').state === 'incompatible');
    expect(machines.status('pc').detail).toContain('update the pc runner');
  });
});
