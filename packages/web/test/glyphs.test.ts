import { describe, expect, it } from 'vitest';
import type { MachineState, TaskState } from '@switchboard/protocol';
import { machineGlyph, runningGlyph, taskGlyph } from '../src/glyphs.ts';

describe('the running count glyph', () => {
  it('spins only while the count is above 0; at 0 it is a still, faint ring', () => {
    expect(runningGlyph(0)).toEqual({ glyph: 'ring', tone: 'faint', text: 'muted', label: 'Nothing running' });
    expect(runningGlyph(1)).toEqual(taskGlyph('working'));
    expect(runningGlyph(3).glyph).toBe('spin');
    expect(runningGlyph(-1).glyph).not.toBe('spin');
  });
});

describe('task glyphs (HANDOFF-B §5 States)', () => {
  it('draws each state as the design says', () => {
    const table: Record<TaskState, [string, string, string]> = {
      queued: ['ring', 'faint', 'Queued'],
      held: ['pause', 'faint', 'Held'],
      starting: ['spin', 'muted', 'Starting'],
      working: ['spin', 'accent', 'Working'],
      waiting: ['dot', 'warn', 'Needs you'],
      idle: ['check', 'ok', 'Done'],
      asleep: ['moon', 'faint', 'Asleep'],
      stopped: ['square', 'muted', 'Stopped'],
      interrupted: ['ban', 'muted', 'Interrupted'],
      failed: ['x', 'err', 'Failed'],
      paused: ['pause', 'warn', 'Paused · limit'],
      expired: ['clock', 'faint', 'Expired'],
    };
    for (const [state, [glyph, tone, label]] of Object.entries(table)) {
      expect({ state, ...taskGlyph(state as TaskState) }).toMatchObject({ state, glyph, tone, label });
    }
  });

  it('writes Needs you and Paused in warn, Done in ok and Failed in err; the rest muted', () => {
    expect(taskGlyph('waiting').text).toBe('warn');
    expect(taskGlyph('paused').text).toBe('warn');
    expect(taskGlyph('idle').text).toBe('ok');
    expect(taskGlyph('failed').text).toBe('err');
    expect(taskGlyph('working').text).toBe('muted');
  });
});

describe('machine glyphs', () => {
  it('draws each state as a dot or a ring', () => {
    const table: Record<MachineState, [string, string]> = {
      online: ['dot', 'ok'], connecting: ['ring', 'accent'], offline: ['ring', 'faint'],
      needs_login: ['dot', 'warn'], incompatible: ['ring', 'err'], unauthorized: ['dot', 'err'],
    };
    for (const [state, [shape, tone]] of Object.entries(table)) {
      expect({ state, ...machineGlyph(state as MachineState) }).toMatchObject({ state, shape, tone });
    }
  });

  it('shows every machine as offline while the app is offline, keeping the last known state in the label', () => {
    expect(machineGlyph('online', false)).toEqual({ shape: 'ring', tone: 'faint', label: 'Online (last known)' });
  });
});
