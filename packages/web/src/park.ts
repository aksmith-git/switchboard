import type { ThreadInfo, ThreadWorkStatus } from '@switchboard/protocol';

// A thread's work status (issue #11): Active, Parked or Done. It is the user's own word on the work, set by hand in the
// thread's menu, and separate from what the router and the tasks are doing (threadStatus.ts draws that). Parking asks
// for a note: the next step, and optionally the day to look at the thread again. Pure (park.test.ts); the menu
// (actions.tsx), the dialog and the banner (ParkNote.tsx) and the tree's mark (ThreadTree) use it.

export const WORK_STATUSES: readonly (readonly [ThreadWorkStatus, string])[] = [
  ['active', 'Active'], ['parked', 'Parked'], ['done', 'Done'],
];
export const workStatusLabel = (s: ThreadWorkStatus): string => WORK_STATUSES.find(([k]) => k === s)?.[1] ?? 'Active';

/** A next step is 1 to 500 characters once trimmed (the protocol's NextStep). */
export const NEXT_STEP_MAX = 500;
export function cleanNextStep(text: string): string | null {
  const t = text.trim();
  return t && t.length <= NEXT_STEP_MAX ? t : null;
}

const two = (n: number): string => String(n).padStart(2, '0');

/** The calendar day of a time where the user is, as YYYY-MM-DD (what a date input gives, and what reviewOn holds). */
export function dayString(now: number | Date): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** YYYY-MM-DD for a day that exists, or null (an empty or half-typed date input). */
export function cleanDay(text: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const d = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text ? text : null;
}

/** `day` moved by a number of days. */
export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** "today", "tomorrow", "yesterday", "12 Jan", or "12 Jan 2028" in another year. */
export function dayLabel(day: string, today: string): string {
  if (day === today) return 'today';
  if (day === addDays(today, 1)) return 'tomorrow';
  if (day === addDays(today, -1)) return 'yesterday';
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return new Date(`${day}T00:00:00Z`)
    .toLocaleDateString('en-AU', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC' });
}

type Parked = Pick<ThreadInfo, 'workStatus' | 'reviewOn'>;

/** A parked thread whose day to look again has come (today or earlier). */
export const reviewDue = (t: Parked, today: string): boolean => t.workStatus === 'parked' && t.reviewOn !== null && t.reviewOn <= today;

/** The day to look again in words ("Look again tomorrow", "Due today", "Was due 12 Dec"), or null with no day. */
export function reviewText(reviewOn: string | null, today: string): string | null {
  if (reviewOn === null) return null;
  if (reviewOn > today) return `Look again ${dayLabel(reviewOn, today)}`;
  return reviewOn === today ? 'Due today' : `Was due ${dayLabel(reviewOn, today)}`;
}

/**
 * The mark on a thread's row in the tree: nothing for an active thread, "Parked" (or "Due" once its day has come) and
 * "Done". detail is the tooltip and what a screen reader hears: the status, the day and the next step.
 */
export interface WorkMark { label: string; tone: 'parked' | 'due' | 'done'; detail: string }

export function workMark(t: Pick<ThreadInfo, 'workStatus' | 'nextStep' | 'reviewOn'>, today: string): WorkMark | null {
  if (t.workStatus === 'done') return { label: 'Done', tone: 'done', detail: 'Marked done' };
  if (t.workStatus !== 'parked') return null;
  const due = reviewDue(t, today);
  const detail = ['Parked', reviewText(t.reviewOn, today), t.nextStep ? `Next step: ${t.nextStep}` : null].filter(Boolean).join('. ');
  return { label: due ? 'Due' : 'Parked', tone: due ? 'due' : 'parked', detail };
}

/** What the park dialog sends: null while there is no next step, or the day is half typed. */
export function parkChanges(nextStep: string, day: string): { workStatus: 'parked'; nextStep: string; reviewOn: string | null } | null {
  const step = cleanNextStep(nextStep);
  if (!step) return null;
  if (day !== '' && !cleanDay(day)) return null;
  return { workStatus: 'parked', nextStep: step, reviewOn: day === '' ? null : day };
}
