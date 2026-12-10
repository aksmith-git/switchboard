import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Effort, ExitEvent, ProcInfo, ProcState, SessionEvent, SpawnResult, TitleResult } from '@switchboard/protocol';
import type { ClaudeInstall } from './claudeLocator.ts';
import { buildClaudeArgs, buildClaudeEnv, type RouterSpec, type TaskSpec } from './commandLine.ts';
import { RunnerError } from './errors.ts';
import { OutputLog } from './outputLog.ts';
import { suggestTitle } from './titles.ts';

const execFileAsync = promisify(execFile);
const WEEK_MS = 7 * 24 * 60 * 60_000;

export type SpawnInput =
  | { kind: 'task'; project: string; mode: 'auto' | 'bypass'; resumeSessionId?: string; fork?: boolean; model?: string; effort?: Effort; mcp?: { url: string; token: string } }
  | { kind: 'router'; routerId: string; systemPrompt: string; mcp: { url: string; token: string }; resumeSessionId?: string; model?: string; effort?: Effort };

export interface ProcManagerDeps {
  dataDir: string;
  locator: { get(): Promise<ClaudeInstall | null> };
  resolveProject: (name: string) => string;
  routerDir: string | null;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  isClaudeProcess?: (pid: number) => Promise<boolean>;
  killTree?: (pid: number) => void;
}

export interface Attachment {
  replay: Array<{ seq: number; line: string }>;
  unsubscribe: () => void;
  exited: ExitEvent | null;
  lastSeq: number;
  state: ProcState;
}

interface Proc {
  info: ProcInfo;
  log: OutputLog | null;
  child: ChildProcess | null;
  stderrTail: string;
  sessionSeen: boolean;
  tempFiles: string[];
  exited: Promise<void>;
  resolveExited: () => void;
}

function newProc(info: ProcInfo, child: ChildProcess | null, log: OutputLog | null, tempFiles: string[]): Proc {
  let resolveExited = () => {};
  const exited = new Promise<void>(r => { resolveExited = r; });
  if (info.state !== 'running') resolveExited();
  return { info, log, child, stderrTail: '', sessionSeen: false, tempFiles, exited, resolveExited };
}

export function defaultKillTree(platform: NodeJS.Platform): (pid: number) => void {
  return pid => {
    if (platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
      return;
    }
    try { process.kill(-pid, 'SIGKILL'); } catch {
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  };
}

export function defaultIsClaudeProcess(platform: NodeJS.Platform): (pid: number) => Promise<boolean> {
  return async pid => {
    try {
      const { stdout } = platform === 'win32'
        ? await execFileAsync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true })
        : await execFileAsync('ps', ['-p', String(pid), '-o', 'comm=']);
      return stdout.toLowerCase().includes('claude');
    } catch {
      return false;
    }
  };
}

/** Starts, holds, feeds, ends and recovers claude processes. Emits 'exit' and 'session' for every process. */
export class ProcManager extends EventEmitter<{ exit: [ExitEvent]; session: [SessionEvent]; busy: [number] }> {
  readonly #deps: ProcManagerDeps;
  readonly #procs = new Map<string, Proc>();
  readonly #stateFile: string;
  readonly #logDir: string;

