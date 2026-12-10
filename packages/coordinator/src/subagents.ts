// A task's subagents, folded from Claude's background task lines (lines.ts BackgroundEvent). Pure (subagents.test.ts);
// TaskService keeps one list per task in memory and puts it on TaskInfo.
import type { SubagentInfo, SubagentStatus } from '@switchboard/protocol';
import type { BackgroundEvent } from './claude/lines.ts';
import { oneLine } from './claude/events.ts';

/** At most this many are kept per task: the oldest ended ones go first. */
export const MAX_SUBAGENTS = 20;

/** Claude's task_type for a subagent (a background Bash is local_bash). */
const AGENT = 'local_agent';

function endStatus(status: string): Exclude<SubagentStatus, 'running'> {
  if (status === 'completed') return 'completed';
  if (status === 'stopped' || status === 'killed' || status === 'cancelled') return 'stopped';
  return 'failed';
}

function fresh(id: string, description: string, agentType: string | null, background: boolean, at: string): SubagentInfo {
  return { id, description: description || 'Subagent', agentType, status: 'running', action: null, background, toolUses: 0, startedAt: at, endedAt: null };
}

/** Drops the oldest ended subagents while the list is longer than MAX_SUBAGENTS (running ones always stay). */
function capped(list: SubagentInfo[]): SubagentInfo[] {
  let over = list.length - MAX_SUBAGENTS;
  if (over <= 0) return list;
  const out: SubagentInfo[] = [];
  for (const s of list) {
    if (over > 0 && s.status !== 'running') over--;
    else out.push(s);
  }
  return out;
}

export interface SubagentChange {
  list: SubagentInfo[];
  /** The subagent that ended with this line (it was running before), for the transcript's notice. */
  ended: SubagentInfo | null;
}

/**
 * The list after one background line, or null when the line changes nothing (not a subagent, or nothing new). Lines
 * about a subagent the list does not have yet (the coordinator restarted mid-run) add it when they say it is an agent.
 */
export function applyBackground(list: readonly SubagentInfo[], e: BackgroundEvent, at: string): SubagentChange | null {
  const index = e.type === 'running' ? -1 : list.findIndex(s => s.id === e.id);
  const current = index >= 0 ? list[index] : null;
  const put = (s: SubagentInfo): SubagentInfo[] => (index >= 0 ? list.map((x, i) => (i === index ? s : x)) : capped([...list, s]));
  switch (e.type) {
    case 'started':
      if (e.taskType !== AGENT && e.agentType === null) return null;
      return { list: put(fresh(e.id, e.description, e.agentType, e.background, at)), ended: null };
    case 'progress': {
      const base = current ?? (e.agentType !== null ? fresh(e.id, e.description ?? '', e.agentType, true, at) : null);
      if (!base || base.status !== 'running') return null;
      const next = { ...base, action: e.description ? oneLine(e.description, 200) : base.action, toolUses: e.toolUses ?? base.toolUses };
      if (current && next.action === current.action && next.toolUses === current.toolUses) return null;
      return { list: put(next), ended: null };
    }
    case 'ended': {
      if (!current) return null;
      const report = e.summary ? oneLine(e.summary.split('\n').find(l => l.trim()) ?? '', 200) : '';
      const wasRunning = current.status === 'running';
      const next: SubagentInfo = {
        ...current,
        status: wasRunning ? endStatus(e.status) : current.status,
        endedAt: current.endedAt ?? at,
        action: report || current.action,
      };
      if (!wasRunning && next.action === current.action) return null;
      return { list: put(next), ended: wasRunning ? next : null };
    }
    case 'running': {
      const known = new Set(list.map(s => s.id));
      const added = e.tasks.filter(t => !known.has(t.id) && (t.taskType === AGENT || t.agentType !== null))
        .map(t => fresh(t.id, t.description, t.agentType, true, at));
      return added.length ? { list: capped([...list, ...added]), ended: null } : null;
    }
  }
}

export const runningCount = (list: readonly SubagentInfo[] | undefined): number => (list ?? []).filter(s => s.status === 'running').length;

/** The user sent a message: the ended subagents of earlier turns leave the list. Null when none had ended. */
export function withoutEnded(list: readonly SubagentInfo[]): SubagentInfo[] | null {
  const kept = list.filter(s => s.status === 'running');
  return kept.length === list.length ? null : kept;
}

/** The transcript's line for a subagent that ended. */
export function endedNotice(s: SubagentInfo): string {
  const verb = s.status === 'completed' ? 'finished' : s.status === 'stopped' ? 'was stopped' : 'failed';
  return `Subagent “${oneLine(s.description, 120)}” ${verb}`;
}
