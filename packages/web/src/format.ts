import type { MachineState, RouterState, TaskState, UsageLimit } from '@switchboard/protocol';

// Words and colours for states, times and usage. Pure (format.test.ts).

export type StateTone = 'busy' | 'ok' | 'needs' | 'warn' | 'danger' | 'muted';

const TASK: Record<TaskState, [string, StateTone]> = {
  queued: ['Waiting for a slot', 'muted'],
  held: ['Waiting for the machine', 'warn'],
  starting: ['Starting', 'busy'],
  working: ['Working', 'busy'],
  waiting: ['Needs you', 'needs'],
  idle: ['Done', 'ok'],
  asleep: ['Asleep', 'muted'],
  stopped: ['Stopped', 'muted'],
  interrupted: ['Interrupted', 'warn'],
  failed: ['Failed', 'danger'],
  paused: ['Paused', 'warn'],
  expired: ['Expired', 'warn'],
};

export const taskStateLabel = (s: TaskState): string => TASK[s][0];
export const taskStateTone = (s: TaskState): StateTone => TASK[s][1];

/** A task is running a turn (or about to): show a spinner and offer Stop. */
export const taskBusy = (s: TaskState): boolean => s === 'starting' || s === 'working' || s === 'waiting';

/**
 * The banner at the top of a task shows its detail only where the detail explains the state (why it is paused,
 * failed, interrupted, expired or waiting for its machine). For a finished turn the detail is the start of the reply,
 * which the transcript already shows.
 */
export const showsDetailBanner = (s: TaskState): boolean =>
  s === 'paused' || s === 'failed' || s === 'interrupted' || s === 'expired' || s === 'held';

/**
 * A one-line summary of Claude's markdown as plain text, for cards, banners and previews. The coordinator cuts
 * replies to one line, so list items arrive as " - item"; they become " · ". Markers inside words (snake_case, 2*3)
 * are left alone.
 */
export function plainText(s: string): string {
  return s
    .replace(/```[\w-]*/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`+([^`]+?)`+/g, '$1')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(^|[\s(])[*_](?=\S)([^*_]+?)(?<=\S)[*_](?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/(^|\s)#{1,6}\s+/g, '$1')
    .replace(/(^|\s)>\s+/g, '$1')
    .replace(/^\s*[-*+]\s+/, '')
    .replace(/\s+[-*+]\s+(?=\S)/g, ' · ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A tool summary without the tool name it starts with ("Bash: npm test" → "npm test"), for showing beside the name. */
export function toolDetail(name: string, summary: string): string {
  if (summary === name) return '';
  return summary.startsWith(`${name}: `) ? summary.slice(name.length + 2) : summary;
}

const ROUTER: Record<RouterState, string> = {
  none: '', starting: 'Router starting', working: 'Router working', idle: '', asleep: '', failed: 'Router failed',
};
export const routerStateLabel = (s: RouterState): string => ROUTER[s];

const MACHINE: Record<MachineState, [string, StateTone]> = {
  connecting: ['Connecting', 'muted'],
  online: ['Online', 'ok'],
  offline: ['Offline', 'muted'],
  needs_login: ['Needs a Claude sign-in', 'warn'],
  incompatible: ['Needs an update', 'danger'],
  unauthorized: ['Token refused', 'danger'],
};
export const machineStateLabel = (s: MachineState): string => MACHINE[s][0];
export const machineStateTone = (s: MachineState): StateTone => MACHINE[s][1];

/** "now", "5 min", "3 h", "2 d" ago. */
export function timeAgo(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 45) return 'now';
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86_400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86_400)} d`;
}

/** "resets in 2 h 10 min" within a day, else "resets Tue 9:00 am". */
export function resetText(iso: string | null, now: number): string {
  if (!iso) return '';
  const ms = Date.parse(iso) - now;
  if (ms <= 0) return 'reset';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `resets in ${min} min`;
  if (min < 24 * 60) return `resets in ${Math.floor(min / 60)} h ${min % 60} min`;
  return `resets ${new Date(iso).toLocaleString('en-AU', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
}

export function money(usd: number): string {
  if (usd === 0) return '$0';
  return usd < 0.1 ? `$${usd.toFixed(3)}` : `$${usd.toFixed(2)}`;
}

export function duration(ms: number | null): string {
  if (ms === null) return '';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** The highest limit, for the compact usage figure at the top of the Threads screen. */
export function highestLimit(limits: readonly UsageLimit[]): UsageLimit | null {
  return limits.reduce<UsageLimit | null>((top, l) => (!top || l.percent > top.percent ? l : top), null);
}

/** The status bar's usage figure: the weekly limit (HANDOFF-B §5), or the highest one when there is no weekly. */
export function statusUsage(limits: readonly UsageLimit[]): UsageLimit | null {
  return limits.find(l => l.limit === 'seven_day') ?? highestLimit(limits);
}

export function usageTone(percent: number): StateTone {
  if (percent >= 95) return 'danger';
  if (percent >= 80) return 'warn';
  return 'ok';
}

/**
 * When a chat message was sent, short, in the viewer's time zone: "2:05 pm" today, "Mon 2:05 pm" within the last
 * week, else "12 Dec, 2:05 pm" (with the year when it is not this year's).
 */
export function messageTime(iso: string, now: number): string {
  const d = new Date(iso);
  const today = new Date(now);
  const clock = d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  if (d.getTime() >= startOfToday) return clock;
  if (d.getTime() >= startOfToday - 6 * 86_400_000) return `${d.toLocaleDateString('en-AU', { weekday: 'short' })} ${clock}`;
  const sameYear = d.getFullYear() === today.getFullYear();
  return `${d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })}, ${clock}`;
}

/** The full date and time of a chat message, in the viewer's time zone: "Tuesday 16 December 2026, 2:05:33 pm". */
export function messageTimeFull(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  return `${date.replace(/,/g, '')}, ${d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', second: '2-digit' })}`;
}
