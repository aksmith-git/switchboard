import type { ApprovalInfo } from '@switchboard/protocol';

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
