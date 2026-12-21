import type { ApprovalInfo, Effort, StartTaskRequest, TaskMode } from '@switchboard/protocol';
import { START_TASK_TOOL } from '@switchboard/protocol';

// Reading an approval's tool input for its card, and building the answers to a question. Pure (approvals.test.ts).

export interface Question { question: string; header: string | null; options: { label: string; description: string | null }[]; multiSelect: boolean }
export interface Pick { selected: string[]; other: string }

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** The questions of an AskUserQuestion input, ignoring anything malformed. */
export function questionsOf(input: unknown): Question[] {
  const list = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(list)) return [];
  return list.flatMap((q: Record<string, unknown>) => {
    const question = str(q?.question);
    if (!question) return [];
    const options = Array.isArray(q.options)
      ? q.options.flatMap((o: Record<string, unknown>) => (str(o?.label) ? [{ label: o.label as string, description: str(o.description) }] : []))
      : [];
    return [{ question, header: str(q.header), options, multiSelect: q.multiSelect === true }];
  });
}

/** The answers for the coordinator: one string per question (several choices joined with ", "); typed text wins. */
export function buildAnswers(questions: readonly Question[], picks: Readonly<Record<string, Pick | undefined>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const q of questions) {
    const pick = picks[q.question];
    if (!pick) continue;
    const other = pick.other.trim();
    const chosen = q.multiSelect ? [...pick.selected, ...(other ? [other] : [])].join(', ') : other || pick.selected[0] || '';
    if (chosen) out[q.question] = chosen;
  }
  return out;
}

/**
 * A question card's unsent picks, as kept in the store's drafts (questionDraftKey) so they survive the card being
 * unmounted (another thread or tab) and a reload. Anything malformed reads as nothing picked.
 */
export function readPicks(raw: string | undefined): Record<string, Pick> {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out: Record<string, Pick> = {};
    for (const [q, p] of Object.entries(v as Record<string, unknown>)) {
      const { selected, other } = (p ?? {}) as { selected?: unknown; other?: unknown };
      if (!Array.isArray(selected) || typeof other !== 'string') continue;
      out[q] = { selected: selected.filter((s): s is string => typeof s === 'string'), other };
    }
    return out;
  } catch {
    return {};
  }
}

/** The picks to keep as a draft: '' (no draft) when nothing is picked or typed. */
export function writePicks(picks: Readonly<Record<string, Pick>>): string {
  const kept = Object.entries(picks).filter(([, p]) => p.selected.length > 0 || p.other !== '');
  return kept.length ? JSON.stringify(Object.fromEntries(kept)) : '';
}

/** The key event of Return in a question's own-answer box (not while an input method composes, nor a held key). */
export interface ReturnKey { key: string; isComposing: boolean; keyCode: number; repeat: boolean; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }

export const isAnswerKey = (e: ReturnKey): boolean =>
  e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && !e.repeat && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;

/**
 * What Return in question `from`'s own-answer box does: nothing while that question has no answer; answers the card
 * when every question has one; otherwise moves to the next question still without one (after `from`, wrapping).
 */
export function onReturn(questions: readonly Question[], picks: Readonly<Record<string, Pick | undefined>>, from: string):
  { kind: 'none' } | { kind: 'answer' } | { kind: 'next'; question: string } {
  const answered = buildAnswers(questions, picks);
  if (!(from in answered)) return { kind: 'none' };
  const i = questions.findIndex(q => q.question === from);
  const rest = [...questions.slice(i + 1), ...questions.slice(0, Math.max(i, 0))];
  const next = rest.find(q => !(q.question in answered));
  return next ? { kind: 'next', question: next.question } : { kind: 'answer' };
}

/** An ExitPlanMode input's plan text. */
export const planOf = (input: unknown): string => str((input as { plan?: unknown } | null)?.plan) ?? '';

