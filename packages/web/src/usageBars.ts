import type { TaskInfo, ThreadInfo, UsageInfo, UsageLimit } from '@switchboard/protocol';
import { timeAgo } from './format.ts';
import { ROUTER_TAB, type Route } from './route.ts';

// The usage bars (HANDOFF-B §5 "Usage bar", §9 "Usage"): their fill tone, the split between the plan's limits and the
// per-model ones, and the "As of" line. Pure (usageBars.test.ts); UsageBar draws them.

export type BarTone = 'muted' | 'warn' | 'err';

/** Muted below 80 %, warn from 80 %, err from 95 %. */
export function barTone(percent: number): BarTone {
  if (percent >= 95) return 'err';
  if (percent >= 80) return 'warn';
  return 'muted';
}

/** The fill's width and the progressbar's value: 0–100. */
export const barValue = (percent: number): number => Math.max(0, Math.min(100, Math.round(percent)));

const PLAN = ['five_hour', 'seven_day'];

/** The plan's limits (5-hour, then weekly) and the rest (per model, such as the Fable limit), each in its order. */
export function splitLimits(limits: readonly UsageLimit[]): { plan: UsageLimit[]; models: UsageLimit[] } {
  const plan = PLAN.flatMap(k => limits.filter(l => l.limit === k));
  const models = limits.filter(l => !PLAN.includes(l.limit));
  return { plan, models };
}

/** "As of 6:02 pm, 3 min ago" (or "just now"). */
export function asOfText(readAt: string, now: number): string {
  const clock = new Date(readAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
  const ago = timeAgo(readAt, now);
  return `As of ${clock}, ${ago === 'now' ? 'just now' : `${ago} ago`}`;
}

/** A machine's new reading in the list: replaces its old one, and a reading saved before per-machine ones goes. */
export function withUsage(all: readonly UsageInfo[], reading: UsageInfo): UsageInfo[] {
  const rest = all.filter(u => u.machine !== reading.machine && (reading.machine === null || u.machine !== null));
  return [...rest, reading].sort((x, y) => (x.machine ?? '').localeCompare(y.machine ?? ''));
}

/** The machine whose account the open tab belongs to: a task's machine, or the router's for the Router tab. Else null. */
export function selectedMachine(route: Route, tasks: Readonly<Record<string, TaskInfo>>, threads: readonly ThreadInfo[]): string | null {
  if (route.name === 'task') return tasks[route.taskId]?.machine ?? null;
  if (route.name !== 'thread') return null;
  if (route.tab === ROUTER_TAB) return threads.find(t => t.id === route.threadId)?.routerMachine ?? null;
  return tasks[route.tab]?.machine ?? null;
}

/**
 * The reading to show where there is room for one: the wanted machine's, else the most recently read. A machine with
 * no reading of its own gets the latest of the others (labelled with its machine, so it is not taken for the wanted one).
 */
export function usageFor(all: readonly UsageInfo[], machine: string | null): UsageInfo | null {
  const own = machine === null ? undefined : all.find(u => u.machine === machine);
  if (own) return own;
  return all.reduce<UsageInfo | null>((top, u) => (!top || (u.readAt ?? '') > (top.readAt ?? '') ? u : top), null);
}
