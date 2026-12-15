import { describe, expect, it } from 'vitest';
import { threadStatus } from '../src/threadStatus.ts';

describe('a thread row has one status', () => {
  it('needs you beats everything', () => {
    expect(threadStatus(2, 'working', 1)).toEqual({ kind: 'needs', count: 2 });
  });
  it('working beats a background job and the tick', () => {
    expect(threadStatus(0, 'working', 1)).toEqual({ kind: 'working' });
    expect(threadStatus(0, 'starting', 0)).toEqual({ kind: 'working' });
  });
  it('a background job replaces the done tick (never both)', () => {
    expect(threadStatus(0, 'idle', 1)).toEqual({ kind: 'job', count: 1 });
  });
  it('background subagents after the turn spin: below needs you and working, above a background job', () => {
    expect(threadStatus(0, 'idle', 1, 2)).toEqual({ kind: 'subagents', count: 2 });
    expect(threadStatus(0, 'working', 0, 1)).toEqual({ kind: 'working' });
    expect(threadStatus(1, 'idle', 0, 1)).toEqual({ kind: 'needs', count: 1 });
    expect(threadStatus(0, 'idle', 0, 0)).toEqual({ kind: 'state', state: 'idle' });
  });
  it('done shows the tick; no tasks shows nothing', () => {
    expect(threadStatus(0, 'idle', 0)).toEqual({ kind: 'state', state: 'idle' });
    expect(threadStatus(0, null, 0)).toEqual({ kind: 'none' });
  });
});
