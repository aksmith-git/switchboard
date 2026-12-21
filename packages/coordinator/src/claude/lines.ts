// Claude Code's stream-json output, parsed into what the coordinator needs (docs/notes/claude-cli.md).
import { permissionSuggestions, type PermissionUpdate, type SlashCommand } from '@switchboard/protocol';

export interface RateWindow { utilization: number; resetsAt: number | null; status: string }
export interface RateLimitInfo {
  status: string;
  resetsAt: number | null;
  rateLimitType: string | null;
  /** five_hour, seven_day and any per-model window, utilization 0..1, resetsAt in Unix seconds. */
  unifiedWindows: Record<string, RateWindow>;
}
export interface CanUseTool {
  subtype: 'can_use_tool';
  toolName: string;
  input: Record<string, unknown>;
  toolUseId: string | null;
  decisionReason: string | null;
  description: string | null;
  /** permission_suggestions: kept as sent when it is a non-empty array of objects, otherwise null. */
  suggestions: PermissionUpdate[] | null;
  /** agent_id: the subagent asking (its id is the task_id of its task_started), or null when the task itself asks. */
  agentId: string | null;
}
export interface Denial { toolName: string; toolUseId: string | null; input: unknown }
/**
 * Claude's background task lines (probed with 2.1.339, docs/notes/claude-cli.md "Subagents"): system/task_started,
 * task_progress, task_updated (its patch's status), task_notification and background_tasks_changed. A subagent is a task
 * of type local_agent; a background Bash is local_bash.
 */
export type BackgroundEvent =
  | { type: 'started'; id: string; taskType: string | null; description: string; agentType: string | null; background: boolean }
  /** description: what it is doing now ("Reading a.txt"). toolUses: its tool calls so far. */
  | { type: 'progress'; id: string; description: string | null; agentType: string | null; toolUses: number | null }
  /** status: completed, failed, stopped (task_notification) or what task_updated's patch says; summary: its report. */
  | { type: 'ended'; id: string; status: string; summary: string | null }
  /** The background tasks still running, as background_tasks_changed lists them. */
  | { type: 'running'; tasks: Array<{ id: string; taskType: string | null; description: string; agentType: string | null }> };

export type AssistantBlock = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown };

export type ClaudeLine =
  /** slashCommands: the command names init lists, or null when it lists none. */
  | { kind: 'init'; sessionId: string; model: string | null; permissionMode: string | null; slashCommands: string[] | null }
  /** status: what Claude is doing ("compacting", "requesting"), or null. */
  | { kind: 'status'; permissionMode: string | null; status: string | null }
  /** system/commands_changed: Claude's full slash command list. */
  | { kind: 'commands'; commands: SlashCommand[] }
  | { kind: 'background'; event: BackgroundEvent }
  | { kind: 'text_delta'; text: string }
  | { kind: 'assistant'; blocks: AssistantBlock[] }
  | { kind: 'tool_results'; results: Array<{ toolUseId: string; isError: boolean; text: string }> }
  | { kind: 'user_text'; text: string }
  | { kind: 'rate_limit'; info: RateLimitInfo }
  | { kind: 'result'; subtype: string; isError: boolean; result: string; totalCostUsd: number | null; durationMs: number | null; denials: Denial[] }
  | { kind: 'can_use_tool'; requestId: string; request: CanUseTool }
  | { kind: 'control_request'; requestId: string; subtype: string }
  | { kind: 'control_response'; requestId: string; ok: boolean; response: unknown; error: string | null }
  | { kind: 'control_cancel'; requestId: string }
  | { kind: 'other'; type: string };

type J = Record<string, unknown>;
const obj = (v: unknown): J | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as J) : null);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const MAX_TEXT = 4000;

export function clip(text: string, max = MAX_TEXT): string {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/** Text of a message or tool_result content: a string, or the text blocks of an array. */
export function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(b => { const o = obj(b); return o && o.type === 'text' ? (str(o.text) ?? '') : ''; }).filter(Boolean).join('\n');
}

function parseRateLimit(info: J): RateLimitInfo {
  const windows: Record<string, RateWindow> = {};
  const uw = obj(info.unifiedWindows);
  if (uw) {
    for (const [key, value] of Object.entries(uw)) {
      const w = obj(value);
      const utilization = num(w?.utilization);
      if (w && utilization !== null) windows[key] = { utilization, resetsAt: num(w.resetsAt), status: str(w.status) ?? 'allowed' };
    }
  }
  return { status: str(info.status) ?? 'allowed', resetsAt: num(info.resetsAt), rateLimitType: str(info.rateLimitType), unifiedWindows: windows };
}

