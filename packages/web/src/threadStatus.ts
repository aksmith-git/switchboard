import type { TaskState } from '@switchboard/protocol';

// A thread row shows ONE status, the highest-priority of: needs you (the amber count), working (a spinner), background
// subagents still running after a task's turn ended (the spinner too: the work goes on), waiting on a background job (the
// amber hourglass: the turn is over but Claude will go on), then the latest task's own glyph (the green tick when done).
// Idle with nothing else shows nothing. Pure (threadStatus.test.ts); ThreadTree draws it.

export type ThreadStatus =
  | { kind: 'needs'; count: number }
  | { kind: 'working' }
  | { kind: 'subagents'; count: number }
  | { kind: 'job'; count: number }
  | { kind: 'state'; state: TaskState }
  | { kind: 'none' };

/** `agents`: the thread's tasks' background subagents still running after their turn (subagents.ts settledSubagents). */
export function threadStatus(needs: number, latest: TaskState | null, jobs: number, agents = 0): ThreadStatus {
  if (needs > 0) return { kind: 'needs', count: needs };
  if (latest === 'working' || latest === 'starting') return { kind: 'working' };
  if (agents > 0) return { kind: 'subagents', count: agents };
  if (jobs > 0) return { kind: 'job', count: jobs };
  if (latest) return { kind: 'state', state: latest };
  return { kind: 'none' };
}
