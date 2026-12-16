import { spawn } from 'node:child_process';
import type { CodexInstall } from '../codexLocator.ts';
import { codexVersionOk, MIN_CODEX_VERSION } from '../codexLocator.ts';
import { RunnerError } from '../errors.ts';
import type { AgentDriver, AgentRun, StartContext } from './agent.ts';
import { buildCodexArgs, buildCodexEnv, codexPermissions, type CodexMode } from './codexArgs.ts';

type J = Record<string, unknown>;
const obj = (v: unknown): J | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as J) : null);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const clip = (s: string, max = 4000) => (s.length > max ? s.slice(0, max - 1) + '…' : s);

/** How long the handshake (start, sign-in check, thread start or resume) may take. */
const HANDSHAKE_MS = 60_000;

/**
 * GPT tasks through `codex app-server` (docs/notes/codex-cli.md). The JSON-RPC stays inside the runner: the coordinator
 * sends and receives Claude Code's stream-json lines, which this driver translates both ways. So the coordinator can
 * only send a message, interrupt, change the model, and answer an approval: never Codex's own methods (commands, files,
 * config), and never the sandbox or approval settings, which come from the spawn's mode alone (codexPermissions).
 */
export class CodexDriver implements AgentDriver {
  readonly #locator: { get(): Promise<CodexInstall | null> };

  constructor(locator: { get(): Promise<CodexInstall | null> }) {
    this.#locator = locator;
  }

  isOwnProcess(name: string): boolean {
    return name.toLowerCase().includes('codex');
  }

  async start(ctx: StartContext): Promise<AgentRun> {
    const { input } = ctx;
    if (input.kind !== 'task') throw new RunnerError('bad_request', 'a router always runs on Claude Code');
    const install = await this.#locator.get();
    if (!install) {
      throw new RunnerError('bad_request', 'GPT is not installed on this machine: install the Codex CLI there (npm install -g @openai/codex), then try again.');
    }
    if (!codexVersionOk(install.version)) {
      throw new RunnerError('bad_request', `Codex ${install.version} on this machine is older than Switchboard supports (${MIN_CODEX_VERSION} or newer): update it, then try again.`);
    }
    const child = spawn(install.path, [...(install.prefixArgs ?? []), ...buildCodexArgs({ mode: input.mode, ...(input.mcp ? { mcpUrl: input.mcp.url } : {}) })], {
      cwd: ctx.cwd, env: buildCodexEnv(ctx.env, input.mcp?.token), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      detached: ctx.platform !== 'win32',
    });
    return new CodexRun(child, input.mode, input).run;
  }
}

interface Pending { resolve: (v: J) => void; reject: (e: Error) => void }
type Input = Extract<StartContext['input'], { kind: 'task' }>;

class CodexRun {
  readonly run: AgentRun;
  readonly #child: ReturnType<typeof spawn>;
  readonly #mode: CodexMode;
  #nextId = 1;
  readonly #pending = new Map<number, Pending>();
  /** Approval requests sent on as can_use_tool, by request id: Codex's JSON-RPC id. */
  readonly #approvals = new Map<string, number | string>();
  #log: (line: string) => void = () => {};
  #threadId = '';
  #model: string | null = null;
  #effort: string | null = null;
  #turnId: string | null = null;
  #lastText = '';

