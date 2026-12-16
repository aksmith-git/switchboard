import { EventEmitter } from 'node:events';
import type { HealthInfo, MachineStatus, ProjectInfo } from '@switchboard/protocol';
import type { Bus } from '../bus.ts';
import { ApiError } from '../errors.ts';
import type { Notifier } from '../push.ts';
import type { Store } from '../store/store.ts';
import { gptStatus } from './gpt.ts';
import { MachineLink, type LinkOptions, type LinkState } from './link.ts';

export interface MachinesOptions {
  machines: Record<string, { url: string; token: string }>;
  protocolVersion: number;
  store: Store;
  bus: Bus;
  notifier: Notifier;
  link?: Partial<Pick<LinkOptions, 'heartbeatMs' | 'requestTimeoutMs' | 'backoff' | 'refusedRetryMs' | 'incompatibleRetryMs'>>;
  healthEveryMs?: number;
  /** maxTasksPerMachine, reported in each machine's stats (default 4). */
  slots?: number;
  now?: () => number;
}

interface Entry {
  link: MachineLink;
  /** The last /health answer; kept (and saved) while the machine is offline, so its projects stay known. */
  health: HealthInfo | null;
  /** Online, and health read since the link last connected. */
  ready: boolean;
  needsLogin: boolean;
  lastSeen: string | null;
  timer: NodeJS.Timeout | null;
  published: string;
}

/** All runners: their links, health and status. 'online' fires when a machine becomes usable, 'offline' when it stops. */
export class Machines extends EventEmitter<{ online: [string]; offline: [string] }> {
  readonly #o: MachinesOptions;
  readonly #entries = new Map<string, Entry>();

