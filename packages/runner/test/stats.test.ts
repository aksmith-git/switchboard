import type { CpuInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { cpuPercent, cpuTimes, StatsSampler, type StatsSource } from '../src/stats.ts';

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
