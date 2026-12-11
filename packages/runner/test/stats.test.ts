import type { CpuInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { cpuPercent, cpuTimes, parseMeminfo, parseVmStat, StatsSampler, SystemMemory, type StatsSource } from '../src/stats.ts';

const core = (user: number, idle: number, sys = 0): CpuInfo => ({ model: 'x', speed: 1, times: { user, nice: 0, sys, idle, irq: 0 } });

describe('cpu times', () => {
  it('sums every core', () => {
    expect(cpuTimes([core(10, 90), core(30, 60, 10)])).toEqual({ idle: 150, total: 200 });
  });

  it('gives the busy percent between two samples, or null when no time passed', () => {
    expect(cpuPercent({ idle: 100, total: 200 }, { idle: 160, total: 300 })).toBe(40);
    expect(cpuPercent({ idle: 100, total: 200 }, { idle: 300, total: 400 })).toBe(0);
    expect(cpuPercent({ idle: 100, total: 200 }, { idle: 100, total: 300 })).toBe(100);
    expect(cpuPercent({ idle: 0, total: 3 }, { idle: 2, total: 6 })).toBe(33.3);
    expect(cpuPercent({ idle: 100, total: 200 }, { idle: 100, total: 200 })).toBeNull();
  });
});

describe('StatsSampler', () => {
  it('reports CPU from deltas between samples, memory, uptime and busy', () => {
    let cores = [core(0, 0), core(0, 0)];
    const src: StatsSource = { cpus: () => cores, freemem: () => 6e9, totalmem: () => 16e9, uptime: () => 3600.4 };
    const s = new StatsSampler(src);
    cores = [core(25, 75), core(75, 25)];
    expect(s.sample(2)).toEqual({ cpu: 50, memUsed: 10e9, memTotal: 16e9, uptime: 3600, busy: 2 });
    cores = [core(25, 175), core(75, 125)];
    expect(s.sample(0).cpu).toBe(0);
    // No time passed: keeps the last figure.
    expect(s.sample(0).cpu).toBe(0);
  });

  it('has no CPU figure until time has passed', () => {
    const s = new StatsSampler({ cpus: () => [core(1, 1)], freemem: () => 1, totalmem: () => 2, uptime: () => 3 });
    expect(s.sample(0).cpu).toBeNull();
  });

  it('works with the real os module', () => {
    const st = new StatsSampler().sample(0);
    expect(st.memTotal).toBeGreaterThan(0);
    expect(st.memUsed).toBeGreaterThanOrEqual(0);
    expect(st.uptime).toBeGreaterThan(0);
  });
});

// The Mac mini (24 GB, 16 KB pages) when the meter read 94 % but memory_pressure said 82 % free.
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    78945.
Pages active:                                 590124.
Pages inactive:                               587572.
Pages speculative:                             11976.
Pages throttled:                                   0.
Pages wired down:                             206197.
Pages purgeable:                               12507.
"Translation faults":                    10070527588.
Pages occupied by compressor:                  64251.
Anonymous pages:                              586834.
`;

describe('parseVmStat', () => {
  it('is anonymous (less purgeable) + wired + compressor pages, not counting the file cache', () => {
    expect(parseVmStat(VM_STAT)).toBe((586834 - 12507 + 206197 + 64251) * 16384);
  });

  it('falls back to active pages when there is no anonymous count', () => {
    const old = VM_STAT.replace(/Anonymous pages:.*\n/, '');
    expect(parseVmStat(old)).toBe((590124 + 206197 + 64251) * 16384);
  });

  it('is null when the output is not vm_stat', () => {
    expect(parseVmStat('')).toBeNull();
    expect(parseVmStat('vm_stat: command not found')).toBeNull();
    expect(parseVmStat(VM_STAT.replace(/Pages wired down:.*\n/, ''))).toBeNull();
    expect(parseVmStat(VM_STAT.replace('page size of 16384 bytes', 'page size of ? bytes'))).toBeNull();
  });
});

describe('parseMeminfo', () => {
  it('is MemTotal less MemAvailable', () => {
    const t = 'MemTotal:       16384000 kB\nMemFree:          200000 kB\nMemAvailable:    8192000 kB\nCached: 7000000 kB\n';
    expect(parseMeminfo(t)).toBe(8192000 * 1024);
  });

  it('is null without both fields', () => {
    expect(parseMeminfo('MemTotal: 100 kB\n')).toBeNull();
    expect(parseMeminfo('')).toBeNull();
  });
});

describe('SystemMemory', () => {
  const tick = () => new Promise(r => setTimeout(r, 0));

  it('reads in the background, at most once per ttl, and keeps the last value', async () => {
    let t = 0;
    let reads = 0;
    const m = new SystemMemory({ platform: 'darwin', ttl: 10_000, now: () => t, read: async () => { reads++; return VM_STAT; } });
    expect(m.get()).toBeNull(); // the first read is still in flight
    await tick();
    const want = (586834 - 12507 + 206197 + 64251) * 16384;
    expect(m.get()).toBe(want);
    t = 9_999;
    expect(m.get()).toBe(want);
    expect(reads).toBe(1);
    t = 10_000;
    m.get();
    await tick();
    expect(reads).toBe(2);
  });

  it('gives null when the read or the parse fails, and recovers later', async () => {
    let t = 0;
    let out: string | Error = new Error('no vm_stat');
    const m = new SystemMemory({ platform: 'darwin', ttl: 1, now: () => t, read: async () => { if (out instanceof Error) throw out; return out; } });
    await tick();
    expect(m.get()).toBeNull();
    t = 5; out = 'garbage'; m.get(); await tick();
    expect(m.get()).toBeNull();
    t = 10; out = VM_STAT; m.get(); await tick();
    expect(m.get()).not.toBeNull();
  });

  it('has no reader on Windows', () => {
    expect(new SystemMemory({ platform: 'win32' }).get()).toBeNull();
  });
});

describe('StatsSampler memory', () => {
  const base = { cpus: () => [core(1, 1)], freemem: () => 6e9, totalmem: () => 16e9, uptime: () => 1 };

  it('uses the platform figure when there is one, capped at the total', () => {
    expect(new StatsSampler({ ...base, usedmem: () => 4e9 }).sample(0).memUsed).toBe(4e9);
    expect(new StatsSampler({ ...base, usedmem: () => 99e9 }).sample(0).memUsed).toBe(16e9);
  });

  it('falls back to total - free when it has none', () => {
    expect(new StatsSampler({ ...base, usedmem: () => null }).sample(0).memUsed).toBe(10e9);
  });
});