  constructor(o: MachinesOptions) {
    super();
    this.#o = o;
    for (const [name, m] of Object.entries(o.machines)) {
      const link = new MachineLink({ name, url: m.url, token: m.token, protocolVersion: o.protocolVersion, ...o.link });
      this.#entries.set(name, {
        link, health: o.store.getKv<HealthInfo>(`machine_health:${name}`), ready: false, needsLogin: false,
        lastSeen: null, timer: null, published: '',
      });
      link.on('ready', () => { void this.#onReady(name); });
      link.on('state', state => this.#onLinkState(name, state));
    }
    // A task taking or freeing a slot changes its machine's stats (#publish sends only real changes).
    o.bus.on('live', m => {
      if (m.kind === 'task' && this.#entries.has(m.task.machine)) {
        try { this.#publish(m.task.machine); } catch { /* the store was closed during shutdown */ }
      }
    });
  }

  start(): void {
    for (const e of this.#entries.values()) e.link.start();
  }

  async stop(): Promise<void> {
    for (const e of this.#entries.values()) {
      if (e.timer) clearInterval(e.timer);
      e.timer = null;
    }
    await Promise.all([...this.#entries.values()].map(e => e.link.stop()));
  }

  names(): string[] {
    return [...this.#entries.keys()];
  }

  link(name: string): MachineLink {
    return this.#entry(name).link;
  }

  isOnline(name: string): boolean {
    const e = this.#entries.get(name);
    return e !== undefined && e.ready && e.link.state === 'online';
  }

  hasProject(machine: string, project: string): boolean {
    return this.#entry(machine).health?.projects.includes(project) ?? false;
  }

  status(name: string): MachineStatus {
    const e = this.#entry(name);
    const h = e.health;
    const online = e.link.state === 'online';
    // Connected but health not read yet: projects and the Claude version are unknown, so it is not usable yet.
    const state = online ? (e.ready ? (e.needsLogin ? 'needs_login' : 'online') : 'connecting') : e.link.state;
    return {
      name,
      state,
      detail: online ? (e.needsLogin ? 'Claude Code is not signed in on this machine' : null) : e.link.detail,
      hostname: h?.hostname ?? null,
      os: h?.os ?? null,
      runnerVersion: e.link.hello?.runnerVersion ?? h?.runnerVersion ?? null,
      claudeVersion: h?.claude?.version ?? null,
      projects: h?.projects ?? [],
      // A health saved by a protocol 1 runner has names only.
      projectDetails: h?.projectDetails ?? (h?.projects ?? []).map(p => ({ name: p, path: '', root: null })),
      busy: h?.busy ?? 0,
      routerCapable: h?.routerCapable ?? false,
      lastSeen: e.lastSeen,
      account: h?.account ?? null,
      claudeDefaults: h?.claudeDefaults ?? null,
      canManageAccount: online && e.ready && e.link.features().includes('account'),
      gpt: gptStatus(name, online && e.ready ? e.link.features() : null, h),
      stats: online && e.ready && h?.stats ? {
        cpu: h.stats.cpu, memUsed: h.stats.memUsed, memTotal: h.stats.memTotal, uptime: h.stats.uptime,
        slots: this.#o.slots ?? 4, busy: this.#slotsBusy(name),
      } : null,
    };
  }

  /** Tasks holding a running slot on the machine (as TaskService counts them when it schedules). */
  #slotsBusy(name: string): number {
    return this.#o.store.listTasks({ machine: name, states: ['starting', 'working', 'waiting'] }).length;
  }

  list(): MachineStatus[] {
    return this.names().map(n => this.status(n));
  }

  /** Project name → machines that have it, sorted. */
  projects(): ProjectInfo[] {
    const map = new Map<string, string[]>();
    for (const [name, e] of this.#entries) for (const p of e.health?.projects ?? []) map.set(p, [...(map.get(p) ?? []), name]);
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([name, machines]) => ({ name, machines: machines.sort() }));
  }

  /** Read the machine's health again now (after its Claude account changed). */
  async refresh(name: string): Promise<void> {
    await this.#refresh(name);
  }

  /** A task's error text says Claude is signed out on this machine. */
  markNeedsLogin(name: string): void {
    this.#setNeedsLogin(name, true);
    this.#publish(name);
  }

  #entry(name: string): Entry {
    const e = this.#entries.get(name);
    if (!e) throw new ApiError(400, 'unknown_machine', `there is no machine called "${name}"`);
    return e;
  }

  async #onReady(name: string): Promise<void> {
    const e = this.#entry(name);
    await this.#refresh(name);
    if (e.link.state !== 'online') return;
    e.ready = true;
    if (e.timer) clearInterval(e.timer);
    e.timer = setInterval(() => { void this.#refresh(name); }, this.#o.healthEveryMs ?? 30_000);
    this.#publish(name);
    this.emit('online', name);
  }

  #onLinkState(name: string, state: LinkState): void {
    const e = this.#entry(name);
    if (state !== 'online') {
      if (e.timer) clearInterval(e.timer);
      e.timer = null;
      const wasReady = e.ready;
      e.ready = false;
      if (wasReady) this.emit('offline', name);
    }
    this.#publish(name);
  }

  async #refresh(name: string): Promise<void> {
    const e = this.#entry(name);
    try {
      const health = await e.link.fetchHealth();
      e.health = health;
      e.lastSeen = new Date((this.#o.now ?? Date.now)()).toISOString();
      this.#o.store.setKv(`machine_health:${name}`, health);
      this.#setNeedsLogin(name, health.signedIn === false);
      this.#publish(name);
    } catch {
      // Keep the last health; the link state already says whether the runner is reachable.
    }
  }

  #setNeedsLogin(name: string, value: boolean): void {
    const e = this.#entry(name);
    if (e.needsLogin === value) return;
    e.needsLogin = value;
    if (value) {
      void this.#o.notifier.notify({
        kind: 'needs_login', title: `${name.toUpperCase()}: Claude is signed out`,
        body: `Sign Claude Code in on the ${name} to run tasks there.`, url: '/settings', tag: `login-${name}`,
      });
    }
  }

  #publish(name: string): void {
    const e = this.#entry(name);
    const status = this.status(name);
    const key = JSON.stringify(status);
    if (key === e.published) return;
    e.published = key;
    this.#o.bus.publish({ kind: 'machine', machine: status });
  }
}
