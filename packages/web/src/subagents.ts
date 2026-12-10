import type { SubagentInfo, SubagentStatus, TaskInfo } from '@switchboard/protocol';
import type { TaskGlyph } from './glyphs.ts';

// A task's subagents (TaskInfo.subagents, from the coordinator): the task view's list and the count badge on task
// rows. Pure (subagents.test.ts); SubagentList and SubagentBadge draw them.

const GLYPHS: Record<SubagentStatus, TaskGlyph> = {
  running: { glyph: 'spin', tone: 'accent', text: 'muted', label: 'Running' },
  completed: { glyph: 'check', tone: 'ok', text: 'ok', label: 'Done' },
  failed: { glyph: 'x', tone: 'err', text: 'err', label: 'Failed' },
  stopped: { glyph: 'square', tone: 'muted', text: 'muted', label: 'Stopped' },
};

export const subagentGlyph = (s: SubagentStatus): TaskGlyph => GLYPHS[s];

export const subagentsOf = (task: Pick<TaskInfo, 'subagents'> | undefined): readonly SubagentInfo[] => task?.subagents ?? [];

export const runningSubagents = (task: Pick<TaskInfo, 'subagents'> | undefined): number =>
  subagentsOf(task).filter(s => s.status === 'running').length;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The badge's label: "1 subagent running", "3 subagents running". */
export const runningLabel = (n: number): string => `${plural(n, 'subagent')} running`;

/**
 * The list's heading: how many run and how the others ended ("2 running · 1 done · 1 failed"). When the task's turn
 * has ended they are "still running", so the task does not read as finished.
 */
export function subagentsSummary(list: readonly SubagentInfo[], taskBusy: boolean): string {
  const count = (s: SubagentStatus) => list.filter(x => x.status === s).length;
  const running = count('running');
  return [
    running ? `${running} ${taskBusy ? 'running' : 'still running'}` : '',
    count('completed') ? `${count('completed')} done` : '',
    count('failed') ? `${count('failed')} failed` : '',
    count('stopped') ? `${count('stopped')} stopped` : '',
  ].filter(Boolean).join(' · ');
}

/** The faint detail beside a subagent's name: its agent type and its tool calls ("Explore · 3 tools"). */
export function subagentMeta(s: SubagentInfo): string {
  return [s.agentType && s.agentType !== 'general-purpose' ? s.agentType : '', s.toolUses ? plural(s.toolUses, 'tool') : '']
    .filter(Boolean).join(' · ');
}

/** What changes the list's look, for the transcript's stick-to-bottom key. */
export const subagentsKey = (list: readonly SubagentInfo[]): string =>
  list.map(s => `${s.id}:${s.status}:${s.toolUses}:${s.action ?? ''}`).join('|');
