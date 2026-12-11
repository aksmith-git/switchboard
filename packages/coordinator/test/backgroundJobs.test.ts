import { describe, expect, it } from 'vitest';
import type { BackgroundJobInfo } from '@switchboard/protocol';
import type { BackgroundEvent } from '../src/claude/lines.ts';
import { parseLine } from '../src/claude/lines.ts';
import { applyJobs } from '../src/backgroundJobs.ts';

const fold = (events: BackgroundEvent[], from: BackgroundJobInfo[] = []) =>
  events.reduce((list, e) => applyJobs(list, e) ?? list, from);
const started = (id: string, extra: Partial<Extract<BackgroundEvent, { type: 'started' }>> = {}): BackgroundEvent =>
  ({ type: 'started', id, taskType: 'local_bash', description: `job ${id}`, agentType: null, background: true, ...extra });

describe('applyJobs', () => {
  it('follows the lines Claude Code 2.1.319 sent for a background Bash (probed): the list, then started, ended, the empty list', () => {
    const lines = [
      '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"b1","run_id":"r","task_type":"local_bash","description":"Sleep 10"}]}',
      '{"type":"system","subtype":"task_started","task_id":"b1","tool_use_id":"t","description":"Sleep 10","is_backgrounded":true,"task_type":"local_bash"}',
      '{"type":"system","subtype":"task_updated","task_id":"b1","patch":{"status":"completed","end_time":1}}',
      '{"type":"system","subtype":"task_notification","task_id":"b1","tool_use_id":"t","status":"completed","summary":"done"}',
      '{"type":"system","subtype":"background_tasks_changed","tasks":[]}',
    ].map(parseLine).flatMap(p => (p.kind === 'background' ? [p.event] : []));
    let list: BackgroundJobInfo[] = [];
    const seen: number[] = [];
    for (const e of lines) { list = applyJobs(list, e) ?? list; seen.push(list.length); }
    expect(seen).toEqual([1, 1, 0, 0, 0]);
  });

  it('adds a started background job once, and ignores foreground tasks and subagents', () => {
    expect(fold([started('a'), started('a')])).toEqual([{ id: 'a', description: 'job a' }]);
    expect(applyJobs([], started('f', { background: false }))).toBeNull();
    expect(applyJobs([], started('g', { taskType: 'local_agent', agentType: 'Explore' }))).toBeNull();
  });

  it('removes a job when it ends, however it ended', () => {
    const one = fold([started('a'), started('b')]);
    expect(fold([{ type: 'ended', id: 'a', status: 'stopped', summary: null }], one).map(j => j.id)).toEqual(['b']);
    expect(applyJobs(one, { type: 'ended', id: 'zzz', status: 'completed', summary: null })).toBeNull();
  });

  it('takes the full list as the truth, without the subagents in it', () => {
    const list = fold([started('a')]);
    const running: BackgroundEvent = { type: 'running', tasks: [
      { id: 'b', taskType: 'local_bash', description: 'two', agentType: null },
      { id: 'x', taskType: 'local_agent', description: 'agent', agentType: 'Explore' },
    ] };
    expect(applyJobs(list, running)).toEqual([{ id: 'b', description: 'two' }]);
    expect(applyJobs([{ id: 'b', description: 'two' }], running)).toBeNull();
    expect(applyJobs(list, { type: 'running', tasks: [] })).toEqual([]);
  });
});
