import type { CoordinatorStats } from '@switchboard/protocol';
import type { Store } from './store/store.ts';

/** Midnight at the start of `now`'s day, in the coordinator's local time. */
export function localDayStart(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** Midnight at the start of `now`'s week (Monday), in the coordinator's local time. */
export function localWeekStart(now: Date): Date {
  const back = (now.getDay() + 6) % 7;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
}

/** GET /api/stats: today's and this week's task turns, and the tasks running, queued and waiting now. */
export function coordinatorStats(store: Store, now: Date = new Date()): CoordinatorStats {
  return store.stats(localDayStart(now).toISOString(), localWeekStart(now).toISOString());
}
