import { alwaysUpdates, START_TASK_TOOL, type ApprovalInfo, type ApprovalKind, type Source, type TaskEventBody } from '@switchboard/protocol';
import type { Bus } from './bus.ts';
import { summarizeTool } from './claude/events.ts';
import { allowLine, denyLine, type CanUseTool } from './claude/lines.ts';
import { ApiError } from './errors.ts';
import { DEFAULT_OWNER, type Owner } from './owner.ts';
import type { Notification, Notifier } from './push.ts';
import { taskStream, type ApprovalRow, type Store, type TaskRow } from './store/store.ts';

/**
 * always: allow, and give Claude the suggestions the card describes (alwaysUpdates: the allow rules and directories) as
 * updatedPermissions so it stops asking.
 */
export interface Decision { decision: 'allow' | 'deny' | 'always'; note?: string; answers?: Record<string, string> }

export function approvalKind(toolName: string): ApprovalKind {
  if (toolName === 'AskUserQuestion') return 'question';
  if (toolName === 'ExitPlanMode') return 'plan';
  return 'permission';
}

/** The control_response line that carries a decision to Claude. */
export function responseLine(a: ApprovalRow, d: Decision, owner: Owner = DEFAULT_OWNER): string {
  if (d.decision === 'deny') return denyLine(a.requestId, d.note?.trim() || `${owner.Name} denied this from Switchboard.`);
  const input = (a.input !== null && typeof a.input === 'object' ? a.input : {}) as Record<string, unknown>;
  const updatedInput = a.kind === 'question' ? { ...input, answers: d.answers ?? {} } : input;
  return allowLine(a.requestId, updatedInput, d.decision === 'always' ? (alwaysUpdates(a.suggestions) ?? undefined) : undefined);
}

export interface ApprovalServiceOptions {
  store: Store;
  bus: Bus;
  notifier: Notifier;
  reminderMs?: number;
  /** How Claude is told about the user ("denied this from Switchboard"). */
  owner?: Owner;
  /** Writes a line to the task's live process; rejects when the process or its machine is unreachable. */
  send: (taskId: string, line: string) => Promise<void>;
}

/** Permission requests, questions and plan approvals: stored, announced, decided once, delivered (again if needed). */
export class ApprovalService {
  readonly #o: ApprovalServiceOptions;
  readonly #timers = new Map<string, NodeJS.Timeout>();

  constructor(o: ApprovalServiceOptions) {
    this.#o = o;
  }

  info(row: ApprovalRow): ApprovalInfo {
    return {
      id: row.id, taskId: row.taskId, threadId: row.threadId, requestId: row.requestId, kind: row.kind,
      toolName: row.toolName, input: row.input, summary: row.summary, reason: row.reason, state: row.state,
      note: row.note, createdAt: row.createdAt, decidedAt: row.decidedAt, suggestions: row.suggestions ?? null,
      ...(row.agentId ? { agentId: row.agentId, agentName: row.agentName ?? null } : {}),
    };
  }

