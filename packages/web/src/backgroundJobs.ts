import type { BackgroundJobInfo, TaskInfo } from '@switchboard/protocol';

// A task's background jobs (TaskInfo.backgroundJobs, from the coordinator): a Bash run in the background that Claude waits
// on. The task's turn is over, so it reads as idle, but it will go on when the job finishes. This is not "working" (nothing
// is being thought or run by the model), so it is drawn as a still hourglass, never a spinner. Pure (backgroundJobs.test.ts).

export const jobsOf = (task: Pick<TaskInfo, 'backgroundJobs'> | undefined): readonly BackgroundJobInfo[] => task?.backgroundJobs ?? [];

export const waitingJobs = (task: Pick<TaskInfo, 'backgroundJobs'> | undefined): number => jobsOf(task).length;

/** Any of the tasks waits on a background job (a thread row's badge). */
export const anyWaiting = (tasks: readonly Pick<TaskInfo, 'backgroundJobs'>[]): number => tasks.reduce((n, t) => n + waitingJobs(t), 0);

/** The badge's label: "Waiting on a background job", "Waiting on 2 background jobs". */
export const waitingLabel = (n: number): string => (n === 1 ? 'Waiting on a background job' : `Waiting on ${n} background jobs`);

/** The pane's line: the label, then what the job is ("Waiting on a background job: Sleep 10 seconds"), or the count for several. */
export function waitingText(jobs: readonly BackgroundJobInfo[]): string {
  if (jobs.length === 0) return '';
  return jobs.length === 1 ? `${waitingLabel(1)}: ${jobs[0].description}` : `${waitingLabel(jobs.length)}`;
}

/** What changes the line's look, for the transcript's stick-to-bottom key. */
export const jobsKey = (jobs: readonly BackgroundJobInfo[]): string => jobs.map(j => j.id).join('|');
