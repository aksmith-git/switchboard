import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { buildClaudeEnv } from './commandLine.ts';

const execFileAsync = promisify(execFile);

/** A Claude Code executable. prefixArgs go before Claude's own arguments (tests run node + the fake script). */
export interface ClaudeInstall {
  path: string;
  version: string;
  prefixArgs?: string[];
}

export function parseVersion(text: string): string | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  return m ? m[0] : null;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

function obsoleteFolders(extensionsDir: string): Set<string> {
  try {
    return new Set(Object.keys(JSON.parse(readFileSync(join(extensionsDir, '.obsolete'), 'utf8')) as object));
  } catch {
    return new Set();
  }
}

/** Every Claude Code executable that exists on this machine, in no particular order. */
export function candidatePaths(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, home: string): string[] {
  const exe = platform === 'win32' ? 'claude.exe' : 'claude';
  const out: string[] = [];
  if (platform === 'win32' && env.APPDATA) {
    out.push(join(env.APPDATA, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', exe));
  }
  out.push(join(home, '.local', 'bin', exe));
  if (platform !== 'win32') out.push('/opt/homebrew/bin/claude', '/usr/local/bin/claude');
  for (const dir of [join(home, '.vscode', 'extensions'), join(home, '.vscode-insiders', 'extensions')]) {
    if (!existsSync(dir)) continue;
    const obsolete = obsoleteFolders(dir);
    for (const name of readdirSync(dir)) {
      if (!name.startsWith('anthropic.claude-code-') || obsolete.has(name)) continue;
      out.push(join(dir, name, 'resources', 'native-binary', exe));
    }
  }
  return out.filter(p => existsSync(p));
}

async function versionOf(path: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(path, ['--version'], { timeout: 20_000, windowsHide: true });
    return parseVersion(stdout);
  } catch {
    return null;
  }
}

export interface FindClaudeOptions {
  configured: string | null;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
  candidates?: () => string[];
  getVersion?: (path: string) => Promise<string | null>;
}

/** The configured path, or the newest install that answers `--version`. */
export async function findClaude(opts: FindClaudeOptions): Promise<ClaudeInstall | null> {
  const getVersion = opts.getVersion ?? versionOf;
  const paths = opts.configured
    ? [opts.configured]
    : (opts.candidates ?? (() => candidatePaths(opts.platform, opts.env, opts.home)))();
  let best: ClaudeInstall | null = null;
  for (const path of paths) {
    const version = await getVersion(path);
    if (version && (!best || compareVersions(version, best.version) > 0)) best = { path, version };
  }
  return best;
}

/** Whether Claude is signed in on this machine (`claude auth status`); null when it cannot tell. Never log the output. */
export async function claudeSignedIn(install: ClaudeInstall | null, env: NodeJS.ProcessEnv): Promise<boolean | null> {
  if (!install) return null;
  const parse = (text: string | undefined): boolean | null => {
    try { return (JSON.parse(text ?? '') as { loggedIn?: unknown }).loggedIn === true; } catch { return null; }
  };
  try {
    const { stdout } = await execFileAsync(install.path, [...(install.prefixArgs ?? []), 'auth', 'status'], {
      timeout: 30_000, windowsHide: true, env: buildClaudeEnv(env),
    });
    return parse(stdout);
  } catch (e) {
    return parse((e as { stdout?: string }).stdout);
  }
}