  /**
   * Stores the request (null if this request was already seen, as after a replay). Call announce() after commit.
   * agentName: the description of the subagent asking (req.agentId), as the task's subagent list has it.
   */
  open(task: TaskRow, requestId: string, req: CanUseTool, agentName: string | null = null): ApprovalRow | null {
    return this.#o.store.tx(() => {
      const row = this.#o.store.insertApproval({
        taskId: task.id, requestId, kind: approvalKind(req.toolName), toolName: req.toolName, input: req.input,
        summary: summarizeTool(req.toolName, req.input), reason: req.decisionReason, suggestions: req.suggestions,
        agentId: req.agentId, agentName: req.agentId ? agentName : null,
      });
      if (!row) return null;
      this.#o.store.appendEvent<TaskEventBody>(taskStream(task.id), { type: 'approval_requested', approval: this.info(row) });
      return row;
    });
  }

  /** Tells clients and phones, and arms the one reminder. */
  announce(row: ApprovalRow, task: TaskRow): void {
    this.#o.bus.publish({ kind: 'approval', approval: this.info(row) });
    void this.#o.notifier.notify(this.#notification(row, task, false));
    this.#arm(row.id, this.#reminderMs());
  }

  /** Idempotent: once decided, later decisions return the first one unchanged. */
  async decide(id: string, d: Decision, source: Source): Promise<ApprovalRow> {
    const row = this.#o.store.getApproval(id);
    if (!row) throw new ApiError(404, 'not_found', 'there is no such approval');
    if (row.state !== 'pending') return row;
    if (d.decision === 'always' && !alwaysUpdates(row.suggestions)) {
      throw new ApiError(400, 'bad_request', 'Claude suggested no rule to remember for this request: answer allow or deny');
    }
    if (row.kind === 'question' && d.decision !== 'deny' && Object.keys(d.answers ?? {}).length === 0) {
      throw new ApiError(400, 'bad_request', 'choose an answer to the question');
    }
    const line = responseLine(row, d, this.#o.owner);
    const decided = this.#o.store.tx(() => {
      const r = this.#o.store.updateApproval(id, {
        state: d.decision === 'deny' ? 'denied' : 'allowed', note: d.note ?? null, response: line, decidedAt: this.#o.store.nowIso(),
      });
      this.#o.store.appendEvent<TaskEventBody>(taskStream(r.taskId), { type: 'approval_decided', approvalId: id, state: r.state, note: r.note });
      this.#o.store.audit(`approval_${d.decision}`, source, r.summary, { taskId: r.taskId });
      return r;
    });
    this.#disarm(id);
    this.#o.bus.publish({ kind: 'approval', approval: this.info(decided) });
    await this.#deliver(decided);
    return this.#o.store.getApproval(id)!;
  }

  /** Sends decisions that could not be delivered (machine unreachable at the time). */
  async resendUnsent(taskId: string): Promise<void> {
    for (const row of this.#o.store.listApprovals({ taskId, unsent: true })) await this.#deliver(row);
  }

  /** Claude withdrew the request (an interrupt while it was open). */
  cancel(taskId: string, requestId: string): ApprovalRow | null {
    const row = this.#o.store.getApprovalByRequest(taskId, requestId);
    return row && row.state === 'pending' ? this.#cancel(row) : null;
  }

  /** The process ended: nothing can answer its open requests any more. */
  cancelAll(taskId: string): ApprovalRow[] {
    return this.#o.store.listApprovals({ taskId, state: 'pending' }).map(r => this.#cancel(r));
  }

  pendingCount(taskId: string): number {
    return this.#o.store.listApprovals({ taskId, state: 'pending' }).length;
  }

  /** After a coordinator restart: re-arm reminders for approvals still waiting. */
  rearm(now = Date.now()): void {
    for (const r of this.#o.store.listApprovals({ state: 'pending' })) {
      if (!r.reminded) this.#arm(r.id, Math.max(0, Date.parse(r.createdAt) + this.#reminderMs() - now));
    }
  }

  stop(): void {
    for (const t of this.#timers.values()) clearTimeout(t);
    this.#timers.clear();
  }

  #cancel(row: ApprovalRow): ApprovalRow {
    this.#disarm(row.id);
    return this.#o.store.tx(() => {
      const r = this.#o.store.updateApproval(row.id, { state: 'cancelled', decidedAt: this.#o.store.nowIso() });
      this.#o.store.appendEvent<TaskEventBody>(taskStream(r.taskId), { type: 'approval_decided', approvalId: r.id, state: 'cancelled', note: null });
      return r;
    });
  }

  async #deliver(row: ApprovalRow): Promise<void> {
    if (!row.response || row.sent) return;
    try {
      await this.#o.send(row.taskId, row.response);
      this.#o.store.updateApproval(row.id, { sent: true });
    } catch {
      // Unreachable now: resendUnsent() delivers it once the task's process is attached again.
    }
  }

  #reminderMs(): number {
    return this.#o.reminderMs ?? 15 * 60_000;
  }

  #arm(id: string, delayMs: number): void {
    this.#disarm(id);
    this.#timers.set(id, setTimeout(() => {
      this.#timers.delete(id);
      try {
        const row = this.#o.store.getApproval(id);
        if (!row || row.state !== 'pending' || row.reminded) return;
        this.#o.store.updateApproval(id, { reminded: true });
        const task = this.#o.store.getTask(row.taskId);
        if (task) void this.#o.notifier.notify(this.#notification(row, task, true));
      } catch {
        // The store was closed during shutdown.
      }
    }, delayMs));
  }

  #disarm(id: string): void {
    const t = this.#timers.get(id);
    if (t) clearTimeout(t);
    this.#timers.delete(id);
  }

  #notification(row: ApprovalRow, task: TaskRow, reminder: boolean): Notification {
    const start = row.toolName === START_TASK_TOOL ? (row.input ?? {}) as { machine?: string; project?: string; mode?: string } : null;
    const what = row.kind === 'question' ? 'has a question for you'
      : row.kind === 'plan' ? 'has a plan for you to approve'
      : start ? `wants to start a task on the ${start.machine} in ${start.project}${start.mode === 'bypass' ? ', in Bypass mode' : ''}`
      : `wants to run ${row.summary}`;
    const who = row.agentId ? (row.agentName ? `Subagent “${row.agentName}”` : 'A subagent') : 'Claude';
    return {
      kind: reminder ? 'reminder' : 'approval', title: `${task.machine.toUpperCase()} · ${task.title}`,
      body: `${reminder ? 'Still waiting: ' : ''}${who} ${what}`, url: `/tasks/${task.id}`, tag: `approval-${row.id}`,
    };
  }
}
