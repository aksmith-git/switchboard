import type { ApprovalInfo, ApprovalState, AttachmentRecord, Source, StoredEvent, TaskEventBody, TaskState, ThreadEventBody } from '@switchboard/protocol';
import { plainText } from './format.ts';
import { sourceName } from './taskOrigin.ts';

// What the task and thread views show, built from their stored events. Pure (transcript.test.ts).

export type Tone = 'muted' | 'warn' | 'danger';

/** The @machine prefix, as packages/coordinator/src/router/prefix.ts reads it. */
const PREFIX = /^@[a-z0-9-]{1,32}!?(?=\s|$)\s*/i;

export type TaskEntry =
  /** imported: from the session the task was imported from; at is then when it was sent there, if known. */
  | { kind: 'user'; seq: number; at: string; text: string; source: Source; attachments: AttachmentRecord[]; imported?: true }
  | { kind: 'assistant'; seq: number; at: string; text: string; imported?: true }
  | { kind: 'tool'; seq: number; toolUseId: string; name: string; summary: string; input: unknown; result: { isError: boolean; text: string } | null; waiting: boolean }
  | { kind: 'approval'; seq: number; approval: ApprovalInfo }
  | { kind: 'blocked'; seq: number; toolName: string; summary: string }
  | { kind: 'turn'; seq: number; result: string; isError: boolean; costUsd: number; durationMs: number | null }
  | { kind: 'file'; seq: number; shareId: string; name: string; mime: string; size: number; inline: boolean; expiresAt: string }
  | { kind: 'status'; seq: number; text: string; tone: Tone };

export type ThreadEntry =
  /** source script: a REST call without the app's client header sent it, not the user. */
  | { kind: 'user'; seq: number; at: string; text: string; target: string | null; bypass: boolean; attachments: AttachmentRecord[]; source?: 'script' }
  | { kind: 'router'; seq: number; at: string; text: string }
  /** A file the router shared (its share_file tool): the same card as a task's. */
  | { kind: 'file'; seq: number; shareId: string; name: string; mime: string; size: number; inline: boolean; expiresAt: string }
  /** deleted: the user deleted the task later on (a task_deleted further down): its row stays, but opens nothing. */
  | { kind: 'task'; seq: number; taskId: string; title: string; machine: string; project: string; source: Source; deleted: boolean }
  | { kind: 'status'; seq: number; text: string; tone: Tone };

const STATE_NOTES: Partial<Record<TaskState, { text: string; tone: Tone }>> = {
  stopped: { text: 'Stopped', tone: 'muted' },
  interrupted: { text: 'Interrupted: the process was lost', tone: 'warn' },
  failed: { text: 'Failed', tone: 'danger' },
  paused: { text: 'Paused at a usage limit', tone: 'warn' },
  expired: { text: 'Expired: the machine stayed offline too long', tone: 'warn' },
};

const by = (source: Source) => sourceName(source);

/**
 * A thread's task_created line in words: "Started task …" for the user's and the router's; for another task's
 * (start_task) and a script's, who started it.
 */
export function taskCreatedText(t: { title: string; machine: string; project: string; source: Source }, quotes: readonly [string, string] = ['“', '”']): string {
  const what = `task ${quotes[0]}${t.title}${quotes[1]} on ${t.machine} · ${t.project}`;
  if (t.source === 'task') return `Another task started ${what}`;
  if (t.source === 'script') return `A script started ${what}`;
  return `Started ${what}`;
}

/**
 * The task's transcript. A tool call and its result are one entry. An approval shows its live state from `approvals`
 * (the coordinator's current view) when known, else the state its events record. Open cards come last, in the order
 * they were asked, until they are answered: a subagent can ask while the task carries on with its own work for hours,
 * and its card must not end up buried above all of that. Answered, a card goes back to where it was asked.
 */
