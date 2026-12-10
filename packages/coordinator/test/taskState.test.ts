import { describe, expect, it } from 'vitest';
import type { TaskState } from '@switchboard/protocol';
import { isLive, isRunning, messageAction, nextState, threadWorthy, type TaskTrigger } from '../src/taskState.ts';

function walk(start: TaskState, triggers: TaskTrigger[]): Array<TaskState | null> {
  const out: Array<TaskState | null> = [];
  let s: TaskState | null = start;
  for (const t of triggers) { s = s === null ? null : nextState(s, t); out.push(s); }
  return out;
}

describe('task states', () => {
  it('follows a normal task with an approval', () => {
    expect(walk('queued', ['spawned', 'turn_started', 'approval_opened', 'approvals_cleared', 'turn_done', 'ended']))
      .toEqual(['starting', 'working', 'waiting', 'working', 'idle', 'asleep']);
  });

  it('resumes from every resting state', () => {
    for (const s of ['asleep', 'stopped', 'interrupted', 'failed', 'expired'] as const) {
      expect(nextState(s, 'spawned')).toBe('starting');
      expect(nextState(s, 'queued')).toBe('queued');
    }
  });

  it('handles failures, limits, holds and a process start with no prompt', () => {
    expect(nextState('working', 'rate_limited')).toBe('paused');
    expect(nextState('paused', 'turn_done')).toBe('paused');
    expect(nextState('paused', 'turn_started')).toBe('working');
    expect(nextState('waiting', 'lost')).toBe('interrupted');
    expect(nextState('starting', 'failed')).toBe('failed');
    expect(nextState('held', 'expired')).toBe('expired');
    expect(nextState('held', 'spawned')).toBe('starting');
    expect(nextState('starting', 'ready')).toBe('idle');
    expect(nextState('working', 'undelivered')).toBe('idle');
  });

  it('refuses transitions that make no sense', () => {
    expect(nextState('asleep', 'turn_done')).toBeNull();
    expect(nextState('queued', 'approval_opened')).toBeNull();
    expect(nextState('stopped', 'stopped')).toBeNull();
  });

  it('classifies states', () => {
    expect(['starting', 'working', 'waiting', 'idle', 'paused'].every(s => isLive(s as TaskState))).toBe(true);
    expect(isLive('asleep')).toBe(false);
    expect(isRunning('idle')).toBe(false);
    expect(isRunning('waiting')).toBe(true);
    expect(messageAction('idle')).toBe('send');
    expect(messageAction('waiting')).toBe('send');
    expect(messageAction('starting')).toBe('refuse');
    expect(messageAction('queued')).toBe('refuse');
    expect(messageAction('interrupted')).toBe('resume');
    expect(threadWorthy('working')).toBe(false);
    expect(threadWorthy('failed')).toBe(true);
  });
});
