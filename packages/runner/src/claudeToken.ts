import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// On the Mac, Claude runs unattended under launchd, where the interactive sign-in can expire with nobody there to
// renew it. The user can keep a long-lived token from `claude setup-token` in the login Keychain (a generic password,
// for example "claude-runner-token"). When the runner config names that item, the runner
// reads it once at start and gives it to every Claude it starts as CLAUDE_CODE_OAUTH_TOKEN. Missing item: Claude
// falls back to the normal sign-in. The token is never logged.

export type ExecFn = (file: string, args: string[]) => Promise<string>;

const execFileAsync = promisify(execFile);
const defaultExec: ExecFn = async (file, args) => (await execFileAsync(file, args, { timeout: 10_000 })).stdout;

export async function readKeychainToken(item: string | null, platform: NodeJS.Platform, exec: ExecFn = defaultExec): Promise<string | null> {
  if (!item || platform !== 'darwin') return null;
  try {
    const token = (await exec('/usr/bin/security', ['find-generic-password', '-s', item, '-w'])).trim();
    return token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

export function withClaudeToken(env: NodeJS.ProcessEnv, token: string | null): NodeJS.ProcessEnv {
  return token ? { ...env, CLAUDE_CODE_OAUTH_TOKEN: token } : env;
}
