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
