import type { MachineStats, TaskInfo } from '@switchboard/protocol';
import { taskBusy } from './format.ts';

// The numbers of the status bar and Home (plan 7, P6 and P7): round trips, percents, spend, countdowns, uptimes,
// elapsed times, memory, and the task counts. Short mono forms ("42 ms", "2h 08m", "$0.42"), each spelled out in
// words by its tooltip. Pure (metrics.test.ts).

/** "42 ms", "1.2 s"; "–" when there is no reading. */
export function pingText(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '–';
  const v = Math.max(0, Math.round(ms));
  return v < 1000 ? `${v} ms` : `${(v / 1000).toFixed(1)} s`;
}

/** "37%"; "–" when there is no reading (a runner's first CPU sample). */
export function percentText(p: number | null): string {
  return p === null || !Number.isFinite(p) ? '–' : `${Math.round(p)}%`;
}

/** Spend as `$x.xx`: "$0.42", "$12.30". */
export function spendText(usd: number): string {
  return `$${(Number.isFinite(usd) ? Math.max(0, usd) : 0).toFixed(2)}`;
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** Time left before a reset: "now", "45m", "2h 08m", "3d 04h". */
export function countdown(ms: number): string {
  if (!(ms > 0)) return 'now';
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return `${min}m`;
  if (min < 24 * 60) return `${Math.floor(min / 60)}h ${pad2(min % 60)}m`;
  const h = Math.floor(min / 60);
  return `${Math.floor(h / 24)}d ${pad2(h % 24)}h`;
}

/** A countdown to an ISO time, or '' when there is none. */
export const countdownTo = (iso: string | null, now: number): string => (iso ? countdown(Date.parse(iso) - now) : '');

/** A machine's uptime: "45s", "12m", "5h 12m", "3d 4h". */
export function uptimeText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** How long a task has been running: "8s", "3m 12s", "1h 04m". */
export function elapsedText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${pad2(s % 60)}s`;
  return `${Math.floor(m / 60)}h ${pad2(m % 60)}m`;
}

/** Bytes as gigabytes: "9.8 GB", "128 GB". */
export function gbText(bytes: number): string {
  const gb = Math.max(0, bytes) / 1024 ** 3;
  return gb < 100 ? `${gb.toFixed(1)} GB` : `${Math.round(gb)} GB`;
}

/** Memory in use, as a percent of the total. */
export function memPercent(s: Pick<MachineStats, 'memUsed' | 'memTotal'>): number {
  return s.memTotal > 0 ? Math.round((s.memUsed / s.memTotal) * 100) : 0;
}

/** A meter's colour: the normal tone, warn from 80 %, err from 95 % (like the usage bars). */
export type MeterTone = 'normal' | 'warn' | 'err';
export function meterTone(p: number | null): MeterTone {
  if (p === null) return 'normal';
  if (p >= 95) return 'err';
  if (p >= 80) return 'warn';
  return 'normal';
}

/** "sonnet · high", "sonnet", "default · max", or "default" when the task uses Claude's own. */
export function modelEffort(model: string | null, effort: string | null): string {
  return effort ? `${model ?? 'default'} · ${effort}` : model ?? 'default';
}

/** A per-model limit's short name for the status bar: "Fable limit" → "Fable". */
export const shortLimit = (label: string): string => label.replace(/\s+limit$/i, '').trim() || label;

export interface TaskCounts { running: number; queued: number; waiting: number }

/**
 * The status bar's counts, from the tasks the app holds (as /api/stats counts them): running = starting or working,
 * queued = queued or held, waiting = waiting for the user. Counted here so they move with every live task message.
 */
export function taskCounts(tasks: Iterable<Pick<TaskInfo, 'state'>>): TaskCounts {
  const c: TaskCounts = { running: 0, queued: 0, waiting: 0 };
  for (const t of tasks) {
    if (t.state === 'starting' || t.state === 'working') c.running++;
    else if (t.state === 'queued' || t.state === 'held') c.queued++;
    else if (t.state === 'waiting') c.waiting++;
  }
  return c;
}

/** Home's Running now: every starting, working or waiting task across all threads, the latest to start first. */
export function runningTasks<T extends Pick<TaskInfo, 'state'>>(tasks: Iterable<T>, since: (t: T) => number): T[] {
  return [...tasks].filter(t => taskBusy(t.state)).sort((a, b) => since(b) - since(a));
}

/** Local midnight of the day `now` falls in. */
export function startOfDay(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Home's "Today": tasks finished today (done or asleep, last changed since midnight) and threads touched today (any
 * activity since midnight). Spend and turns come from /api/stats.
 */
export function todayCounts(
  tasks: Iterable<Pick<TaskInfo, 'state' | 'updatedAt'>>, threads: Iterable<{ updatedAt: string }>, now: number,
): { finished: number; touched: number } {
  const since = startOfDay(now);
  let finished = 0;
  let touched = 0;
  for (const t of tasks) if ((t.state === 'idle' || t.state === 'asleep') && Date.parse(t.updatedAt) >= since) finished++;
  for (const t of threads) if (Date.parse(t.updatedAt) >= since) touched++;
  return { finished, touched };
}
