import { describe, expect, it } from 'vitest';
import type { SubagentInfo } from '@switchboard/protocol';
import { taskGlyph } from '../src/glyphs.ts';
import {
  runningLabel, runningSubagents, settledSubagents, shownState, subagentGlyph, subagentMeta, subagentsKey, subagentsSummary,
} from '../src/subagents.ts';

const agent = (id: string, extra: Partial<SubagentInfo> = {}): SubagentInfo => ({
  id, description: `Agent ${id}`, agentType: 'general-purpose', status: 'running', action: null, background: true, toolUses: 0,
  startedAt: '2026-12-09T10:00:00.000Z', endedAt: null, ...extra,
});

describe('subagent glyphs', () => {
  it('spin while running, then show how they ended, as the task glyphs do', () => {
    const shape = (g: { glyph: string; tone: string }) => [g.glyph, g.tone];
    expect(shape(subagentGlyph('running'))).toEqual(shape(taskGlyph('working')));
    expect(shape(subagentGlyph('completed'))).toEqual(shape(taskGlyph('idle')));
    expect(shape(subagentGlyph('failed'))).toEqual(shape(taskGlyph('failed')));
    expect(shape(subagentGlyph('stopped'))).toEqual(shape(taskGlyph('stopped')));
    expect(['running', 'completed', 'failed', 'stopped'].map(s => subagentGlyph(s as 'running').label)).toEqual(['Running', 'Done', 'Failed', 'Stopped']);
  });
});

describe('the running count', () => {
  it('counts only running subagents, and none when the task has no list', () => {
    expect(runningSubagents(undefined)).toBe(0);
    expect(runningSubagents({})).toBe(0);
    expect(runningSubagents({ subagents: [agent('a'), agent('b', { status: 'completed' }), agent('c')] })).toBe(2);
    expect(runningLabel(1)).toBe('1 subagent running');
    expect(runningLabel(3)).toBe('3 subagents running');
  });
});

describe('the list heading', () => {
  const list = [agent('a'), agent('b', { status: 'completed' }), agent('c', { status: 'failed' }), agent('d', { status: 'completed' })];

  it('counts each status, in a fixed order', () => {
    expect(subagentsSummary(list, true)).toBe('1 running · 2 done · 1 failed');
    expect(subagentsSummary([agent('a', { status: 'stopped' })], true)).toBe('1 stopped');
  });

  it('says they are still running once the task\'s turn has ended', () => {
    expect(subagentsSummary(list, false)).toBe('1 still running · 2 done · 1 failed');
    expect(subagentsSummary([agent('b', { status: 'completed' })], false)).toBe('1 done');
  });
});

describe('subagentMeta', () => {
  it('names a special agent type and the tool calls', () => {
    expect(subagentMeta(agent('a', { agentType: 'Explore', toolUses: 3 }))).toBe('Explore · 3 tools');
    expect(subagentMeta(agent('a', { toolUses: 1 }))).toBe('1 tool');
    expect(subagentMeta(agent('a', { agentType: null }))).toBe('');
  });
});

describe('subagentsKey', () => {
  it('changes when a subagent moves on or ends', () => {
    const before = subagentsKey([agent('a')]);
    expect(subagentsKey([agent('a', { action: 'Reading x' })])).not.toBe(before);
    expect(subagentsKey([agent('a', { status: 'completed' })])).not.toBe(before);
    expect(subagentsKey([agent('a')])).toBe(before);
  });
});

describe('the state a task shows', () => {
  const running = [agent('a'), agent('b', { status: 'completed' })];

  it('spins as "Subagents running" when its turn is over but background subagents run', () => {
    expect(shownState({ state: 'idle', subagents: running })).toBe('subagents');
    expect(shownState({ state: 'interrupted', subagents: running })).toBe('subagents');
    expect(taskGlyph('subagents')).toMatchObject({ glyph: 'spin', tone: 'accent', label: 'Subagents running' });
  });

  it('shows the done tick again once none run', () => {
    expect(shownState({ state: 'idle' })).toBe('idle');
    expect(shownState({ state: 'idle', subagents: [agent('a', { status: 'completed' }), agent('b', { status: 'stopped' })] })).toBe('idle');
  });

  it('keeps needs you, working and every ended state', () => {
    for (const state of ['waiting', 'working', 'starting', 'paused', 'stopped', 'failed', 'asleep', 'expired'] as const) {
      expect(shownState({ state, subagents: running })).toBe(state);
    }
  });

  it('counts the subagents of the tasks that show it, for a thread row', () => {
    expect(settledSubagents([
      { state: 'idle', subagents: [agent('a'), agent('b')] },
      { state: 'working', subagents: [agent('c')] },
      { state: 'waiting', subagents: [agent('d')] },
      { state: 'idle' },
    ])).toBe(2);
    expect(settledSubagents([])).toBe(0);
  });
});
