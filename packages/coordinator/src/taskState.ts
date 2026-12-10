import type { TaskState } from '@switchboard/protocol';

/**
 * spawned: a process is being started · ready: it started with nothing to send · turn_started: a message was sent ·
 * undelivered: that message never reached Claude · approval_opened / approvals_cleared · turn_done: a result arrived ·
 * rate_limited: usage limit · ended: the process exited cleanly (or was stopped for being idle) · failed: it exited
 * with an error · lost: it vanished (runner restart, reboot, kill) · stopped: the user or the router stopped it ·
 * queued / held: waiting for a slot / for the machine · expired: held too long.
 */
export type TaskTrigger =
  | 'spawned' | 'ready' | 'turn_started' | 'undelivered' | 'approval_opened' | 'approvals_cleared' | 'turn_done'
  | 'rate_limited' | 'ended' | 'failed' | 'lost' | 'stopped' | 'queued' | 'held' | 'expired';

const ENDINGS = { ended: 'asleep', failed: 'failed', lost: 'interrupted', stopped: 'stopped' } as const;
const RESTART = { spawned: 'starting', queued: 'queued', held: 'held' } as const;

const TABLE: Record<TaskState, Partial<Record<TaskTrigger, TaskState>>> = {
  queued: { spawned: 'starting', queued: 'queued', held: 'held', stopped: 'stopped', expired: 'expired' },
  held: { spawned: 'starting', queued: 'queued', held: 'held', stopped: 'stopped', expired: 'expired' },
  starting: { ready: 'idle', turn_started: 'working', ...ENDINGS },
  working: {
    turn_started: 'working', undelivered: 'idle', approval_opened: 'waiting', approvals_cleared: 'working',
    turn_done: 'idle', rate_limited: 'paused', ...ENDINGS,
  },
  waiting: {
    turn_started: 'waiting', undelivered: 'waiting', approval_opened: 'waiting', approvals_cleared: 'working',
    turn_done: 'idle', rate_limited: 'paused', ...ENDINGS,
  },
  idle: { turn_started: 'working', rate_limited: 'paused', ...ENDINGS },
  paused: { turn_started: 'working', undelivered: 'paused', turn_done: 'paused', rate_limited: 'paused', ...ENDINGS },
  asleep: { ...RESTART },
  stopped: { ...RESTART },
  interrupted: { ...RESTART },
  failed: { ...RESTART },
  expired: { ...RESTART },
};

/** The state after a trigger, or null when the trigger does not apply in this state. */
export function nextState(state: TaskState, trigger: TaskTrigger): TaskState | null {
  return TABLE[state][trigger] ?? null;
}

/** A claude process exists for the task. */
export function isLive(state: TaskState): boolean {
  return state === 'starting' || state === 'working' || state === 'waiting' || state === 'idle' || state === 'paused';
}

/** Holds one of the machine's running slots. */
export function isRunning(state: TaskState): boolean {
  return state === 'starting' || state === 'working' || state === 'waiting';
}

/** What a new message does: goes to the live process, resumes the session, or is refused for now. */
export function messageAction(state: TaskState): 'send' | 'resume' | 'refuse' {
  if (state === 'working' || state === 'waiting' || state === 'idle' || state === 'paused') return 'send';
  if (state === 'starting' || state === 'queued' || state === 'held') return 'refuse';
  return 'resume';
}

/** States worth a line in the thread (the task card changes); working and starting are not. */
export function threadWorthy(state: TaskState): boolean {
  return ['idle', 'waiting', 'failed', 'interrupted', 'paused', 'stopped', 'expired', 'queued', 'held'].includes(state);
}
