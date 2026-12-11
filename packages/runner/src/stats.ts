import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { cpus, freemem, platform, totalmem, uptime, type CpuInfo } from 'node:os';
import type { RunnerStats } from '@switchboard/protocol';

export interface CpuTimes { idle: number; total: number }

/** The summed idle and total times of every core (ms since boot), from os.cpus(). */
export function cpuTimes(list: CpuInfo[]): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const c of list) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

/** Percent busy between two samples (0–100, one decimal), or null when no time passed between them. */
export function cpuPercent(prev: CpuTimes, next: CpuTimes): number | null {
  const total = next.total - prev.total;
  if (total <= 0) return null;
  const busy = Math.min(1, Math.max(0, 1 - (next.idle - prev.idle) / total));
  return Math.round(busy * 1000) / 10;
}

/**
 * Bytes of memory in use from `vm_stat` output (macOS), or null when it does not parse. os.freemem() there is only the
 * truly free pages, so it counts the file cache (inactive, speculative, purgeable) as used and sits near 90 %. This is
 * what Activity Monitor calls Memory Used: app memory (anonymous pages less purgeable ones) + wired + compressor.
 * Without the "Anonymous pages" line (older macOS) it is active + wired + compressor.
 */
export function parseVmStat(text: string): number | null {
  const size = /page size of (\d+) bytes/.exec(text)?.[1];
  const pages = (name: string): number | null => {
    const m = new RegExp(`^${name}:\\s+(\\d+)\\.?\\s*$`, 'm').exec(text);
    return m ? Number(m[1]) : null;
  };
  const wired = pages('Pages wired down');
  const compressor = pages('Pages occupied by compressor');
  const anon = pages('Anonymous pages');
  const active = pages('Pages active');
  if (!size || wired === null || compressor === null) return null;
  let app: number;
  if (anon !== null) app = Math.max(0, anon - (pages('Pages purgeable') ?? 0));
  else if (active !== null) app = active;
  else return null;
  return (app + wired + compressor) * Number(size);
}

/** Bytes in use from /proc/meminfo (Linux): MemTotal - MemAvailable, which leaves out the reclaimable cache. */
export function parseMeminfo(text: string): number | null {
  const kb = (name: string): number | null => {
    const m = new RegExp(`^${name}:\\s+(\\d+) kB`, 'm').exec(text);
    return m ? Number(m[1]) : null;
  };
  const total = kb('MemTotal');
  const avail = kb('MemAvailable');
  return total === null || avail === null || avail > total ? null : (total - avail) * 1024;
}

/** The text of the platform's memory report, or null where os.freemem() is already right (Windows). */
function defaultReader(os: string): (() => Promise<string>) | null {
  if (os === 'darwin') {
    return () => new Promise((res, rej) => execFile('/usr/bin/vm_stat', { timeout: 5000 }, (e, out) => (e ? rej(e) : res(out))));
  }
  if (os === 'linux') return () => readFile('/proc/meminfo', 'utf8');
  return null;
}

/**
 * Memory in use as the platform defines it, read at most every `ttl` ms in the background so sample() never waits on a
 * subprocess. get() answers from the last good reading, or null (before the first one, after a failed read or parse,
 * or on a platform with no reader), and the caller then falls back to os.freemem().
 */
export class SystemMemory {
  readonly #read: (() => Promise<string>) | null;
  readonly #parse: (text: string) => number | null;
  readonly #ttl: number;
  readonly #now: () => number;
  #at = -Infinity;
  #value: number | null = null;
  #busy = false;

  constructor(opts: { platform?: string; read?: () => Promise<string>; ttl?: number; now?: () => number } = {}) {
    const os = opts.platform ?? platform();
    this.#read = opts.read ?? defaultReader(os);
    this.#parse = os === 'darwin' ? parseVmStat : parseMeminfo;
    this.#ttl = opts.ttl ?? 10_000;
    this.#now = opts.now ?? Date.now;
    this.get();
  }

  get(): number | null {
    if (this.#read && !this.#busy && this.#now() - this.#at >= this.#ttl) {
      this.#busy = true;
      this.#at = this.#now();
      this.#read().then(t => { this.#value = this.#parse(t); }, () => { this.#value = null; }).finally(() => { this.#busy = false; });
    }
    return this.#value;
  }
}

export interface StatsSource {
  cpus: () => CpuInfo[];
  freemem: () => number;
  totalmem: () => number;
  uptime: () => number;
  /** Bytes in use by the platform's own definition, or null to use totalmem - freemem. */
  usedmem?: () => number | null;
}

const OS: StatsSource = { cpus, freemem, totalmem, uptime, usedmem: ((m) => () => m.get())(new SystemMemory()) };

/**
 * CPU from os.cpus() deltas between samples (Windows has no load average), memory and uptime. Each sample() compares
 * with the previous one, so the CPU figure covers the time since the last /health answer; the first sample has none
 * and compares with the times at construction.
 */
export class StatsSampler {
  readonly #src: StatsSource;
  #last: CpuTimes;
  #lastCpu: number | null = null;

  constructor(src: StatsSource = OS) {
    this.#src = src;
    this.#last = cpuTimes(src.cpus());
  }

  sample(busy: number): RunnerStats {
    const now = cpuTimes(this.#src.cpus());
    const pct = cpuPercent(this.#last, now);
    // Two health requests in the same instant: keep the last figure rather than reporting nothing.
    if (pct !== null) {
      this.#lastCpu = pct;
      this.#last = now;
    }
    const memTotal = this.#src.totalmem();
    const used = this.#src.usedmem?.() ?? null;
    const memUsed = used !== null ? Math.min(memTotal, Math.max(0, used)) : Math.max(0, memTotal - this.#src.freemem());
    return {
      cpu: this.#lastCpu, memUsed, memTotal,
      uptime: Math.round(this.#src.uptime()), busy,
    };
  }
}
