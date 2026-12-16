import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { buildCodexEnv } from './agents/codexArgs.ts';
import { compareVersions, parseVersion } from './claudeLocator.ts';

const execFileAsync = promisify(execFile);

/**
 * The oldest Codex CLI Switchboard drives: the version its app-server was probed with (docs/notes/codex-cli.md). The
 * app-server protocol is marked experimental, so an older one may lack what the runner sends.
 */
export const MIN_CODEX_VERSION = '0.165.0';

/** A Codex CLI executable. prefixArgs go before Codex's own arguments (tests run node + the fake script). */
export interface CodexInstall {
  path: string;
  version: string;
  prefixArgs?: string[];
}

/** The native binaries an npm install of @openai/codex carries (Windows cannot spawn its .cmd shim without a shell). */
function npmVendored(pkgDir: string, exe: string): string[] {
  const out: string[] = [];
  const scan = (base: string) => {
    const vendor = join(base, 'vendor');
    if (!existsSync(vendor)) return;
    for (const target of readdirSync(vendor)) out.push(join(vendor, target, 'codex', exe));
  };
  scan(join(pkgDir, '@openai', 'codex'));
  const scope = join(pkgDir, '@openai');
  if (existsSync(scope)) for (const name of readdirSync(scope)) if (name.startsWith('codex-')) scan(join(scope, name));
  return out;
}

/** Every Codex CLI executable that exists on this machine, in no particular order. */
export function codexCandidatePaths(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string[] {
  const exe = platform === 'win32' ? 'codex.exe' : 'codex';
  const out: string[] = [];
  if (platform === 'win32') {
    if (env.APPDATA) out.push(...npmVendored(join(env.APPDATA, 'npm', 'node_modules'), exe));
  } else {
    out.push('/opt/homebrew/bin/codex', '/usr/local/bin/codex');
    for (const prefix of ['/opt/homebrew/lib/node_modules', '/usr/local/lib/node_modules']) out.push(...npmVendored(prefix, exe));
  }
  out.push(join(home, '.local', 'bin', exe));
  // The CLI the Codex desktop app keeps for its own use (macOS): the native binary, not the shell script beside it.
  if (platform === 'darwin') out.push(join(home, '.codex', 'plugins', '.plugin-appserver', 'codex-cli', 'CodexCLI.app', 'Contents', 'MacOS', 'codex'));
  return out.filter(p => { try { return existsSync(p); } catch { return false; } });
}

async function versionOf(path: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(path, ['--version'], { timeout: 20_000, windowsHide: true });
    return parseVersion(stdout);
  } catch {
    return null;
  }
}

export interface FindCodexOptions {
  configured: string | null;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  candidates?: () => string[];
  getVersion?: (path: string) => Promise<string | null>;
}

/** The configured path, or the newest install that answers `--version`. */
export async function findCodex(opts: FindCodexOptions): Promise<CodexInstall | null> {
  const getVersion = opts.getVersion ?? versionOf;
  const paths = opts.configured ? [opts.configured] : (opts.candidates ?? (() => codexCandidatePaths(opts.platform, opts.env, opts.home)))();
  let best: CodexInstall | null = null;
  for (const path of paths) {
    const version = await getVersion(path);
    if (version && (!best || compareVersions(version, best.version) > 0)) best = { path, version };
  }
  return best;
}

export function codexVersionOk(version: string): boolean {
  return compareVersions(version, MIN_CODEX_VERSION) >= 0;
}

/** How Codex is signed in: with ChatGPT (the user's plan), with an API key (bills the API), or not (null: unknown). */
export interface CodexSignIn { signedIn: boolean | null; method: 'chatgpt' | 'apikey' | null }

/**
 * `codex login status`: exit 0 when signed in. Its output is only matched here for the method and never kept or logged
 * (it can show part of an API key).
 */
export async function codexSignIn(install: CodexInstall | null, env: NodeJS.ProcessEnv): Promise<CodexSignIn> {
  if (!install) return { signedIn: null, method: null };
  const method = (text: string): CodexSignIn['method'] => (/chatgpt/i.test(text) ? 'chatgpt' : /api key/i.test(text) ? 'apikey' : null);
  try {
    const { stdout, stderr } = await execFileAsync(install.path, [...(install.prefixArgs ?? []), 'login', 'status'], {
      timeout: 30_000, windowsHide: true, env: buildCodexEnv(env),
    });
    return { signedIn: true, method: method(`${stdout}\n${stderr}`) };
  } catch (e) {
    const x = e as { code?: unknown; killed?: boolean };
    // A number: Codex ran and said no. Anything else (not found, timed out): unknown.
    return typeof x.code === 'number' && !x.killed ? { signedIn: false, method: null } : { signedIn: null, method: null };
  }
}
