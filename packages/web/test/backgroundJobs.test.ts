import { describe, expect, it } from 'vitest';
import type { BackgroundJobInfo } from '@switchboard/protocol';
import { anyWaiting, jobsKey, jobsOf, waitingJobs, waitingLabel, waitingText } from '../src/backgroundJobs.ts';

const job = (id: string, description = `Job ${id}`): BackgroundJobInfo => ({ id, description });

describe('background jobs', () => {
  it('counts a task\'s jobs, none when the field is absent', () => {
    expect(jobsOf(undefined)).toEqual([]);
    expect(waitingJobs({})).toBe(0);
    expect(waitingJobs({ backgroundJobs: [job('a'), job('b')] })).toBe(2);
    expect(anyWaiting([{}, { backgroundJobs: [job('a')] }, { backgroundJobs: [job('b'), job('c')] }])).toBe(3);
  });

  it('words the label and the pane line', () => {
    expect(waitingLabel(1)).toBe('Waiting on a background job');
    expect(waitingLabel(3)).toBe('Waiting on 3 background jobs');
    expect(waitingText([])).toBe('');
    expect(waitingText([job('a', 'Sleep 10')])).toBe('Waiting on a background job: Sleep 10');
    expect(waitingText([job('a'), job('b')])).toBe('Waiting on 2 background jobs');
    expect(jobsKey([job('a'), job('b')])).toBe('a|b');
  });
});
