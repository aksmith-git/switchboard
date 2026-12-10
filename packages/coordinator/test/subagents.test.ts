import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SubagentInfo } from '@switchboard/protocol';
import { parseLine, type BackgroundEvent } from '../src/claude/lines.ts';
import { applyBackground, endedNotice, MAX_SUBAGENTS, runningCount, withoutEnded } from '../src/subagents.ts';

const FIXTURES = resolve(import.meta.dirname, '../../../testing/fixtures/claude');
const AT = '2026-12-09T10:00:00.000Z';
const LATER = '2026-12-09T10:01:00.000Z';

function recorded(name: string): BackgroundEvent[] {
  return readFileSync(join(FIXTURES, `probe-${name}.jsonl`), 'utf8').split('\n').filter(Boolean).map(parseLine)
    .flatMap(p => (p.kind === 'background' ? [p.event] : []));
}

/** Folds the events in order; also returns the ones that ended. */
function fold(events: BackgroundEvent[], from: SubagentInfo[] = [], at = AT): { list: SubagentInfo[]; ended: string[] } {
  let list = from;
  const ended: string[] = [];
  for (const e of events) {
    const change = applyBackground(list, e, at);
    if (!change) continue;
    list = change.list;
    if (change.ended) ended.push(endedNotice(change.ended));
  }
  return { list, ended };
}

const started = (id: string, extra: Partial<Extract<BackgroundEvent, { type: 'started' }>> = {}): BackgroundEvent =>
  ({ type: 'started', id, taskType: 'local_agent', description: `Agent ${id}`, agentType: 'general-purpose', background: true, ...extra });

describe('applyBackground', () => {
  it('follows two recorded background subagents from start to their reports', () => {
    const events = recorded('subagents-background');
    const firstEnd = events.findIndex(e => e.type === 'ended');
    const running = fold(events.slice(0, firstEnd)).list;
    expect(running.map(s => [s.description, s.status, s.action, s.toolUses])).toEqual([
      ['Read a.txt contents', 'running', 'Reading a.txt', 1],
      ['Run echo hello command', 'running', 'Running Run echo hello', 1],
    ]);
    expect(runningCount(running)).toBe(2);
    const { list, ended } = fold(events.slice(firstEnd), running, LATER);
    expect(list.map(s => [s.id, s.status, s.endedAt])).toEqual([['a00fe0aa86c2d6ef0', 'completed', LATER], ['a1d8553de853af455', 'completed', LATER]]);
    // The report's first line replaces the last step.
    expect(list[0].action).toBe('The file exists. Its full content is a single line:');
    expect(ended).toEqual(['Subagent “Run echo hello command” finished', 'Subagent “Read a.txt contents” finished']);
    expect(runningCount(list)).toBe(0);
  });

  it('follows a recorded foreground subagent', () => {
    const { list, ended } = fold(recorded('subagents-foreground'));
    expect(list).toEqual([{
      id: 'ac82a354b93454575', description: 'Count text files', agentType: 'general-purpose', status: 'completed',
      action: 'The directory contains 2 `*.txt` files: `a.txt` and `b.txt`.', background: false, toolUses: 2, startedAt: AT, endedAt: AT,
    }]);
    expect(ended).toHaveLength(1);
  });

  it('ignores background Bash commands and lines about tasks it does not know', () => {
    expect(applyBackground([], started('bg1', { taskType: 'local_bash', agentType: null }), AT)).toBeNull();
    expect(applyBackground([], { type: 'ended', id: 'x', status: 'completed', summary: 'done' }, AT)).toBeNull();
    expect(applyBackground([], { type: 'progress', id: 'x', description: 'Running ls', agentType: null, toolUses: 1 }, AT)).toBeNull();
    expect(applyBackground([], { type: 'running', tasks: [{ id: 'b', taskType: 'local_bash', description: 'sleep', agentType: null }] }, AT)).toBeNull();
  });

  it('adds a running subagent it missed (a restarted coordinator) from its progress or the running list', () => {
    const fromProgress = applyBackground([], { type: 'progress', id: 'a1', description: 'Reading x.ts', agentType: 'Explore', toolUses: 3 }, AT);
    expect(fromProgress?.list).toEqual([expect.objectContaining({ id: 'a1', status: 'running', action: 'Reading x.ts', toolUses: 3, agentType: 'Explore' })]);
    const fromList = applyBackground(fromProgress!.list, { type: 'running', tasks: [
      { id: 'a1', taskType: 'local_agent', description: 'One', agentType: 'Explore' },
      { id: 'a2', taskType: 'local_agent', description: 'Two', agentType: 'general-purpose' },
    ] }, AT);
    expect(fromList?.list.map(s => s.id)).toEqual(['a1', 'a2']);
  });

  it('maps the end statuses, and keeps the first end', () => {
    const list = fold([started('a'), started('b'), started('c')]).list;
    const { list: done, ended } = fold([
      { type: 'ended', id: 'a', status: 'failed', summary: null },
      { type: 'ended', id: 'b', status: 'killed', summary: null },
      { type: 'ended', id: 'c', status: 'something new', summary: '\n\nIt broke.\nMore.' },
      { type: 'ended', id: 'a', status: 'completed', summary: 'Late report' },
    ], list);
    expect(done.map(s => [s.status, s.action])).toEqual([['failed', 'Late report'], ['stopped', null], ['failed', 'It broke.']]);
    expect(ended).toEqual(['Subagent “Agent a” failed', 'Subagent “Agent b” was stopped', 'Subagent “Agent c” failed']);
  });

  it('changes nothing for a repeated step, and ignores progress after the end', () => {
    const list = fold([started('a'), { type: 'progress', id: 'a', description: 'Reading x', agentType: null, toolUses: 1 }]).list;
    expect(applyBackground(list, { type: 'progress', id: 'a', description: 'Reading x', agentType: null, toolUses: 1 }, AT)).toBeNull();
    const ended = fold([{ type: 'ended', id: 'a', status: 'completed', summary: null }], list).list;
    expect(applyBackground(ended, { type: 'progress', id: 'a', description: 'Reading y', agentType: null, toolUses: 2 }, AT)).toBeNull();
  });

  it(`keeps at most ${MAX_SUBAGENTS}, dropping the oldest ended ones first`, () => {
    let list = fold(Array.from({ length: MAX_SUBAGENTS }, (_, i) => started(`a${i}`))).list;
    list = fold([{ type: 'ended', id: 'a3', status: 'completed', summary: null }, { type: 'ended', id: 'a5', status: 'completed', summary: null }], list).list;
    list = fold([started('new1'), started('new2'), started('new3')], list).list;
    expect(list).toHaveLength(MAX_SUBAGENTS + 1);
    expect(list.map(s => s.id)).not.toContain('a3');
    expect(list.map(s => s.id)).not.toContain('a5');
    expect(runningCount(list)).toBe(MAX_SUBAGENTS + 1);
  });
});

describe('withoutEnded', () => {
  it('keeps the running ones, or says nothing changed', () => {
    const list = fold([started('a'), started('b'), { type: 'ended', id: 'a', status: 'completed', summary: null }]).list;
    expect(withoutEnded(list)?.map(s => s.id)).toEqual(['b']);
    expect(withoutEnded(withoutEnded(list)!)).toBeNull();
    expect(runningCount(undefined)).toBe(0);
  });
});
