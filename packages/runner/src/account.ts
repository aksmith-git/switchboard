import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import type { AccountInfo, AccountLoginStarted } from '@switchboard/protocol';
import type { ClaudeInstall } from './claudeLocator.ts';
import { buildClaudeEnv } from './commandLine.ts';
import { RunnerError } from './errors.ts';

// The Claude account this machine's runner uses, and how to change it from the app.
//
// What Claude uses, strongest first: CLAUDE_CODE_OAUTH_TOKEN (the long-lived token from the runner's Keychain item,
// claudeToken.ts), then Claude's own stored sign-in (the login Keychain on a Mac, ~/.claude/.credentials.json on
// Windows). A token wins over a sign-in and `claude auth status` then names nobody, so on a Mac set up with a token a
// fresh `claude auth login` changes nothing the runner's Claudes see. That is why switching accounts there was hard.
//
// Signing in from the app therefore does two things: runs `claude auth login` (with no token in its environment) and,
// once that succeeds, stops giving the token to the Claudes this runner starts from then on (remembered in
// <dataDir>/account.json, so a restart keeps it). Claudes already running keep the credential they started with.
//
// `claude auth login` without a terminal prints the sign-in address and waits at "Paste code here": the user signs in
// on any device and the page shows a code, which is written to its input. Neither the code nor the tokens are logged.

const execFileAsync = promisify(execFile);

export interface AccountDeps {
  locator: { get(): Promise<ClaudeInstall | null> };
  /** The environment the runner's Claudes get: holds CLAUDE_CODE_OAUTH_TOKEN while the token is in use. Changed in place. */
  env: NodeJS.ProcessEnv;
  /** <dataDir>/account.json. */
  stateFile: string;
  platform?: NodeJS.Platform;
  /** How long to wait for the sign-in address (default 20 s), for the result after the code (25 s: the link gives up on a request after 30), and before a login is abandoned (10 min). */
  urlTimeoutMs?: number;
  codeTimeoutMs?: number;
  loginTtlMs?: number;
  /** Called after the account may have changed (the runner drops its cached sign-in check). */
  onChange?: () => void;
}

interface Status {
  loggedIn: boolean | null;
  email: string | null;
  orgName: string | null;
  plan: string | null;
  planTier: string | null;
  apiProvider: string | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** What `claude auth status` printed, or null when it is not its JSON. Pure. */
export function parseStatus(text: string | undefined): Status | null {
  try {
    const d = JSON.parse(text ?? '') as Record<string, unknown>;
    return {
      loggedIn: typeof d.loggedIn === 'boolean' ? d.loggedIn : null,
      email: str(d.email), orgName: str(d.orgName), plan: str(d.subscriptionType), planTier: str(d.planTier), apiProvider: str(d.apiProvider),
    };
  } catch {
    return null;
  }
}

/** The first https address in the login's output, or null. Pure. */
export function loginUrl(output: string): string | null {
  // eslint-disable-next-line no-control-regex
  const clean = output.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
  return /https:\/\/[^\s"'<>]+/.exec(clean)?.[0] ?? null;
}

export class AccountService {
  readonly #d: AccountDeps;
  #login: { child: ChildProcess; output: string; before: string; timer: ReturnType<typeof setTimeout>; exited: Promise<number | null> } | null = null;

  constructor(deps: AccountDeps) {
    this.#d = deps;
  }

  /** The long-lived token is being given to Claude. */
  get tokenInUse(): boolean {
    return !!this.#d.env.CLAUDE_CODE_OAUTH_TOKEN;
  }

  /** The user asked (earlier, from the app) for the stored sign-in instead of the token. */
  static tokenDisabled(stateFile: string): boolean {
    try { return (JSON.parse(readFileSync(stateFile, 'utf8')) as { tokenDisabled?: unknown }).tokenDisabled === true; } catch { return false; }
  }

  async #run(install: ClaudeInstall, args: string[], env: NodeJS.ProcessEnv): Promise<string | undefined> {
    try {
      return (await execFileAsync(install.path, [...(install.prefixArgs ?? []), ...args], { timeout: 30_000, windowsHide: true, env: buildClaudeEnv(env) })).stdout;
    } catch (e) {
      return (e as { stdout?: string }).stdout;
    }
  }

  #withoutToken(): NodeJS.ProcessEnv {
    const { CLAUDE_CODE_OAUTH_TOKEN: _token, ...rest } = this.#d.env;
    return rest;
  }

