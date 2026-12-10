import { cpus, freemem, totalmem, uptime, type CpuInfo } from 'node:os';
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

export interface StatsSource {
  cpus: () => CpuInfo[];
  freemem: () => number;
  totalmem: () => number;
  uptime: () => number;
}

const OS: StatsSource = { cpus, freemem, totalmem, uptime };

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
    return {
      cpu: this.#lastCpu, memUsed: Math.max(0, memTotal - this.#src.freemem()), memTotal,
      uptime: Math.round(this.#src.uptime()), busy,
    };
  }
}
