import type { UsageLimit } from '@switchboard/protocol';
import { timeAgo } from './format.ts';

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