/** What a permission card shows of the input: the command for a shell, the path for a file tool, else the JSON. */
export function inputPreview(toolName: string, input: unknown): string {
  const o = (input ?? {}) as Record<string, unknown>;
  if (str(o.command)) return o.command as string;
  const path = str(o.file_path) ?? str(o.path);
  if (path && toolName !== 'Write' && toolName !== 'Edit') return path;
  if (toolName === 'Write' && path) return `${path}\n\n${str(o.content) ?? ''}`;
  if (toolName === 'Edit' && path) return `${path}\n\n- ${str(o.old_string) ?? ''}\n+ ${str(o.new_string) ?? ''}`;
  return JSON.stringify(input, null, 2);
}

export function decisionText(a: ApprovalInfo): string {
  switch (a.state) {
    case 'allowed': return 'Approved';
    case 'denied': return a.note ? `Denied: ${a.note}` : 'Denied';
    case 'cancelled': return 'No longer needed';
    default: return 'Waiting for you';
  }
}

/** Whether the approval is a task asking to start another task (its start_task tool). */
export const isStartTask = (a: { toolName: string }): boolean => a.toolName === START_TASK_TOOL;

const MODES: readonly TaskMode[] = ['auto', 'bypass'];

/**
 * A start_task approval's request, or null when the input is not one (then the card falls back to the plain permission
 * card, which shows the JSON). The optional fields are dropped when malformed.
 */
export function startTaskOf(input: unknown): StartTaskRequest | null {
  const o = (input ?? {}) as Record<string, unknown>;
  const p = (o.parent ?? {}) as Record<string, unknown>;
  const machine = str(o.machine);
  const project = str(o.project);
  const prompt = str(o.prompt);
  const mode = MODES.find(m => m === o.mode);
  if (!machine || !project || prompt === null || !mode) return null;
  const parentMode = MODES.find(m => m === p.mode) ?? 'auto';
  return {
    ...(o.agent === 'codex' ? { agent: 'codex' as const } : {}),
    machine, project, mode, prompt,
    ...(str(o.title) ? { title: o.title as string } : {}),
    ...(str(o.model) ? { model: o.model as string } : {}),
    ...(str(o.effort) ? { effort: o.effort as Effort } : {}),
    parent: { id: str(p.id) ?? '', title: str(p.title) ?? 'a task', machine: str(p.machine) ?? '', project: str(p.project) ?? '', mode: parentMode },
    depth: typeof o.depth === 'number' ? o.depth : 1,
  };
}

/** The new task's name for one-line labels: its title, else the start of its prompt (one line, at most max characters). */
export function startTaskName(r: { title?: string; prompt: string }, max = 60): string {
  const text = (r.title?.trim() || r.prompt.trim().split('\n')[0] || '').replace(/\s+/g, ' ');
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** "Asked by Fix the login on pc/demo". */
export function startTaskAsker(r: { parent: StartTaskRequest['parent'] }): string {
  const where = r.parent.machine && r.parent.project ? ` on ${r.parent.machine}/${r.parent.project}` : '';
  return `Asked by ${r.parent.title}${where}`;
}

/** The closed card's line: "Started", "Refused: <note>", or decisionText's for the rest. */
export function startTaskDecision(a: ApprovalInfo): string {
  if (a.state === 'allowed') return 'Started';
  if (a.state === 'denied') return a.note ? `Refused: ${a.note}` : 'Refused';
  return decisionText(a);
}

/**
 * Who asks, when it is one of the task's subagents rather than the task itself: "Subagent “Check the locks” asks", by
 * the description it had when it asked, else as the task's list has it now, else "A subagent asks". Null for the task's
 * own requests.
 */
export function askedBy(a: { agentId?: string; agentName?: string | null }, subagents: readonly { id: string; description: string }[] = []): string | null {
  if (!a.agentId) return null;
  const name = a.agentName || subagents.find(s => s.id === a.agentId)?.description;
  return name ? `Subagent “${name}” asks` : 'A subagent asks';
}

/** The open approvals a task's subagents are waiting on, by subagent id (the first one each, oldest first). */
export function subagentAsks(open: readonly ApprovalInfo[]): ReadonlyMap<string, ApprovalInfo> {
  const out = new Map<string, ApprovalInfo>();
  for (const a of open) if (a.agentId && a.state === 'pending' && !out.has(a.agentId)) out.set(a.agentId, a);
  return out;
}
