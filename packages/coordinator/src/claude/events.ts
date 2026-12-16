import { START_TASK_TOOL, type TaskEventBody } from '@switchboard/protocol';
import { DEFAULT_OWNER, type Owner } from '../owner.ts';
import { clip, type ClaudeLine } from './lines.ts';

type J = Record<string, unknown>;

export function oneLine(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

function firstQuestion(input: J): string | null {
  const q = Array.isArray(input.questions) ? (input.questions[0] as unknown) : null;
  return q !== null && typeof q === 'object' && typeof (q as J).question === 'string' ? ((q as J).question as string) : null;
}

/** "Bash: npm test", "Write: src/a.ts" … for cards, approvals and the task's last action. */
export function summarizeTool(name: string, input: unknown): string {
  const i = (input !== null && typeof input === 'object' ? input : {}) as J;
  const pick = (...keys: string[]): string | null => {
    for (const k of keys) if (typeof i[k] === 'string' && i[k] !== '') return i[k] as string;
    return null;
  };
  let detail: string | null;
  if (name === 'Bash') detail = pick('command');
  else if (['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name)) detail = pick('file_path', 'notebook_path');
  else if (name === 'Glob' || name === 'Grep') detail = pick('pattern');
  else if (name === 'WebFetch') detail = pick('url');
  else if (name === 'WebSearch') detail = pick('query');
  else if (name === 'Task' || name === 'Agent') detail = pick('description');
  else if (name === 'TodoWrite') detail = 'update the todo list';
  else if (name === 'AskUserQuestion') detail = firstQuestion(i);
  else if (name === 'ExitPlanMode') detail = 'plan ready for approval';
  else if (name === START_TASK_TOOL) detail = `${pick('machine')}/${pick('project')}${i.mode === 'bypass' ? ' (Bypass)' : ''}: ${pick('title', 'prompt') ?? ''}`;
  else detail = Object.values(i).find((v): v is string => typeof v === 'string' && v !== '') ?? null;
  return oneLine(detail ? `${name}: ${detail}` : name, 200);
}

/** Tool inputs are stored for the task view, cut to 8000 characters of JSON. */
export function clipInput(input: unknown): unknown {
  const json = JSON.stringify(input ?? null);
  return json.length <= 8000 ? input : { truncated: true, preview: json.slice(0, 8000) };
}

/** The display events a line adds to the task's event log (text deltas are live-only, so none). */
export function toTaskEvents(line: ClaudeLine): TaskEventBody[] {
  switch (line.kind) {
    case 'assistant':
      return line.blocks.flatMap((b): TaskEventBody[] => {
        if (b.type === 'text') return b.text.trim() ? [{ type: 'assistant_text', text: b.text }] : [];
        return [{ type: 'tool_use', toolUseId: b.id, name: b.name, summary: summarizeTool(b.name, b.input), input: clipInput(b.input) }];
      });
    case 'tool_results':
      return line.results.map(r => ({ type: 'tool_result', toolUseId: r.toolUseId, isError: r.isError, text: r.text }));
    case 'user_text': {
      // Claude echoes what a local command did (set_model: "<local-command-stdout>Set model to …</local-command-stdout>").
      const text = line.text.replace(/<\/?local-command-std(out|err)>/g, '').trim();
      // /compact's own echo: the coordinator's Compacting… / Compacted notices already say it (tasks/service.ts).
      if (/^Compacted\b/.test(text)) return [];
      return text ? [{ type: 'notice', text: clip(text, 500) }] : [];
    }
    default:
      return [];
  }
}

const LOGIN_ERROR = /not logged in|please run \/login|invalid api key|authentication_error|oauth token (has )?expired/i;

/** Heuristic: Claude's error text when the machine's Claude is not signed in. */
export function looksLikeLoginError(text: string): boolean {
  return LOGIN_ERROR.test(text);
}

/** The message that retries an action auto mode blocked (explicit requests pass auto mode, per the plan 1 probe). */
export function retryPrompt(summary: string, owner: Owner = DEFAULT_OWNER): string {
  return `${owner.Name} has reviewed the action that was blocked (${summary}) and approves it. Please go ahead and run it now.`;
}
