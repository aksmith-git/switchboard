import type { BackgroundJobInfo } from '@switchboard/protocol';
import { waitingLabel } from '../backgroundJobs.ts';
import { Icon } from './Icons.tsx';

/**
 * "Waiting on a background job": a still hourglass (the model is not working, so no spinner) on a task's tab and rows. It is
 * an image with a label and a tooltip, so it does not rely on colour.
 */
export function JobBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  const label = waitingLabel(count);
  return (
    <span className="job-badge" role="img" aria-label={label} title={label} data-testid="job-badge">
      <Icon name="hourglass" size={13} />
    </span>
  );
}

/**
 * At the bottom of the task's pane, after the transcript's "Turn done": what the task waits for (a polite live region, so
 * it is announced when it starts and goes when the job ends).
 */
export function WaitingLine({ jobs }: { jobs: readonly BackgroundJobInfo[] }) {
  return (
    <div className="job-line" data-key="jobs" data-testid="job-line" role="status">
      {jobs.length > 0 && (
        <>
          <Icon name="hourglass" size={13} />
          <span className="job-line-text">
            {jobs.length === 1 ? <>Waiting on a background job: <span className="mono">{jobs[0].description}</span></> : waitingLabel(jobs.length)}
          </span>
          <span className="job-line-note">Resumes when it finishes</span>
        </>
      )}
    </div>
  );
}