export function taskEntries(events: readonly StoredEvent<TaskEventBody>[], approvals: Readonly<Record<string, ApprovalInfo>>): TaskEntry[] {
  const out: TaskEntry[] = [];
  const tools = new Map<string, Extract<TaskEntry, { kind: 'tool' }>>();
  const decided = new Map<string, { state: ApprovalState; note: string | null }>();
  for (const { body: b } of events) if (b.type === 'approval_decided') decided.set(b.approvalId, { state: b.state, note: b.note });
  for (const { seq, at, body: b } of events) {
    switch (b.type) {
      case 'user_message':
        out.push({ kind: 'user', seq, at: b.sentAt ?? at, text: b.text, source: b.source, attachments: b.attachments ?? [], ...(b.imported ? { imported: true as const } : {}) });
        break;
      case 'assistant_text': out.push({ kind: 'assistant', seq, at: b.sentAt ?? at, text: b.text, ...(b.imported ? { imported: true as const } : {}) }); break;
      case 'tool_use': {
        const entry = { kind: 'tool' as const, seq, toolUseId: b.toolUseId, name: b.name, summary: b.summary, input: b.input, result: null, waiting: false };
        tools.set(b.toolUseId, entry);
        out.push(entry);
        break;
      }
      case 'tool_result': {
        const entry = tools.get(b.toolUseId);
        if (entry) entry.result = { isError: b.isError, text: b.text };
        break;
      }
      case 'approval_requested': {
        const live = approvals[b.approval.id];
        const d = decided.get(b.approval.id);
        out.push({ kind: 'approval', seq, approval: live ?? (d ? { ...b.approval, state: d.state, note: d.note } : b.approval) });
        break;
      }
      case 'auto_blocked': out.push({ kind: 'blocked', seq, toolName: b.toolName, summary: b.summary }); break;
      case 'turn_done': out.push({ kind: 'turn', seq, result: b.result, isError: b.isError, costUsd: b.costUsd, durationMs: b.durationMs }); break;
      case 'state': {
        const note = STATE_NOTES[b.state];
        if (note) out.push({ kind: 'status', seq, text: b.detail ? `${note.text}: ${b.detail}` : note.text, tone: note.tone });
        break;
      }
      case 'mode': out.push({ kind: 'status', seq, text: `Switched to ${b.mode === 'bypass' ? 'Bypass' : 'Auto'} by ${by(b.source)}`, tone: b.mode === 'bypass' ? 'danger' : 'muted' }); break;
      case 'notice': out.push({ kind: 'status', seq, text: plainText(b.text), tone: 'muted' }); break;
      case 'file_shared': out.push({ kind: 'file', seq, shareId: b.shareId, name: b.name, mime: b.mime, size: b.size, inline: b.inline, expiresAt: b.expiresAt }); break;
      case 'approval_decided': break;
    }
  }
  // A call an open approval asks about is "waiting": the latest call of that tool before the approval, still without a
  // result. Not for a subagent's approval: its call is not in the task's transcript.
  out.forEach((e, i) => {
    if (e.kind !== 'approval' || e.approval.state !== 'pending' || e.approval.agentId) return;
    for (let j = i - 1; j >= 0; j--) {
      const t = out[j];
      if (t.kind === 'tool' && t.name === e.approval.toolName) {
        if (!t.result) t.waiting = true;
        break;
      }
    }
  });
  const open = (e: TaskEntry) => e.kind === 'approval' && e.approval.state === 'pending';
  return [...out.filter(e => !open(e)), ...out.filter(open)];
}

/** The last call still without a result (what the task is doing now), or null. */
export function currentCall(entries: readonly TaskEntry[]): Extract<TaskEntry, { kind: 'tool' }> | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.kind === 'turn' || e.kind === 'user') return null;
    if (e.kind === 'tool') return e.result ? null : e;
  }
  return null;
}

/** The pending approvals among the entries (the cards the task tab has open). */
export function openCards(entries: readonly TaskEntry[]): ApprovalInfo[] {
  return entries.flatMap(e => (e.kind === 'approval' && e.approval.state === 'pending' ? [e.approval] : []));
}

