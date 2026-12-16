import type { StoredEvent, TaskEventBody, TaskInfo, ThreadEventBody, ThreadInfo } from '@switchboard/protocol';
import { speakerName } from './taskOrigin.ts';
import { taskCreatedText } from './transcript.ts';

// Settings → Data → Export (plan 7 P9) and the palette's "Export this thread as markdown": the Router transcript, then
// each task's transcript, as one markdown file. Pure (exportThread.test.ts); the page fetches the events and downloads
// the text through a Blob.

const fence = (text: string): string => {
  // A fence longer than any run of backticks inside, so the content cannot close it.
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(m => m[0].length));
  return '`'.repeat(longest + 1);
};

const quote = (text: string): string => text.split('\n').map(l => (l ? `> ${l}` : '>')).join('\n');

const time = (iso: string): string => iso.replace('T', ' ').replace(/\.\d+Z$|Z$/, ' UTC');

function cost(usd: number): string {
  return `$${usd.toFixed(usd > 0 && usd < 0.01 ? 4 : 2)}`;
}

/** The Router tab: the user's messages (with their @ target), the router's replies, the tasks it started, notices. */
export function routerMarkdown(events: readonly StoredEvent<ThreadEventBody>[]): string {
  const out: string[] = [];
  for (const { body, at } of events) {
    switch (body.type) {
      case 'user_message': {
        const target = body.target ? ` → @${body.target}${body.bypass ? '!' : ''}${body.project ? `/${body.project}` : ''}` : '';
        out.push(`**${body.source === 'script' ? 'A script' : 'You'}**${target} · ${time(at)}\n\n${quote(body.text)}`);
        break;
      }
      case 'router_text':
        out.push(`**Router**\n\n${body.text}`);
        break;
      case 'task_created':
        out.push(`*${taskCreatedText(body, ['"', '"'])}*`);
        break;
      case 'task_deleted':
        out.push(`*Deleted task "${body.title}"*`);
        break;
      case 'router_state':
        if (body.state === 'failed') out.push(`*The router failed${body.detail ? `: ${body.detail}` : ''}*`);
        break;
      case 'notice':
        out.push(`*${body.text}*`);
        break;
      case 'task_state':
        break;
    }
  }
  return out.join('\n\n');
}

/** A task's transcript: messages, Claude's text, each tool call with its result, approvals and turns. */
export function taskMarkdown(events: readonly StoredEvent<TaskEventBody>[]): string {
  const out: string[] = [];
  for (const { body, at } of events) {
    switch (body.type) {
      case 'user_message':
        out.push(`**${body.source === 'router' ? 'Router' : speakerName(body.source)}** · ${time(at)}\n\n${quote(body.text)}`);
        break;
      case 'assistant_text':
        out.push(`**Claude**\n\n${body.text}`);
        break;
      case 'tool_use': {
        const f = fence(body.summary);
        out.push(`Tool **${body.name}**\n\n${f}\n${body.summary}\n${f}`);
        break;
      }
      case 'tool_result': {
        if (!body.text) break;
        const f = fence(body.text);
        out.push(`${body.isError ? 'Error' : 'Result'}:\n\n${f}\n${body.text}\n${f}`);
        break;
      }
      case 'approval_requested':
        out.push(`*Asked to allow ${body.approval.toolName}: ${body.approval.summary}*`);
        break;
      case 'approval_decided':
        out.push(`*${body.state === 'allowed' ? 'Allowed' : body.state === 'denied' ? 'Denied' : 'Cancelled'}${body.note ? `: ${body.note}` : ''}*`);
        break;
      case 'auto_blocked':
        out.push(`*Auto mode blocked ${body.toolName}: ${body.summary}*`);
        break;
      case 'turn_done':
        out.push(`*${body.isError ? 'The turn ended with an error' : 'Turn done'} · ${cost(body.costUsd)}*`);
        break;
      case 'mode':
        out.push(`*Mode: ${body.mode === 'bypass' ? 'Bypass' : 'Auto'}*`);
        break;
      case 'notice':
        out.push(`*${body.text}*`);
        break;
      case 'state':
        break;
    }
  }
  return out.join('\n\n');
}

export interface TaskTranscript { task: TaskInfo; events: readonly StoredEvent<TaskEventBody>[] }

/** The whole thread: a title, the Router transcript, then each task (oldest first) under its own heading. */
export function threadMarkdown(thread: Pick<ThreadInfo, 'title' | 'createdAt'>, router: readonly StoredEvent<ThreadEventBody>[],
  tasks: readonly TaskTranscript[], exportedAt: string): string {
  const parts = [
    `# ${thread.title}`,
    `Switchboard thread, started ${time(thread.createdAt)}. Exported ${time(exportedAt)}.`,
    '## Router',
    routerMarkdown(router) || '*No messages.*',
  ];
  const sorted = [...tasks].sort((a, b) => a.task.createdAt.localeCompare(b.task.createdAt));
  for (const { task, events } of sorted) {
    const facts = [`${task.machine} · ${task.project}`, task.model ? `model ${task.model}` : null, task.effort ? `effort ${task.effort}` : null,
      task.mode === 'bypass' ? 'Bypass' : null, cost(task.costUsd)].filter(Boolean).join(' · ');
    parts.push(`## Task: ${task.title}`, `*${facts}*`, taskMarkdown(events) || '*No messages.*');
  }
  return `${parts.join('\n\n')}\n`;
}

/** "release-checklist-2026-12-09.md": the title as a slug and the export's date. */
export function exportFileName(title: string, exportedAt: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'thread';
  return `${slug}-${exportedAt.slice(0, 10)}.md`;
}
