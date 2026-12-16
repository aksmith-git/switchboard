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

/**
 * Whether a limit's window has reset since it was read (its reset time has passed, or the coordinator marked it): its
 * percentage is from the old window, so it is not shown as current until the next reading.
 */
export function limitReset(l: UsageLimit, now: number): boolean {
  return l.status === 'reset' || (l.resetsAt !== null && Date.parse(l.resetsAt) <= now);
}

/** What a reset limit says under its bar: "Reset at 1:30 pm · no new reading yet". */
export function resetNote(l: UsageLimit): string {
  const at = l.resetsAt ? new Date(l.resetsAt).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }) : null;
  return `${at ? `Reset at ${at}` : 'Reset'} · no new reading yet`;
}

/** The limits still current at `now` (a reset one waits for its next reading). */
export const currentLimits = (limits: readonly UsageLimit[], now: number): UsageLimit[] => limits.filter(l => !limitReset(l, now));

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

/** Which pane of a split workspace (Router left, task group right) the user is working in; null: not known. */
export type FocusedPane = 'router' | 'task' | null;

/** Where the user is working: the route, and in a split workspace the task group's task and the pane last used. */
export interface ActiveWork {
  route: Route;
  /** Router and task group side by side (Wide and Desktop). */
  split: boolean;
  /** The task the task group shows (split only). */
  groupTask: string | null;
  focused: FocusedPane;
}

/**
 * The machine whose usage to show. In a split workspace (Router and task group side by side), the task's whenever a task
 * is visible, even with the Router pane focused: the work is on the task's machine, the Router only sends it there. The
 * task group shows one task at a time, the one last shown (D3), so that is the most recently focused task. With only the
 * Router visible, the router's machine. One pane: the open tab's (selectedMachine). null when nothing open says (no
 * router has run yet, a page).
 */
export function activeMachine(w: ActiveWork, tasks: Readonly<Record<string, TaskInfo>>, threads: readonly ThreadInfo[]): string | null {
  const route = w.route;
  if (w.split && route.name === 'thread') {
    if (w.groupTask) return tasks[w.groupTask]?.machine ?? null;
    return threads.find(t => t.id === route.threadId)?.routerMachine ?? null;
  }
  return selectedMachine(w.route, tasks, threads);
}

/**
 * The reading to show where there is room for one: the wanted machine's; for a machine with no reading yet, an empty
 * one for it (so another machine's numbers are never taken for its own); with no machine wanted, the most recently read.
 */
export function usageFor(all: readonly UsageInfo[], machine: string | null): UsageInfo | null {
  if (machine !== null) return all.find(u => u.machine === machine) ?? { machine, limits: [], readAt: null };
  return all.reduce<UsageInfo | null>((top, u) => (!top || (u.readAt ?? '') > (top.readAt ?? '') ? u : top), null);
}
