import { describe, expect, it } from 'vitest';
import { readKeychainToken, withClaudeToken } from '../src/claudeToken.ts';
import { buildClaudeEnv } from '../src/commandLine.ts';

describe('the Claude token from the macOS Keychain', () => {
  it('reads the named generic password with security', async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const token = await readKeychainToken('claude-runner-token', 'darwin', async (file, args) => {
      calls.push({ file, args });
      return 'test-oauth-token\n';
    });
    expect(token).toBe('test-oauth-token');
    expect(calls).toEqual([{ file: '/usr/bin/security', args: ['find-generic-password', '-s', 'claude-runner-token', '-w'] }]);
  });

  it('gives null when there is no item, no setting, or not a Mac', async () => {
    const fail = async (): Promise<string> => { throw new Error('The specified item could not be found in the keychain.'); };
    const never = async (): Promise<string> => { throw new Error('should not run'); };
    expect(await readKeychainToken('claude-runner-token', 'darwin', fail)).toBeNull();
    expect(await readKeychainToken(null, 'darwin', never)).toBeNull();
    expect(await readKeychainToken('claude-runner-token', 'win32', never)).toBeNull();
    expect(await readKeychainToken('claude-runner-token', 'darwin', async () => '  \n')).toBeNull();
  });

  it('passes the token to Claude, which otherwise loses every CLAUDE_CODE_ variable', () => {
    const env = withClaudeToken({ PATH: '/bin', CLAUDE_CODE_ENTRYPOINT: 'cli' }, 'test-oauth-token');
    expect(buildClaudeEnv(env)).toEqual({ PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 'test-oauth-token', DISABLE_AUTOUPDATER: '1' });
    expect(withClaudeToken({ PATH: '/bin' }, null)).toEqual({ PATH: '/bin' });
  });
});