export type TaskListItem = Extract<ThreadEntry, { kind: 'task' }>;

/** The router tab's rows: consecutive task_created entries become one task list (HANDOFF-B §5 "Thread"). */
export type ThreadRow = Exclude<ThreadEntry, { kind: 'task' }> | { kind: 'tasks'; seq: number; tasks: TaskListItem[] };

export function threadRows(entries: readonly ThreadEntry[]): ThreadRow[] {
  const out: ThreadRow[] = [];
  for (const e of entries) {
    if (e.kind !== 'task') { out.push(e); continue; }
    const last = out[out.length - 1];
    if (last?.kind === 'tasks') last.tasks.push(e);
    else out.push({ kind: 'tasks', seq: e.seq, tasks: [e] });
  }
  return out;
}

export type ThreadUserRow = Extract<ThreadRow, { kind: 'user' }>;

/** The user's last message in a tab (pinned at the top of the pane once it scrolls out of view above), or null. */
export function lastQuestion<R extends { kind: string }>(rows: readonly R[]): Extract<R, { kind: 'user' }> | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.kind === 'user') return r as Extract<R, { kind: 'user' }>;
  }
  return null;
}

/** The pinned message's text: its own, or its attachments when it has no text. */
export function questionText(row: Pick<ThreadUserRow, 'text' | 'attachments'>): string {
  if (row.text.trim()) return row.text;
  const n = row.attachments.length;
  return n === 1 ? row.attachments[0].name : `${n} attachments`;
}

/** Whether a row has scrolled out of view above the pane (its bottom at or above the pane's top). */
export const scrolledPast = (rowBottom: number, paneTop: number): boolean => rowBottom <= paneTop + 1;

/** The thread's conversation: the user's messages, the router's replies, task cards and notices. */
export function threadEntries(events: readonly StoredEvent<ThreadEventBody>[]): ThreadEntry[] {
  const out: ThreadEntry[] = [];
  const deleted = new Set<string>();
  for (const { body: b } of events) if (b.type === 'task_deleted') deleted.add(b.taskId);
  for (const { seq, at, body: b } of events) {
    switch (b.type) {
      // The machine chip shows the target, so the @machine prefix is left out of the text.
      case 'user_message':
        out.push({ kind: 'user', seq, at, text: b.target ? b.text.replace(PREFIX, '') : b.text, target: b.target, bypass: b.bypass, attachments: b.attachments ?? [], ...(b.source === 'script' ? { source: 'script' as const } : {}) });
        break;
      case 'router_text': out.push({ kind: 'router', seq, at, text: b.text }); break;
      case 'file_shared': out.push({ kind: 'file', seq, shareId: b.shareId, name: b.name, mime: b.mime, size: b.size, inline: b.inline, expiresAt: b.expiresAt }); break;
      case 'task_created':
        out.push({ kind: 'task', seq, taskId: b.taskId, title: b.title, machine: b.machine, project: b.project, source: b.source, deleted: deleted.has(b.taskId) });
        break;
      case 'task_deleted': out.push({ kind: 'status', seq, text: `Deleted the task “${b.title}”`, tone: 'muted' }); break;
      case 'router_state':
        if (b.state === 'failed') out.push({ kind: 'status', seq, text: `The router stopped working${b.detail ? `: ${b.detail}` : ''}`, tone: 'danger' });
        break;
      case 'notice': out.push({ kind: 'status', seq, text: plainText(b.text), tone: 'muted' }); break;
      case 'task_state': break;
    }
  }
  return out;
}

/** The approvals still waiting for the user, oldest first (optionally for one thread). */
export function pendingApprovals(approvals: Readonly<Record<string, ApprovalInfo>>, threadId?: string): ApprovalInfo[] {
  return Object.values(approvals)
    .filter(a => a.state === 'pending' && (threadId === undefined || a.threadId === threadId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
