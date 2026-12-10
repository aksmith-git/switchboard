import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import type { TitleResult } from '@switchboard/protocol';
import type { ClaudeInstall } from './claudeLocator.ts';
import { buildClaudeEnv, buildTitleArgs } from './commandLine.ts';
import { RunnerError } from './errors.ts';

/** The model a title request uses when it names none. */
export const DEFAULT_TITLE_MODEL = 'haiku';
/** Under the coordinator's 30 s request timeout, so a slow Claude is ended here rather than left running. */
export const TITLE_TIMEOUT_MS = 25_000;
/** The longest reply passed back (the coordinator cuts titles much shorter). */
const REPLY_MAX = 200;

export interface TitleDeps {
  locator: { get(): Promise<ClaudeInstall | null> };
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  /** An empty folder to run in (no project's CLAUDE.md or settings around it). */
  cwd: string;
  killTree: (pid: number) => void;
  timeoutMs?: number;
}

/**
 * Asks Claude for a short title for a thread's first message: one turn of a short-lived process with no tools, then
 * stdin closes and it exits. Answers Claude's reply as it came. Claude's output is never logged.
 */
export async function suggestTitle(deps: TitleDeps, text: string, model = DEFAULT_TITLE_MODEL): Promise<TitleResult> {
  const claude = await deps.locator.get();
  if (!claude) throw new RunnerError('claude_not_found', 'no Claude Code install found on this machine');
  mkdirSync(deps.cwd, { recursive: true });
  const child = spawn(claude.path, [...(claude.prefixArgs ?? []), ...buildTitleArgs(model)], {
    cwd: deps.cwd, env: buildClaudeEnv(deps.env), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    detached: deps.platform !== 'win32',
  });
  return new Promise<TitleResult>((resolve, reject) => {
    let settled = false;
    let buf = '';
    const done = (err: RunnerError | null, title?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve({ title: title! });
    };
    const timer = setTimeout(() => {
      if (child.pid !== undefined && child.exitCode === null) deps.killTree(child.pid);
      done(new RunnerError('internal', 'Claude did not suggest a title in time'));
    }, deps.timeoutMs ?? TITLE_TIMEOUT_MS);
    const onLine = (line: string) => {
      let o: { type?: unknown; is_error?: unknown; subtype?: unknown; result?: unknown };
      try { o = JSON.parse(line) as typeof o; } catch { return; }
      if (o.type !== 'result') return;
      if (o.is_error === true || typeof o.result !== 'string') {
        done(new RunnerError('internal', `Claude could not suggest a title (${typeof o.subtype === 'string' ? o.subtype : 'error'})`));
      } else {
        done(null, o.result.trim().slice(0, REPLY_MAX));
      }
    };
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        onLine(buf.slice(0, i).trim());
        buf = buf.slice(i + 1);
      }
    });
    child.stderr!.resume();
    child.stdin!.on('error', () => { /* the process went away; 'close' reports it */ });
    child.on('error', err => done(new RunnerError('internal', `Claude did not start: ${err.message}`)));
    child.on('close', code => {
      if (buf.trim()) onLine(buf.trim());
      done(new RunnerError('internal', `Claude exited with code ${code ?? 'none'} before suggesting a title`));
    });
    const line = JSON.stringify({
      type: 'user', message: { role: 'user', content: [{ type: 'text', text: `<message>\n${text}\n</message>` }] },
      parent_tool_use_id: null, session_id: '',
    });
    // The one message, then end of input: Claude answers it and exits.
    child.stdin!.end(line + '\n');
  });
}