/** A system/task_* or background_tasks_changed line, or null when it lacks a task id (or is none of them). */
function parseBackground(o: J): BackgroundEvent | null {
  if (o.subtype === 'background_tasks_changed') {
    if (!Array.isArray(o.tasks)) return null;
    const tasks = o.tasks.map(obj).filter((t): t is J => t !== null && typeof t.task_id === 'string')
      .map(t => ({ id: t.task_id as string, taskType: str(t.task_type), description: clip(str(t.description) ?? '', 300), agentType: str(t.subagent_type) }));
    return { type: 'running', tasks };
  }
  const id = str(o.task_id);
  if (!id) return null;
  switch (o.subtype) {
    case 'task_started':
      return {
        type: 'started', id, taskType: str(o.task_type), description: clip(str(o.description) ?? '', 300), agentType: str(o.subagent_type),
        background: o.is_backgrounded === true,
      };
    case 'task_progress':
      return {
        type: 'progress', id, description: o.description === undefined ? null : clip(str(o.description) ?? '', 300), agentType: str(o.subagent_type),
        toolUses: num(obj(o.usage)?.tool_uses),
      };
    case 'task_notification':
      return { type: 'ended', id, status: str(o.status) ?? 'completed', summary: str(o.summary) };
    case 'task_updated': {
      const status = str(obj(o.patch)?.status);
      return status && status !== 'running' && status !== 'pending' ? { type: 'ended', id, status, summary: null } : null;
    }
    default:
      return null;
  }
}

/** At most this many commands are kept from one list; longer texts are cut. */
export const MAX_COMMANDS = 1000;
const commandName = (v: unknown): string | null => {
  const s = str(v)?.trim();
  return s ? clip(s, 200) : null;
};

/** commands_changed's list: name, description and argumentHint of each (aliases and the rest dropped), names once. */
function parseCommands(list: unknown[]): SlashCommand[] {
  const seen = new Set<string>();
  const out: SlashCommand[] = [];
  for (const item of list) {
    const c = obj(item);
    const name = commandName(c?.name);
    if (!c || !name || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, description: clip(str(c.description) ?? '', 1000), argumentHint: clip(str(c.argumentHint) ?? '', 300) });
    if (out.length === MAX_COMMANDS) break;
  }
  return out;
}

/** init's slash_commands (names only), or null when it has none. */
function parseCommandNames(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const names = [...new Set(v.map(commandName).filter(n => n !== null))].slice(0, MAX_COMMANDS);
  return names.length > 0 ? names : null;
}