  constructor(child: ReturnType<typeof spawn>, mode: CodexMode, input: Input) {
    this.#child = child;
    this.#mode = mode;
    this.#effort = input.effort ?? null;
    child.stdin!.on('error', () => {});
    this.run = {
      child,
      ready: this.#handshake(input),
      fromChild: line => this.#fromChild(line),
      toChild: line => this.#toChild(line),
      onLog: write => { this.#log = write; },
      end: () => { child.stdin!.end(); },
    };
    child.on('close', () => { for (const p of this.#pending.values()) p.reject(new Error('Codex exited')); this.#pending.clear(); });
  }

  #write(m: J): void {
    this.#child.stdin!.write(JSON.stringify(m) + '\n');
  }

  #request(method: string, params: unknown, timeoutMs = HANDSHAKE_MS): Promise<J> {
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.#pending.delete(id); reject(new Error(`Codex did not answer ${method}`)); }, timeoutMs);
      timer.unref();
      this.#pending.set(id, {
        resolve: m => { clearTimeout(timer); resolve(m); },
        reject: e => { clearTimeout(timer); reject(e); },
      });
      this.#write({ id, method, params });
    });
  }

  async #call(method: string, params: unknown): Promise<J> {
    const m = await this.#request(method, params);
    const err = obj(m.error);
    if (err) throw new RunnerError('bad_request', `Codex refused ${method}: ${clip(str(err.message) ?? 'unknown error', 300)}`);
    return obj(m.result) ?? {};
  }

  async #handshake(input: Input): Promise<string> {
    await this.#call('initialize', { clientInfo: { name: 'switchboard', title: 'Switchboard', version: '1' }, capabilities: { experimentalApi: true } });
    this.#write({ method: 'initialized' });
    const account = await this.#call('account/read', { refreshToken: false });
    if (!obj(account.account) && account.requiresOpenaiAuth !== false) {
      throw new RunnerError('bad_request', 'Codex is not signed in on this machine: run `codex login` there, then try again.');
    }
    // Codex's own default model may be one the account cannot use (docs/notes/codex-cli.md): model/list's default is.
    let model = input.model ?? null;
    if (!model) {
      const list = await this.#call('model/list', {});
      model = str((Array.isArray(list.data) ? list.data.map(obj) : []).find(m => m?.isDefault === true)?.id) ?? null;
    }
    const p = codexPermissions(this.#mode);
    const params = { approvalPolicy: p.approvalPolicy, sandbox: p.sandbox, config: p.config, ...(model ? { model } : {}) };
    const result = input.resumeSessionId
      ? await this.#call(input.fork ? 'thread/fork' : 'thread/resume', { threadId: input.resumeSessionId, ...params })
      : await this.#call('thread/start', params);
    const id = str(obj(result.thread)?.id);
    if (!id) throw new RunnerError('internal', 'Codex started no thread');
    this.#threadId = id;
    this.#model = str(result.model) ?? model;
    return id;
  }

  // ---- from Codex ----

  #fromChild(line: string): string[] {
    let m: J | null;
    try { m = obj(JSON.parse(line)); } catch { return []; }
    if (!m) return [];
    const method = str(m.method);
    if (!method) {
      const id = typeof m.id === 'number' ? m.id : null;
      if (id !== null) { this.#pending.get(id)?.resolve(m); this.#pending.delete(id); }
      return [];
    }
    const params = obj(m.params) ?? {};
    if (m.id !== undefined && m.id !== null) return this.#serverRequest(m.id as number | string, method, params);
    return this.#notification(method, params);
  }

  #serverRequest(id: number | string, method: string, p: J): string[] {
    const requestId = `codex-${String(id)}`;
    let toolName: string;
    let input: J;
    let rule: string;
    if (method === 'item/commandExecution/requestApproval') {
      const command = clip(str(p.command) ?? '', 2000);
      toolName = 'Bash'; input = { command }; rule = command;
    } else if (method === 'item/fileChange/requestApproval') {
      const where = str(p.grantRoot) ?? 'files in this task';
      toolName = 'Edit'; input = { file_path: where }; rule = where;
    } else {
      // Questions, MCP elicitations, permission profiles, token refreshes: not offered by Switchboard.
      this.#write({ id, error: { code: -32601, message: 'Switchboard does not support this request' } });
      return [];
    }
    this.#approvals.set(requestId, id);
    return [JSON.stringify({
      type: 'control_request', request_id: requestId,
      request: {
        subtype: 'can_use_tool', tool_name: toolName, input, tool_use_id: str(p.itemId), decision_reason: str(p.reason),
        // "Always" is Codex's acceptForSession: for the rest of this task, never a lasting rule.
        permission_suggestions: [{ type: 'addRules', rules: [{ toolName, ruleContent: rule }], behavior: 'allow', destination: 'session' }],
      },
    })];
  }

  #notification(method: string, p: J): string[] {
    const item = obj(p.item);
    switch (method) {
      case 'turn/started':
        this.#turnId = str(obj(p.turn)?.id);
        this.#lastText = '';
        return [JSON.stringify({
          type: 'system', subtype: 'init', session_id: this.#threadId, model: this.#model,
          permissionMode: this.#mode === 'bypass' ? 'bypassPermissions' : 'default',
        })];
      case 'item/agentMessage/delta': {
        const text = str(p.delta);
        return text ? [JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } }, parent_tool_use_id: null })] : [];
      }
      case 'item/started':
        return item ? this.#toolUse(item) : [];
      case 'item/completed':
        return item ? this.#itemDone(item) : [];
      case 'serverRequest/resolved': {
        // Codex withdrew a request still open (the turn was interrupted): the card goes.
        const key = `codex-${String(p.requestId)}`;
        if (!this.#approvals.delete(key)) return [];
        return [JSON.stringify({ type: 'control_cancel_request', request_id: key })];
      }
      case 'turn/completed': {
        const turn = obj(p.turn) ?? {};
        const status = str(turn.status) ?? 'completed';
        const error = obj(turn.error);
        this.#turnId = null;
        for (const key of this.#approvals.keys()) this.#log(JSON.stringify({ type: 'control_cancel_request', request_id: key }));
        this.#approvals.clear();
        const text = status === 'failed' ? describeError(error) : status === 'interrupted' ? (this.#lastText || 'Interrupted') : this.#lastText;
        return [JSON.stringify({
          type: 'result', subtype: status === 'completed' ? 'success' : status === 'interrupted' ? 'error_during_execution' : 'error',
          is_error: status !== 'completed', result: text, duration_ms: typeof turn.durationMs === 'number' ? turn.durationMs : null,
          session_id: this.#threadId, permission_denials: [],
        })];
      }
      default:
        return [];
    }
  }

  #toolUse(item: J): string[] {
    const id = str(item.id) ?? '';
    let name: string | null = null;
    let input: unknown = {};
    switch (item.type) {
      case 'commandExecution': name = 'Bash'; input = { command: clip(str(item.command) ?? '', 2000) }; break;
      case 'fileChange': {
        const paths = Array.isArray(item.changes) ? item.changes.map(c => str(obj(c)?.path)).filter(Boolean) : [];
        name = 'Edit'; input = { file_path: paths.join(', ') }; break;
      }
      case 'mcpToolCall': name = `mcp__${str(item.server) ?? '?'}__${str(item.tool) ?? '?'}`; input = item.arguments ?? {}; break;
      case 'webSearch': name = 'WebSearch'; input = { query: str(item.query) ?? '' }; break;
    }
    if (!name) return [];
    return [JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, parent_tool_use_id: null })];
  }

  #itemDone(item: J): string[] {
    const id = str(item.id) ?? '';
    if (item.type === 'agentMessage') {
      const text = str(item.text) ?? '';
      if (!text) return [];
      this.#lastText = text;
      return [JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, parent_tool_use_id: null })];
    }
    let text: string;
    let isError: boolean;
    switch (item.type) {
      case 'commandExecution':
        text = clip(str(item.aggregatedOutput) ?? '');
        isError = typeof item.exitCode === 'number' ? item.exitCode !== 0 : item.status !== 'completed';
        break;
      case 'fileChange': case 'mcpToolCall': case 'webSearch':
        text = item.status === 'failed' ? 'failed' : 'done';
        isError = item.status === 'failed' || item.status === 'declined';
        break;
      default:
        return [];
    }
    return [JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: text }] }, parent_tool_use_id: null })];
  }

  // ---- from the coordinator ----

  #toChild(line: string): void {
    let m: J | null;
    try { m = obj(JSON.parse(line)); } catch { throw new RunnerError('bad_line', 'line is not a JSON object'); }
    switch (m?.type) {
      case 'user': this.#userMessage(m); return;
      case 'control_request': this.#control(str(m.request_id) ?? '', obj(m.request) ?? {}); return;
      case 'control_response': this.#decision(obj(m.response) ?? {}); return;
      default: throw new RunnerError('bad_line', `line type ${String(m?.type)} is not allowed`);
    }
  }

  #userMessage(m: J): void {
    const content = obj(m.message)?.content;
    const text = Array.isArray(content)
      ? content.map(obj).filter(b => b?.type === 'text').map(b => str(b!.text) ?? '').join('\n')
      : str(content) ?? '';
    const input = [{ type: 'text', text, text_elements: [] }];
    if (this.#turnId) {
      // A message while a turn runs joins it, as Claude folds one in.
      void this.#request('turn/steer', { threadId: this.#threadId, expectedTurnId: this.#turnId, input }).catch(() => {});
      return;
    }
    const p = codexPermissions(this.#mode);
    void this.#request('turn/start', {
      threadId: this.#threadId, input, approvalPolicy: p.approvalPolicy, sandboxPolicy: p.sandboxPolicy,
      ...(this.#model ? { model: this.#model } : {}), ...(this.#effort ? { effort: this.#effort } : {}),
    }).then(r => {
      const err = obj(r.error);
      if (err) {
        this.#log(JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: `Codex refused the message: ${clip(str(err.message) ?? '', 300)}`, session_id: this.#threadId, permission_denials: [] }));
      }
    }, () => {});
  }

  #control(requestId: string, r: J): void {
    const reply = (ok: boolean, error?: string) => this.#log(JSON.stringify({
      type: 'control_response',
      response: ok ? { subtype: 'success', request_id: requestId, response: {} } : { subtype: 'error', request_id: requestId, error },
    }));
    switch (r.subtype) {
      case 'initialize': reply(true); return;
      case 'interrupt':
        if (this.#turnId) void this.#request('turn/interrupt', { threadId: this.#threadId, turnId: this.#turnId }, 10_000).catch(() => {});
        reply(true);
        return;
      case 'set_model': {
        // Applies from the next turn (turn/start carries it).
        const model = str(r.model);
        if (model !== null && !/^[a-z0-9][a-z0-9.\-[\]]{0,39}$/.test(model)) { reply(false, 'not a model name'); return; }
        if (model) this.#model = model;
        reply(true);
        return;
      }
      default:
        reply(false, `Codex tasks do not support ${String(r.subtype)}`);
    }
  }

  /** An approval card's answer. Never a lasting rule: Allow is accept, Always is acceptForSession, Deny is decline. */
  #decision(r: J): void {
    const key = str(r.request_id) ?? '';
    const id = this.#approvals.get(key);
    if (id === undefined) return;
    this.#approvals.delete(key);
    const answer = obj(r.response) ?? {};
    const always = Array.isArray(answer.updatedPermissions) && answer.updatedPermissions.length > 0;
    const decision = r.subtype === 'success' && answer.behavior === 'allow' ? (always ? 'acceptForSession' : 'accept') : 'decline';
    this.#write({ id, result: { decision } });
  }
}

function describeError(error: J | null): string {
  const message = clip(str(error?.message) ?? 'The turn failed', 500);
  const info = error?.codexErrorInfo;
  const status = obj(obj(info)?.httpConnectionFailed)?.httpStatusCode ?? obj(obj(info)?.responseStreamDisconnected)?.httpStatusCode;
  if (info === 'unauthorized' || status === 401) return `Codex is not signed in on this machine: run \`codex login\` there. (${message})`;
  if (info === 'modelNotFound') return `${message} Choose another model for this task.`;
  if (info === 'usageLimitExceeded') return `Usage limit reached on this ChatGPT plan. (${message})`;
  return message;
}
