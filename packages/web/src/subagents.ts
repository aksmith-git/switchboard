import type { SubagentInfo, SubagentStatus, TaskInfo, TaskState } from '@switchboard/protocol';
import type { ShownState, TaskGlyph } from './glyphs.ts';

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

/** The states in which a task's turn is over but its process lives on, so background subagents can still be at work. */
const SETTLED: ReadonlySet<TaskState> = new Set(['idle', 'interrupted']);

/**
 * The state a task shows: 'subagents' (a spinner, "Subagents running") while its turn is over but background subagents
 * still run, so it does not read as done; otherwise its own state. Needs you, working and every ended state win (the
 * coordinator drops the list when the process ends, on stop included).
 */
export const shownState = (task: Pick<TaskInfo, 'state' | 'subagents'>): ShownState =>
  SETTLED.has(task.state) && runningSubagents(task) > 0 ? 'subagents' : task.state;

/** The subagents still running in tasks that show as 'subagents' (a thread row's spinner, the cat's working count). */
export const settledSubagents = (tasks: readonly Pick<TaskInfo, 'state' | 'subagents'>[]): number =>
  tasks.reduce((n, t) => n + (shownState(t) === 'subagents' ? runningSubagents(t) : 0), 0);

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
