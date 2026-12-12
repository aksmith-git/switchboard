import type { TaskState } from '@switchboard/protocol';

// A thread row shows ONE status, the highest-priority of: needs you (the amber count), working (a spinner), waiting on a
// background job (the amber hourglass: the turn is over but Claude will go on), then the latest task's own glyph (the
// green tick when done). Idle with nothing else shows nothing. Pure (threadStatus.test.ts); ThreadTree draws it.

export type ThreadStatus =
  | { kind: 'needs'; count: number }
  | { kind: 'working' }
  | { kind: 'job'; count: number }
  | { kind: 'state'; state: TaskState }
  | { kind: 'none' };

export function threadStatus(needs: number, latest: TaskState | null, jobs: number): ThreadStatus {
  if (needs > 0) return { kind: 'needs', count: needs };
  if (latest === 'working' || latest === 'starting') return { kind: 'working' };
  if (jobs > 0) return { kind: 'job', count: jobs };
  if (latest) return { kind: 'state', state: latest };
  return { kind: 'none' };
}
