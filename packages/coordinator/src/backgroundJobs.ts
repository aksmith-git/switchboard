// A task's background jobs: Claude's non-agent background tasks (a Bash with run_in_background, a Monitor, ...), folded
// from the same task lines as the subagents (lines.ts BackgroundEvent). While one runs, the turn may be over and Claude is
// waiting for its task_notification, so the task is not finished. Pure (backgroundJobs.test.ts); TaskService keeps one list
// per live process in memory and puts it on TaskInfo.backgroundJobs.
import type { BackgroundJobInfo } from '@switchboard/protocol';
import type { BackgroundEvent } from './claude/lines.ts';

/** Claude's task_type for a subagent: those are the subagent list's, not jobs. */
const AGENT = 'local_agent';
const MAX_JOBS = 50;

/**
 * The list after one background line, or null when it changes nothing. background_tasks_changed is Claude's full list of
 * what still runs (probed 2.1.319: it came before task_started, and again, empty, after task_notification), so it replaces
 * the list; started, and the ended lines (completed, failed, stopped, killed), keep it right between those.
 */
export function applyJobs(list: readonly BackgroundJobInfo[], e: BackgroundEvent): BackgroundJobInfo[] | null {
  switch (e.type) {
    case 'started': {
      if (!e.background || e.taskType === AGENT || e.agentType !== null || list.some(j => j.id === e.id)) return null;
      return [...list, { id: e.id, description: e.description || 'Background job' }].slice(-MAX_JOBS);
    }
    case 'ended': {
      return list.some(j => j.id === e.id) ? list.filter(j => j.id !== e.id) : null;
    }
    case 'running': {
      const jobs = e.tasks.filter(t => t.taskType !== AGENT && t.agentType === null)
        .map(t => ({ id: t.id, description: t.description || list.find(j => j.id === t.id)?.description || 'Background job' }))
        .slice(-MAX_JOBS);
      const same = jobs.length === list.length && jobs.every((j, i) => j.id === list[i]?.id && j.description === list[i]?.description);
      return same ? null : jobs;
    }
    default:
      return null;
  }
}
