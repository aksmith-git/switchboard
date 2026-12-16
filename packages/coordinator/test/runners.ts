import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROTOCOL_VERSION, type CodexHealth, type HealthInfo, type ProcInfo } from '@switchboard/protocol';
import { ProcManager } from '../../runner/src/procManager.ts';
import { resolveProject } from '../../runner/src/projects.ts';
import { ShareRegistry } from '../../runner/src/shares.ts';
import { createRunnerServer, type RunnerServer } from '../../runner/src/server.ts';
import { createSessionStore, encodeProjectDir } from '../../runner/src/sessions.ts';
import { AccountService } from '../../runner/src/account.ts';
import { FAKE_CLAUDE, fakeLocator } from '../../runner/test/fake.ts';
import { CodexDriver } from '../../runner/src/agents/codex.ts';

/** The stand-in Codex CLI (GPT tasks). */
export const FAKE_CODEX = join(import.meta.dirname, '../../../testing/fake-codex.cjs');

export { userLine, waitUntil } from '../../runner/test/fake.ts';

export const RUNNER_TOKEN = 'r'.repeat(40);

/**
 * A made-up Codex rollout file (the shape codexSessions.ts reads): the session_meta line, Codex's own context as a user
 * message (skipped on import), then the messages, alternating user and assistant.
 */
export function codexRollout(cwd: string, sessionId: string, messages: string[], at = new Date('2026-12-01T00:00:00Z'), originator = 'codex_cli_rs'): string {
  const ts = at.toISOString();
  const line = (type: string, payload: object) => JSON.stringify({ timestamp: ts, type, payload });
  return [
    line('session_meta', { id: sessionId, timestamp: ts, cwd, originator, cli_version: '0.0.0-test', source: 'cli', base_instructions: { text: 'You are a coding agent.' } }),
    line('response_item', { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '<permissions>made up</permissions>' }] }),
    line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `<environment_context><cwd>${cwd}</cwd></environment_context>` }] }),
    ...messages.map((text, i) => i % 2 === 0
      ? line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] })
      : line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }], phase: 'final_answer' })),
    line('event_msg', { type: 'token_count', info: null }),
  ].join('\n') + '\n';
}

/** Short timings so reconnects take milliseconds; refused links do not retry during a test. */
export const FAST_LINK = { heartbeatMs: 500, requestTimeoutMs: 15_000, backoff: { minMs: 50, maxMs: 300 }, refusedRetryMs: 60_000, incompatibleRetryMs: 60_000 };

export interface TestRunner {
  name: string;
  url: string;
  dataDir: string;
  procs: ProcManager;
  /** What /health reports for the sign-in check; tests flip it. */
  signedIn: boolean;
  /** What /health reports of the Codex CLI (GPT tasks): ready by default; tests change it. */
  codex: CodexHealth;
  /** What /health reports as the machine's load (busy is counted from the processes). */
  stats: { cpu: number | null; memUsed: number; memTotal: number; uptime: number };
  /** The folder of a project. */
  projectDir(name: string): string;
  /** A folder tasks may share from with the user's approval (stands in for ~/Downloads). */
  downloadsDir: string;
  /** The temp folder tasks and the router may share from freely. */
  tmpDir: string;
  /** (Re)starts on the same port and data folder. */
  start(): Promise<void>;
  /** A clean shutdown: the server closes first (no exit events reach the coordinator), then processes are killed. */
  stop(): Promise<void>;
  /** Like a reboot: stop, then mark the killed processes as still running, so the next start reports them lost. */
  crash(): Promise<void>;
  /** Writes an existing Claude Code session file for a project, last changed minutesAgo minutes ago. */
  writeSession(project: string, sessionId: string, prompts: string[], minutesAgo?: number): void;
  /** Codex's folder for this runner (CODEX_HOME): tests write made-up rollout files under its sessions/. */
  codexHome: string;
  /** Writes a made-up Codex rollout file for a project: alternating user and assistant messages, last changed minutesAgo. */
  writeCodexSession(project: string, sessionId: string, messages: string[], minutesAgo?: number, title?: string): void;
}

