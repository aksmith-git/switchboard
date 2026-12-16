import type { Effort, MachineStatus, StoredEvent, TaskEventBody, TaskInfo, TaskState, ThreadInfo } from '@switchboard/protocol';
import { ApiError } from './api.ts';
import { taskBusy, toolDetail } from './format.ts';
import { speakerName } from './taskOrigin.ts';
import { taskEntries } from './transcript.ts';

// What the task ⋯ menu and the thread ⋯ menu need beyond the API (plan 7, P8): the model and effort choices, which
// states Resume applies to, the transcript as markdown, the VS Code link and when to offer it, and the thread's link.
// Pure (taskMenu.test.ts).

/** null is Claude's default (or the thread's and Settings' defaults, P2). */
export const MODELS: readonly (readonly [string | null, string])[] = [
  [null, 'Default'], ['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku'],
];
export const EFFORTS: readonly (readonly [Effort | null, string])[] = [
  [null, 'Default'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high'], ['max', 'Max'],
];

/** The label of a model or effort value; an unknown value (a full model name) shows as it is. */
export function choiceLabel(choices: readonly (readonly [string | null, string])[], value: string | null | undefined): string {
  return choices.find(([v]) => v === (value ?? null))?.[1] ?? String(value);
}

/** Resume applies to a resting task with a session: one whose process ended, not one that is running or waiting to run. */
export function resumable(task: Pick<TaskInfo, 'state' | 'sessionId'>): boolean {
  const resting: readonly TaskState[] = ['asleep', 'stopped', 'interrupted', 'failed', 'expired'];
  return !!task.sessionId && resting.includes(task.state);
}

/** `code` as inline markdown: a fence longer than any run of backticks inside it, padded when it touches one. */
export function inlineCode(s: string): string {
  const runs = s.match(/`+/g) ?? [];
  const fence = '`'.repeat(Math.max(0, ...runs.map(r => r.length)) + 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${s}${pad}${fence}`;
}

/**
 * The task's transcript as markdown, for Copy transcript: the title and where it ran, then each message, Claude's
 * replies, one line per tool call (outputs left out; a failure is marked), questions and their answers, and notices.
 */
export function transcriptMarkdown(task: Pick<TaskInfo, 'title' | 'machine' | 'project' | 'model'>, events: readonly StoredEvent<TaskEventBody>[]): string {
  const out: string[] = [`# ${task.title}`, '', `${task.machine} · ${task.project}${task.model ? ` · ${task.model}` : ''}`];
  let speaker: 'user' | 'assistant' | 'tools' | null = null;
  const block = (lines: string) => { out.push('', lines); };
  for (const e of taskEntries(events, {})) {
    switch (e.kind) {
      case 'user':
        block(`## ${speakerName(e.source)}`);
        block(e.text);
        speaker = 'user';
        break;
      case 'assistant':
        if (speaker !== 'assistant' && speaker !== 'tools') block('## Claude');
        block(e.text);
        speaker = 'assistant';
        break;
      case 'tool': {
        if (speaker !== 'assistant' && speaker !== 'tools') block('## Claude');
        const detail = toolDetail(e.name, e.summary);
        const line = `- **${e.name}**${detail ? ` ${inlineCode(detail)}` : ''}${e.result?.isError ? ' (failed)' : ''}`;
        if (speaker === 'tools') out.push(line); else block(line);
        speaker = 'tools';
        break;
      }
      case 'approval': {
        const answer = e.approval.state === 'pending' ? 'waiting' : e.approval.state;
        block(`> ${e.approval.summary || e.approval.toolName}: ${answer}${e.approval.note ? ` (${e.approval.note})` : ''}`);
        speaker = null;
        break;
      }
      case 'blocked':
        block(`> Blocked in Auto: ${e.summary || e.toolName}`);
        speaker = null;
        break;
      case 'turn':
        if (e.isError) { block(`_Turn failed: ${e.result}_`); speaker = null; }
        break;
      case 'status':
        block(`_${e.text}_`);
        speaker = null;
        break;
    }
  }
  return `${out.join('\n')}\n`;
}

/**
 * A `vscode://file/…` link that opens a folder in VS Code: Windows paths get forward slashes, and each folder name is
 * encoded (a `#` or `?` in it would otherwise end the path), keeping a drive's colon.
 */
export function vscodeUrl(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/');
  const encoded = parts.map((part, i) => (i === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join('/');
  return `vscode://file${encoded.startsWith('/') ? '' : '/'}${encoded}`;
}

/**
 * The OS this browser runs on, as a runner reports it (Node's `process.platform`), when it can open a folder there:
 * 'win32' for Windows and 'darwin' for a Mac. An iPad asking for the desktop site says Macintosh too, so a touch
 * screen rules a Mac out.
 */
export function browserOs(userAgent: string, maxTouchPoints = 0): 'win32' | 'darwin' | null {
  if (/Windows/.test(userAgent)) return 'win32';
  if (/Macintosh|Mac OS X/.test(userAgent) && !/iPhone|iPad|iPod/.test(userAgent) && maxTouchPoints <= 1) return 'darwin';
  return null;
}

/** Whether this browser can open a folder on the machine: it runs on the same OS as the machine reports. */
export function opensLocally(machine: Pick<MachineStatus, 'os'> | undefined, userAgent: string, maxTouchPoints = 0): boolean {
  const os = browserOs(userAgent, maxTouchPoints);
  return os !== null && machine?.os === os;
}

/** A project's folder from its machine's status (`projectDetails`, plan 7 P1), or null when unknown. */
export function projectPath(machine: Pick<MachineStatus, 'projectDetails'> | undefined, project: string): string | null {
  return machine?.projectDetails?.find(p => p.name === project)?.path || null;
}

/** The address of a thread's workspace (Copy link). */
export const threadLink = (origin: string, threadId: string): string => `${origin}/thread/${threadId}/router`;

export const DELETING_TEXT = 'This thread is already being deleted';
export const TASK_DELETING_TEXT = 'This task is already being deleted';

/**
 * Delete task's question: running (starting, working or waiting) asks to stop it as well, in one step. What goes is the
 * task's tab and transcript; Claude's session file stays on its machine.
 */
export function taskDeleteQuestion(
  task: Pick<TaskInfo, 'title' | 'machine' | 'state'>, running = taskBusy(task.state),
): { title: string; body: string; confirm: string; stop: boolean } {
  return {
    title: running ? 'Stop and delete this task?' : 'Delete this task?',
    body: `${running ? `“${task.title}” is still running on the ${task.machine}. It stops, then its` : `“${task.title}” and its`} tab and transcript `
      + `leave this thread. Claude’s session file stays on the ${task.machine}, so VS Code keeps its history.`,
    confirm: running ? 'Stop and delete' : 'Delete',
    stop: running,
  };
}

/**
 * What a failed Delete shows: 'busy' offers "Stop all and delete" (409 conflict, first try only), 'deleting' says a
 * delete is already under way (409 deleting, from another tab or device), 'error' shows the error.
 */
export function deleteFailure(e: unknown, stop: boolean): 'busy' | 'deleting' | 'error' {
  if (!(e instanceof ApiError) || e.status !== 409) return 'error';
  if (e.code === 'deleting') return 'deleting';
  return e.code === 'conflict' && !stop ? 'busy' : 'error';
}

/**
 * Whether the coordinator would refuse a Delete without stop (409 conflict): a task starting, working or waiting, or the
 * router starting or working. Known here, "Stop all and delete" is offered at once instead of after a round trip.
 */
export function threadBusy(thread: Pick<ThreadInfo, 'id' | 'routerState'>, tasks: Iterable<Pick<TaskInfo, 'threadId' | 'state'>>): boolean {
  if (thread.routerState === 'starting' || thread.routerState === 'working') return true;
  for (const t of tasks) if (t.threadId === thread.id && taskBusy(t.state)) return true;
  return false;
}
