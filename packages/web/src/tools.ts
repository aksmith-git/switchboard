import { diffStats, toolDiff, type DiffLine } from './diff.ts';
import { toolDetail } from './format.ts';

// What a tool row shows (HANDOFF-B §5 "Tool row"): its status dot, the main argument, and the meta on the right
// ("42 lines", "+4 −1", "3 files", "exit 1", "waiting"); and the task's working line ("Running npm test…"). Pure
// (tools.test.ts); ToolRow and TaskPane draw them.

export type ToolStatus = 'done' | 'running' | 'waiting' | 'failed' | 'stopped';

export interface ToolCall {
  name: string;
  summary: string;
  input: unknown;
  result: { isError: boolean; text: string } | null;
  /** An open approval is asking about this call. */
  waiting: boolean;
}

export interface ToolView {
  /** The main argument, shown in mono after the name. */
  arg: string;
  status: ToolStatus;
  /** The right-hand text; null shows nothing (or the spinner while running). */
  meta: { text: string; tone: 'faint' | 'warn' } | null;
  /** The inline diff for Edit, MultiEdit and Write. */
  diff: DiffLine[] | null;
}

const field = (input: unknown, ...keys: string[]): string | null => {
  const o = (input !== null && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  for (const k of keys) if (typeof o[k] === 'string' && o[k] !== '') return o[k] as string;
  return null;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const firstLine = (s: string) => s.split('\n').find(l => l.trim())?.trim() ?? '';

/**
 * A path as the project sees it: the part after the project's own folder (`C:\dev\switchboard\src\x.ts` in
 * "switchboard" is `src/x.ts`), with forward slashes. Other paths are left as they are.
 */
export function shortPath(path: string, project?: string): string {
  if (!project) return path;
  const parts = path.split(/[\\/]/);
  const at = parts.map(p => p.toLowerCase()).lastIndexOf(project.toLowerCase());
  if (at < 0 || at === parts.length - 1) return path;
  return parts.slice(at + 1).join('/');
}

/** The argument after the tool's name: the command, path, pattern, URL or query; else the coordinator's summary. */
export function toolArg(name: string, summary: string, input: unknown, project?: string): string {
  const path = field(input, 'file_path', 'notebook_path');
  switch (name) {
    case 'Bash': return firstLine(field(input, 'command') ?? toolDetail(name, summary));
    case 'Read': case 'Write': case 'Edit': case 'MultiEdit': case 'NotebookEdit':
      return path ? shortPath(path, project) : toolDetail(name, summary);
    case 'Grep': case 'Glob': {
      const pattern = field(input, 'pattern') ?? toolDetail(name, summary);
      const where = field(input, 'path');
      return where ? `${pattern} in ${shortPath(where, project)}` : pattern;
    }
    default: return firstLine(toolDetail(name, summary));
  }
}

const nonEmptyLines = (s: string) => s.split('\n').filter(l => l.trim() && !l.startsWith('<system-reminder>')).length;

/**
 * Read's result: Claude numbers each line ("    12→text", or "12\ttext" in Claude Code 2.1.339); count those, else the
 * lines. A file that ends with a newline comes back with one more, empty, numbered line: it is not a line of the file.
 */
function readLines(text: string): number {
  const numbered = text.split('\n').filter(l => /^\s*\d+[→\t]/.test(l));
  if (numbered.length > 1 && /^\s*\d+[→\t]\s*$/.test(numbered[numbered.length - 1])) numbered.pop();
  return numbered.length || nonEmptyLines(text);
}

function searchMeta(name: string, input: unknown, text: string): string {
  if (/^No (files|matches) found/i.test(text.trim())) return name === 'Glob' ? '0 files' : 'no matches';
  const occurrences = /(\d+) total occurrences?/i.exec(text);
  if (occurrences) return plural(Number(occurrences[1]), 'match', 'matches');
  const found = /^Found (\d+) files?/i.exec(text.trim());
  if (found) return plural(Number(found[1]), 'file');
  const n = nonEmptyLines(text);
  if (name === 'Grep' && field(input, 'output_mode') === 'content') return plural(n, 'match', 'matches');
  return plural(n, 'file');
}

/** A failed call: "exit N" when the output names the exit code, else "error". */
function errorMeta(text: string): string {
  const exit = /\bexit(?:ed with)? code:? (\d+)/i.exec(text);
  return exit ? `exit ${exit[1]}` : 'error';
}

/** The row: `live` says whether the task's turn is still running (a call without a result is then in progress). */
export function toolView(t: ToolCall, o: { live: boolean; project?: string }): ToolView {
  const diff = toolDiff(t.name, t.input);
  const arg = toolArg(t.name, t.summary, t.input, o.project);
  if (!t.result) {
    if (t.waiting) return { arg, diff, status: 'waiting', meta: { text: 'waiting', tone: 'warn' } };
    return { arg, diff, status: o.live ? 'running' : 'stopped', meta: null };
  }
  if (t.result.isError) return { arg, diff, status: 'failed', meta: { text: errorMeta(t.result.text), tone: 'faint' } };
  let text: string | null = null;
  if (diff) {
    const { added, removed } = diffStats(diff);
    text = [added ? `+${added}` : '', removed ? `−${removed}` : ''].filter(Boolean).join(' ') || 'no change';
  } else if (t.name === 'Read') text = plural(readLines(t.result.text), 'line');
  else if (t.name === 'Grep' || t.name === 'Glob') text = searchMeta(t.name, t.input, t.result.text);
  return { arg, diff, status: 'done', meta: text ? { text, tone: 'faint' } : null };
}

/** The working line's step, in the present tense: a verb and what it acts on ("Running" + "npm test"). */
export interface WorkingStep { verb: string; arg: string }

const VERBS: Record<string, string> = {
  Bash: 'Running', Read: 'Reading', Write: 'Writing', Edit: 'Editing', MultiEdit: 'Editing', NotebookEdit: 'Editing',
  Grep: 'Searching for', Glob: 'Finding', WebFetch: 'Fetching', WebSearch: 'Searching the web for', Task: 'Delegating',
  Agent: 'Delegating',
};

/**
 * What the task is doing now, from its last call still without a result: "Running npm test", "Reading
 * src/layout.ts"; "Thinking" between calls; "Starting" before the first. Null when the task is not working.
 */
export function workingStep(o: { state: string; current: Pick<ToolCall, 'name' | 'summary' | 'input'> | null; project?: string }): WorkingStep | null {
  if (o.state === 'starting') return { verb: 'Starting', arg: '' };
  if (o.state !== 'working') return null;
  const c = o.current;
  if (!c) return { verb: 'Thinking', arg: '' };
  if (c.name === 'TodoWrite') return { verb: 'Updating the to-do list', arg: '' };
  const verb = VERBS[c.name] ?? `Using ${c.name}`;
  return { verb, arg: toolArg(c.name, c.summary, c.input, o.project) };
}

/**
 * The Router tab's working line: "Starting the router" while its process starts, "Thinking" from your message until
 * its reply starts to stream in (the streaming text shows the progress after that). Null when the router is not busy.
 */
export function routerStep(state: string, streaming: boolean): WorkingStep | null {
  if (state === 'starting') return { verb: 'Starting the router', arg: '' };
  if (state === 'working' && !streaming) return { verb: 'Thinking', arg: '' };
  return null;
}