export async function startTestRunner(name: string, opts: { projects?: string[]; machineName?: string; router?: boolean; features?: string[]; openUrl?: (url: string) => Promise<unknown>; account?: { signedInAs: string | null; token?: boolean } } = {}): Promise<TestRunner> {
  const root = mkdtempSync(join(tmpdir(), `sb-${name}-`));
  const dataDir = join(root, 'data');
  const claudeProjects = join(root, 'claude-projects');
  const codexHome = join(root, 'codex');
  mkdirSync(claudeProjects, { recursive: true });
  const projectDirs: Record<string, string> = {};
  for (const p of opts.projects ?? ['demo']) {
    projectDirs[p] = join(root, p);
    mkdirSync(projectDirs[p], { recursive: true });
  }
  const downloadsDir = join(root, 'downloads');
  mkdirSync(downloadsDir, { recursive: true });
  const tmpDir = join(root, 'tmp');
  mkdirSync(tmpDir, { recursive: true });
  const routerDir = opts.router ? join(root, 'routers') : null;
  // With `account`: the runner manages its Claude account through the fake claude's `auth` commands.
  let accountService: AccountService | undefined;
  if (opts.account) {
    const authFile = join(root, 'fake-auth.json');
    if (opts.account.signedInAs) writeFileSync(authFile, JSON.stringify({ email: opts.account.signedInAs, orgName: 'Org', subscriptionType: 'max', planTier: 'max_5x' }));
    const env: NodeJS.ProcessEnv = { ...process.env, FAKE_CLAUDE_AUTH_FILE: authFile, FAKE_CLAUDE_LOGIN_EMAIL: 'team@example.com' };
    if (opts.account.token) env.CLAUDE_CODE_OAUTH_TOKEN = 'test-oauth-token';
    accountService = new AccountService({
      locator: { get: async () => ({ path: process.execPath, version: '9.9.9', prefixArgs: [FAKE_CLAUDE] }) },
      env, stateFile: join(root, 'account.json'), urlTimeoutMs: 5000, codeTimeoutMs: 5000,
    });
  }
  let server: RunnerServer | null = null;
  let port = 0;

  const runner: TestRunner = {
    name,
    url: '',
    dataDir,
    procs: null as unknown as ProcManager,
    signedIn: true,
    codex: { path: 'fake-codex', version: '0.170.0', versionOk: true, minVersion: '0.165.0', signedIn: true, method: 'chatgpt' },
    stats: { cpu: 12.5, memUsed: 8e9, memTotal: 16e9, uptime: 3600 },
    projectDir: n => projectDirs[n],
    codexHome,
    downloadsDir,
    tmpDir,
    async start() {
      const procs = new ProcManager({
        dataDir, locator: fakeLocator(), resolveProject: n => resolveProject(projectDirs, n), routerDir,
        env: process.env, platform: process.platform, isClaudeProcess: async () => false,
        killTree: pid => { try { process.kill(pid); } catch { /* already gone */ } },
        drivers: { codex: new CodexDriver({ get: async () => ({ path: process.execPath, version: '0.170.0', prefixArgs: [FAKE_CODEX] }) }) },
      });
      await procs.recover();
      runner.procs = procs;
      const s = createRunnerServer({
        machine: opts.machineName ?? name, token: RUNNER_TOKEN, runnerVersion: '0.0.0-test', procs, features: opts.features, account: accountService, openUrl: opts.openUrl, agents: true,
        callers: { isAllowed: async () => true },
        resolveProject: n => resolveProject(projectDirs, n),
        shares: new ShareRegistry({ resolveProject: n => resolveProject(projectDirs, n), file: join(dataDir, 'shares.json'), tmp: tmpDir, extraRoots: [downloadsDir] }),
        sessions: createSessionStore({ projectsDir: claudeProjects, projects: projectDirs, platform: process.platform, codexHome }),
        health: async (): Promise<HealthInfo> => {
          const account = accountService ? await accountService.status() : undefined;
          return {
          machine: name, hostname: `${name}-host`, os: process.platform, runnerVersion: '0.0.0-test', protocolVersion: PROTOCOL_VERSION,
          claude: { path: 'fake', version: '9.9.9' }, signedIn: account ? account.loggedIn : runner.signedIn, ...(account ? { account } : {}), projects: Object.keys(projectDirs),
          projectDetails: Object.entries(projectDirs).map(([n, path]) => ({ name: n, path, root: null })),
          busy: procs.list().filter(p => p.state === 'running').length, routerCapable: routerDir !== null,
          stats: { ...runner.stats, busy: procs.list().filter(p => p.state === 'running' && p.kind === 'task').length },
          codex: runner.codex,
          };
        },
      });
      await new Promise<void>(resolve => s.server.listen(port, '127.0.0.1', resolve));
      port = (s.server.address() as AddressInfo).port;
      runner.url = `ws://127.0.0.1:${port}`;
      server = s;
    },
    async stop() {
      if (server) { await server.close(); server = null; }
      await runner.procs.shutdown();
    },
    async crash() {
      const running = new Set(runner.procs.list().filter(p => p.state === 'running').map(p => p.procId));
      await runner.stop();
      const file = join(dataDir, 'runner-state.json');
      const state = JSON.parse(readFileSync(file, 'utf8')) as { procs: ProcInfo[] };
      for (const p of state.procs) {
        if (running.has(p.procId)) { p.state = 'running'; p.endedAt = null; p.exitCode = null; }
      }
      writeFileSync(file, JSON.stringify(state));
    },
    writeSession(project, sessionId, prompts, minutesAgo = 60) {
      const dir = join(claudeProjects, encodeProjectDir(projectDirs[project]));
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${sessionId}.jsonl`);
      writeFileSync(file, prompts.map(p => JSON.stringify({ type: 'user', message: { role: 'user', content: p }, timestamp: new Date().toISOString() })).join('\n') + '\n');
      const at = new Date(Date.now() - minutesAgo * 60_000);
      utimesSync(file, at, at);
    },
    writeCodexSession(project, sessionId, messages, minutesAgo = 60, title) {
      const at = new Date(Date.now() - minutesAgo * 60_000);
      const dir = join(codexHome, 'sessions', String(at.getUTCFullYear()), String(at.getUTCMonth() + 1).padStart(2, '0'), String(at.getUTCDate()).padStart(2, '0'));
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `rollout-${at.toISOString().slice(0, 19).replace(/:/g, '-')}-${sessionId}.jsonl`);
      writeFileSync(file, codexRollout(projectDirs[project], sessionId, messages, at));
      utimesSync(file, at, at);
      if (title) appendFileSync(join(codexHome, 'session_index.jsonl'), JSON.stringify({ id: sessionId, thread_name: title, updated_at: at.toISOString() }) + '\n');
    },
  };
  await runner.start();
  return runner;
}