  constructor(deps: ProcManagerDeps) {
    super();
    this.#deps = deps;
    this.#stateFile = join(deps.dataDir, 'runner-state.json');
    this.#logDir = join(deps.dataDir, 'logs');
    mkdirSync(this.#logDir, { recursive: true });
  }

  /** Loads the previous run's processes: running ones are lost (their leftover claude is killed). */
  async recover(now = Date.now()): Promise<void> {
    const isClaude = this.#deps.isClaudeProcess ?? defaultIsClaudeProcess(this.#deps.platform);
    for (const info of this.#readState()) {
      if (info.state === 'running') {
        if (info.pid !== null && (await isClaude(info.pid))) this.#killTree(info.pid);
        info.state = 'lost';
        info.endedAt = new Date(now).toISOString();
      }
      this.#procs.set(info.procId, newProc(info, null, null, []));
    }
    this.cleanup(now);
  }

  /** Forgets processes that ended more than 7 days ago and deletes their logs. */
  cleanup(now = Date.now()): void {
    for (const [procId, p] of this.#procs) {
      if (p.info.state === 'running' || !p.info.endedAt) continue;
      if (now - Date.parse(p.info.endedAt) < WEEK_MS) continue;
      rmSync(this.#logFile(procId), { force: true });
      this.#procs.delete(procId);
    }
    this.#saveState();
  }

  async spawn(input: SpawnInput): Promise<SpawnResult> {
    const forking = input.kind === 'task' && input.fork === true;
    if (forking && !input.resumeSessionId) throw new RunnerError('bad_request', 'fork needs resumeSessionId');
    let cwd: string;
    if (input.kind === 'task') {
      cwd = this.#deps.resolveProject(input.project);
    } else {
      if (!this.#deps.routerDir) throw new RunnerError('router_not_enabled', 'this runner does not host router sessions');
      cwd = join(this.#deps.routerDir, input.routerId);
    }
    const claude = await this.#deps.locator.get();
    if (!claude) throw new RunnerError('claude_not_found', 'no Claude Code install found on this machine');

    const procId = randomUUID();
    const sessionId = input.resumeSessionId && !forking ? input.resumeSessionId : randomUUID();
    const tempFiles: string[] = [];
    const tmpFile = (name: string) => {
      const tmp = join(this.#deps.dataDir, 'tmp');
      mkdirSync(tmp, { recursive: true });
      const file = join(tmp, `${procId}.${name}`);
      tempFiles.push(file);
      return file;
    };
    // The Switchboard MCP server, with the process's own token (the file is only readable by this user).
    const writeMcpConfig = (mcp: { url: string; token: string }) => {
      const file = tmpFile('mcp.json');
      writeFileSync(file, JSON.stringify({
        mcpServers: { switchboard: { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } } },
      }), { mode: 0o600 });
      return file;
    };
    let spec: TaskSpec | RouterSpec;
    if (input.kind === 'task') {
      spec = { kind: 'task', mode: input.mode, sessionId, resumeSessionId: input.resumeSessionId, fork: input.fork, model: input.model, effort: input.effort };
      if (input.mcp) spec.mcpConfigFile = writeMcpConfig(input.mcp);
    } else {
      mkdirSync(cwd, { recursive: true });
      const mcpConfigFile = writeMcpConfig(input.mcp);
      const systemPromptFile = tmpFile('prompt.md');
      writeFileSync(systemPromptFile, input.systemPrompt, { mode: 0o600 });
      spec = { kind: 'router', sessionId, resumeSessionId: input.resumeSessionId, model: input.model, effort: input.effort, mcpConfigFile, systemPromptFile };
    }

    const info: ProcInfo = {
      procId, kind: input.kind,
      project: input.kind === 'task' ? input.project : null,
      routerId: input.kind === 'router' ? input.routerId : null,
      mode: input.kind === 'router' ? 'dontAsk' : input.mode,
      sessionId, pid: null, startedAt: new Date().toISOString(), endedAt: null, state: 'running', exitCode: null, lastSeq: 0,
    };
    const child = spawn(claude.path, [...(claude.prefixArgs ?? []), ...buildClaudeArgs(spec)], {
      cwd, env: buildClaudeEnv(this.#deps.env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      detached: this.#deps.platform !== 'win32',
    });
    info.pid = child.pid ?? null;
    const proc = newProc(info, child, new OutputLog(this.#logFile(procId)), tempFiles);
    this.#procs.set(procId, proc);
    this.#wire(proc, child);
    this.#saveState();
    this.emit('busy', this.#running());
    return { procId, sessionId };
  }

  /** Writes one stream-json line to Claude's stdin. Only user messages and control messages are allowed. */
  send(procId: string, line: string): void {
    const proc = this.#get(procId);
    if (proc.info.state !== 'running' || !proc.child) throw new RunnerError('proc_exited', 'the process has ended');
    let type: unknown;
    try { type = (JSON.parse(line) as { type?: unknown }).type; } catch { throw new RunnerError('bad_line', 'line is not a JSON object'); }
    if (type !== 'user' && type !== 'control_request' && type !== 'control_response') {
      throw new RunnerError('bad_line', `line type ${String(type)} is not allowed`);
    }
    proc.child.stdin!.write(line.replace(/[\r\n]/g, '') + '\n');
  }

  /** Ends a process: closes stdin (Claude exits when no turn is running), then kills it after graceMs. */
  async kill(procId: string, graceMs = 10_000): Promise<void> {
    const proc = this.#get(procId);
    if (proc.info.state !== 'running' || !proc.child) return;
    proc.child.stdin!.end();
    const force = setTimeout(() => {
      if (proc.info.state === 'running' && proc.info.pid !== null) this.#killTree(proc.info.pid);
    }, graceMs);
    const giveUp = new Promise<void>(r => setTimeout(r, graceMs + 10_000).unref());
    await Promise.race([proc.exited, giveUp]);
    clearTimeout(force);
  }

  /** A short title for a thread's first message (titles.ts): a process of its own, not listed, logged or kept. */
  title(text: string, model?: string): Promise<TitleResult> {
    const { locator, env, platform, dataDir } = this.#deps;
    return suggestTitle({ locator, env, platform, cwd: join(dataDir, 'titles'), killTree: pid => this.#killTree(pid) }, text, model);
  }

  list(): ProcInfo[] {
    return [...this.#procs.values()].map(p => ({ ...p.info }));
  }

  /** Lines from fromSeq on, then live lines through onLine. Synchronous, so nothing is missed in between. */
  attach(procId: string, fromSeq: number, onLine: (seq: number, line: string) => void): Attachment {
    const proc = this.#get(procId);
    proc.log ??= new OutputLog(this.#logFile(procId));
    const replay = proc.log.readFrom(fromSeq);
    const running = proc.info.state === 'running';
    return {
      replay,
      unsubscribe: running ? proc.log.subscribe(onLine) : () => {},
      exited: running ? null : { t: 'exit', procId, code: proc.info.exitCode, signal: null, stderrTail: proc.stderrTail },
      lastSeq: proc.log.lastSeq,
      state: proc.info.state,
    };
  }

  /** Kills every running process and waits for them (tests and shutdown). */
  async shutdown(): Promise<void> {
    const running = [...this.#procs.values()].filter(p => p.info.state === 'running');
    for (const p of running) if (p.info.pid !== null) this.#killTree(p.info.pid);
    await Promise.all(running.map(p => p.exited));
  }

  #wire(proc: Proc, child: ChildProcess): void {
    let buf = '';
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (line.length > 0) this.#onLine(proc, line);
      }
    });
    child.stdout!.on('end', () => {
      const rest = buf.trim();
      buf = '';
      if (rest) this.#onLine(proc, rest);
    });
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (chunk: string) => { proc.stderrTail = (proc.stderrTail + chunk).slice(-4000); });
    child.stdin!.on('error', () => { /* the process went away; 'close' reports it */ });
    child.on('error', err => {
      proc.stderrTail = (proc.stderrTail + '\n' + err.message).slice(-4000);
      if (child.pid === undefined) this.#finish(proc, null, null);
    });
    child.on('close', (code, signal) => this.#finish(proc, code, signal));
  }

  #onLine(proc: Proc, line: string): void {
    proc.info.lastSeq = proc.log!.append(line);
    if (proc.sessionSeen || !line.includes('"session_id"')) return;
    try {
      const o = JSON.parse(line) as { session_id?: unknown };
      if (typeof o.session_id !== 'string' || o.session_id.length === 0) return;
      proc.sessionSeen = true;
      if (o.session_id !== proc.info.sessionId) {
        proc.info.sessionId = o.session_id;
        this.#saveState();
      }
      this.emit('session', { t: 'session', procId: proc.info.procId, sessionId: o.session_id });
    } catch {
      /* not JSON: kept in the log as is */
    }
  }

  #finish(proc: Proc, code: number | null, signal: NodeJS.Signals | null): void {
    if (proc.info.state !== 'running') return;
    proc.info.state = 'exited';
    proc.info.exitCode = code;
    proc.info.endedAt = new Date().toISOString();
    proc.child = null;
    for (const f of proc.tempFiles) rmSync(f, { force: true });
    this.#saveState();
    proc.resolveExited();
    this.emit('exit', { t: 'exit', procId: proc.info.procId, code, signal, stderrTail: proc.stderrTail });
    this.emit('busy', this.#running());
  }

  /** How many processes are running (the Mac stays awake while this is above 0). */
  #running(): number {
    let n = 0;
    for (const p of this.#procs.values()) if (p.info.state === 'running') n++;
    return n;
  }

  #get(procId: string): Proc {
    const proc = this.#procs.get(procId);
    if (!proc) throw new RunnerError('unknown_proc', `no process ${procId}`);
    return proc;
  }

  #logFile(procId: string): string {
    return join(this.#logDir, `${procId}.jsonl`);
  }

  #killTree(pid: number): void {
    (this.#deps.killTree ?? defaultKillTree(this.#deps.platform))(pid);
  }

  #readState(): ProcInfo[] {
    if (!existsSync(this.#stateFile)) return [];
    try {
      const saved = JSON.parse(readFileSync(this.#stateFile, 'utf8')) as { procs?: unknown };
      return Array.isArray(saved.procs) ? (saved.procs as ProcInfo[]) : [];
    } catch {
      return [];
    }
  }

  #saveState(): void {
    const tmp = this.#stateFile + '.tmp';
    writeFileSync(tmp, JSON.stringify({ procs: this.list() }, null, 2));
    renameSync(tmp, this.#stateFile);
  }
}