export function parseLine(line: string): ClaudeLine {
  let o: J | null;
  try { o = obj(JSON.parse(line)); } catch { return { kind: 'other', type: 'invalid' }; }
  if (!o) return { kind: 'other', type: 'invalid' };
  const type = str(o.type) ?? '';
  // Lines from inside a subagent carry the parent tool call's id; the task view shows the parent call only.
  const nested = o.parent_tool_use_id !== undefined && o.parent_tool_use_id !== null;
  switch (type) {
    case 'system': {
      if (o.subtype === 'init') {
        return {
          kind: 'init', sessionId: str(o.session_id) ?? '', model: str(o.model), permissionMode: str(o.permissionMode),
          slashCommands: parseCommandNames(o.slash_commands),
        };
      }
      if (o.subtype === 'status') return { kind: 'status', permissionMode: str(o.permissionMode), status: str(o.status) };
      if (o.subtype === 'commands_changed' && Array.isArray(o.commands)) return { kind: 'commands', commands: parseCommands(o.commands) };
      const background = parseBackground(o);
      if (background) return { kind: 'background', event: background };
      return { kind: 'other', type: `system/${str(o.subtype) ?? ''}` };
    }
    case 'stream_event': {
      const event = obj(o.event);
      const delta = obj(event?.delta);
      if (!nested && event?.type === 'content_block_delta' && delta?.type === 'text_delta' && typeof delta.text === 'string') {
        return { kind: 'text_delta', text: delta.text };
      }
      return { kind: 'other', type: 'stream_event' };
    }
    case 'assistant': {
      if (nested) return { kind: 'other', type: 'assistant/nested' };
      const content = obj(o.message)?.content;
      const blocks: AssistantBlock[] = [];
      if (Array.isArray(content)) {
        for (const b of content) {
          const x = obj(b);
          if (x?.type === 'text' && typeof x.text === 'string') blocks.push({ type: 'text', text: x.text });
          else if (x?.type === 'tool_use') blocks.push({ type: 'tool_use', id: str(x.id) ?? '', name: str(x.name) ?? '?', input: x.input ?? {} });
        }
      }
      return { kind: 'assistant', blocks };
    }
    case 'user': {
      if (nested) return { kind: 'other', type: 'user/nested' };
      // Lines Claude writes for itself, such as its summary of the conversation after /compact (isSynthetic).
      if (o.isSynthetic === true) return { kind: 'other', type: 'user/synthetic' };
      const content = obj(o.message)?.content;
      if (Array.isArray(content) && content.some(b => obj(b)?.type === 'tool_result')) {
        const results = content.map(obj).filter((b): b is J => b !== null && b.type === 'tool_result')
          .map(b => ({ toolUseId: str(b.tool_use_id) ?? '', isError: b.is_error === true, text: clip(contentText(b.content)) }));
        return { kind: 'tool_results', results };
      }
      return { kind: 'user_text', text: contentText(content) };
    }
    case 'rate_limit_event':
      return { kind: 'rate_limit', info: parseRateLimit(obj(o.rate_limit_info) ?? {}) };
    case 'result': {
      const denials = Array.isArray(o.permission_denials)
        ? o.permission_denials.map(obj).filter((d): d is J => d !== null)
          .map(d => ({ toolName: str(d.tool_name) ?? '?', toolUseId: str(d.tool_use_id), input: d.tool_input ?? null }))
        : [];
      return {
        kind: 'result', subtype: str(o.subtype) ?? '', isError: o.is_error === true, result: str(o.result) ?? '',
        totalCostUsd: num(o.total_cost_usd), durationMs: num(o.duration_ms), denials,
      };
    }
    case 'control_request': {
      const requestId = str(o.request_id) ?? '';
      const r = obj(o.request) ?? {};
      if (r.subtype === 'can_use_tool') {
        return {
          kind: 'can_use_tool', requestId,
          request: {
            subtype: 'can_use_tool', toolName: str(r.tool_name) ?? '?', input: obj(r.input) ?? {}, toolUseId: str(r.tool_use_id),
            decisionReason: str(r.decision_reason), description: str(r.description),
            suggestions: permissionSuggestions(r.permission_suggestions), agentId: str(r.agent_id),
          },
        };
      }
      return { kind: 'control_request', requestId, subtype: str(r.subtype) ?? '' };
    }
    case 'control_response': {
      const r = obj(o.response) ?? {};
      return { kind: 'control_response', requestId: str(r.request_id) ?? '', ok: r.subtype === 'success', response: r.response ?? null, error: str(r.error) };
    }
    case 'control_cancel_request':
      return { kind: 'control_cancel', requestId: str(o.request_id) ?? '' };
    default:
      return { kind: 'other', type };
  }
}

// ---- Lines the coordinator writes to Claude's stdin (through the runner's send) ----

/** A content block Claude Code takes in a user message beside the text (probed: docs/notes/claude-cli.md). */
export type ContentBlock = { type: 'image' | 'document'; source: { type: 'base64'; media_type: string; data: string } };

export function userLine(text: string, blocks: readonly ContentBlock[] = []): string {
  return JSON.stringify({ type: 'user', message: { role: 'user', content: [...blocks, { type: 'text', text }] }, parent_tool_use_id: null, session_id: '' });
}

export function controlRequestLine(requestId: string, request: { subtype: string } & Record<string, unknown>): string {
  return JSON.stringify({ type: 'control_request', request_id: requestId, request });
}

/**
 * Allow a can_use_tool request. Claude needs updatedInput even when it is the unchanged input. updatedPermissions
 * ("Always") are the entries of the request's permission_suggestions that alwaysUpdates keeps, unchanged; Claude applies
 * them, saving localSettings rules to the project's .claude/settings.local.json.
 */
export function allowLine(requestId: string, updatedInput: unknown, updatedPermissions?: PermissionUpdate[]): string {
  const response = updatedPermissions ? { behavior: 'allow', updatedInput, updatedPermissions } : { behavior: 'allow', updatedInput };
  return JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });
}

/** Deny a can_use_tool request; Claude sees the message as the tool's error and carries on. */
export function denyLine(requestId: string, message: string): string {
  return JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response: { behavior: 'deny', message, interrupt: false } } });
}