  /** The account Claude uses on this machine, as tasks see it, and (with a token in use) the sign-in it hides. */
  async status(): Promise<AccountInfo> {
    const install = await this.#d.locator.get();
    const none: AccountInfo = {
      credential: 'unknown', loggedIn: null, email: null, orgName: null, plan: null, planTier: null, apiProvider: null, tokenOverrides: false, stored: null,
    };
    if (!install) return none;
    const effective = parseStatus(await this.#run(install, ['auth', 'status'], this.#d.env));
    if (!effective) return none;
    if (!this.tokenInUse) {
      return { ...none, ...effective, credential: effective.loggedIn ? 'login' : effective.loggedIn === false ? 'none' : 'unknown' };
    }
    const stored = parseStatus(await this.#run(install, ['auth', 'status'], this.#withoutToken()));
    return {
      credential: 'token', loggedIn: effective.loggedIn, email: null, orgName: null, plan: null, planTier: null, apiProvider: effective.apiProvider,
      tokenOverrides: true,
      stored: stored?.loggedIn ? { email: stored.email, orgName: stored.orgName, plan: stored.plan, planTier: stored.planTier } : null,
    };
  }

  /** Starts `claude auth login` and answers with the address to sign in at. A login already waiting is abandoned. */
  async loginStart(o: { email?: string; sso?: boolean } = {}): Promise<AccountLoginStarted> {
    this.loginCancel();
    const install = await this.#d.locator.get();
    if (!install) throw new RunnerError('claude_not_found', 'Claude Code is not installed on this machine');
    const env = buildClaudeEnv(this.#withoutToken());
    // Nothing should open a browser on this machine: the user signs in on whatever device they are holding.
    if ((this.#d.platform ?? process.platform) !== 'win32') env.BROWSER = process.platform === 'darwin' ? '/usr/bin/true' : 'true';
    const args = ['auth', 'login', '--claudeai', ...(o.email ? ['--email', o.email] : []), ...(o.sso ? ['--sso'] : [])];
    const before = await this.#storedIdentity();
    const child = spawn(install.path, [...(install.prefixArgs ?? []), ...args], { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const login = {
      child, output: '', before,
      timer: setTimeout(() => this.loginCancel(), this.#d.loginTtlMs ?? 10 * 60_000),
      exited: new Promise<number | null>(resolve => { child.on('exit', code => resolve(code)); child.on('error', () => resolve(null)); }),
    };
    login.timer.unref();
    this.#login = login;
    const add = (d: Buffer) => { login.output = (login.output + d.toString()).slice(-8000); };
    child.stdout?.on('data', add);
    child.stderr?.on('data', add);
    child.stdin?.on('error', () => {});

    const deadline = Date.now() + (this.#d.urlTimeoutMs ?? 20_000);
    for (;;) {
      const url = loginUrl(login.output);
      if (url) return { url };
      if (child.exitCode !== null || Date.now() > deadline) break;
      await new Promise(r => setTimeout(r, 50));
    }
    this.loginCancel();
    throw new RunnerError('account_error', 'Claude did not give a sign-in address');
  }

  /** Gives the login the code the sign-in page showed. Answers with the account once Claude has signed in. */
  async loginCode(code: string): Promise<AccountInfo> {
    const login = this.#login;
    if (!login || login.child.exitCode !== null) throw new RunnerError('account_error', 'There is no sign-in waiting for a code. Start again.');
    login.child.stdin?.write(`${code}\n`);
    const timeout = Symbol('timeout');
    const result = await Promise.race([login.exited, new Promise<symbol>(r => setTimeout(() => r(timeout), this.#d.codeTimeoutMs ?? 25_000).unref())]);
    clearTimeout(login.timer);
    if (result === timeout) {
      // Claude may have signed in and not exited. Only a stored account that differs from the one before counts (the old
      // one stays signed in while a wrong code fails), then stop it either way.
      const changed = (await this.#storedIdentity()) !== login.before;
      this.loginCancel();
      if (!changed) throw new RunnerError('account_error', 'Claude did not accept the code. Start again.');
    } else {
      this.#login = null;
      if (result !== 0) throw new RunnerError('account_error', 'Claude did not accept the code. Start again.');
    }
    this.#useStoredSignIn();
    return this.status();
  }

  loginCancel(): void {
    const login = this.#login;
    this.#login = null;
    if (!login) return;
    clearTimeout(login.timer);
    try { login.child.kill(); } catch { /* gone */ }
  }

  /** Signs out of the stored sign-in, and stops giving Claude the token (so the machine shows signed out). */
  async logout(): Promise<AccountInfo> {
    this.loginCancel();
    const install = await this.#d.locator.get();
    if (!install) throw new RunnerError('claude_not_found', 'Claude Code is not installed on this machine');
    this.#useStoredSignIn();
    await this.#run(install, ['auth', 'logout'], this.#withoutToken());
    return this.status();
  }

  /** Who the stored sign-in is, as one string ('' when signed out): to tell whether a login changed it. */
  async #storedIdentity(): Promise<string> {
    const install = await this.#d.locator.get();
    const st = install ? parseStatus(await this.#run(install, ['auth', 'status'], this.#withoutToken())) : null;
    return st?.loggedIn ? `${st.email ?? ''}|${st.orgName ?? ''}|${st.planTier ?? ''}` : '';
  }

  /** From now on Claudes this runner starts use the stored sign-in, not the token (kept across restarts). */
  #useStoredSignIn(): void {
    if (this.tokenInUse) {
      delete this.#d.env.CLAUDE_CODE_OAUTH_TOKEN;
      try { writeFileSync(this.#d.stateFile, JSON.stringify({ tokenDisabled: true })); } catch { /* the choice lasts until the runner restarts */ }
    }
    this.#d.onChange?.();
  }
}
