import { describe, expect, it } from 'vitest';
import { parseRunnerConfig } from '../src/config.ts';

const valid = {
  machine: 'pc',
  listen: ['100.64.0.2:7710'],
  token: 'x'.repeat(40),
  allowedCaller: 'hub',
  projects: { 'my-app': 'C:\\code\\My.App - Web' },
};

describe('parseRunnerConfig', () => {
  it('fills defaults', () => {
    const c = parseRunnerConfig(valid);
    expect(c.allowLocalhost).toBe(false);
    expect(c.routerDir).toBeNull();
    expect(c.claudePath).toBeNull();
    expect(c.tailscalePath).toBeNull();
    expect(c.dataDir).toBeNull();
    expect(c.claudeTokenKeychainItem).toBeNull();
    expect(c.lockPort).toBe(7719);
    expect(c.logFile).toBeNull();
  });

  it('takes the deployment settings', () => {
    const c = parseRunnerConfig({ ...valid, claudeTokenKeychainItem: 'claude-runner-token', lockPort: 7720, logFile: 'C:\\x\\runner.log' });
    expect(c).toMatchObject({ claudeTokenKeychainItem: 'claude-runner-token', lockPort: 7720, logFile: 'C:\\x\\runner.log' });
    expect(() => parseRunnerConfig({ ...valid, lockPort: 0 })).toThrow();
  });

  it('rejects a short token', () => {
    expect(() => parseRunnerConfig({ ...valid, token: 'short' })).toThrow();
  });

  it('rejects a project name that is not lower-case-and-dashes', () => {
    expect(() => parseRunnerConfig({ ...valid, projects: { 'My App': 'C:\\x' } })).toThrow();
  });

  it('rejects unknown keys', () => {
    expect(() => parseRunnerConfig({ ...valid, extra: true })).toThrow();
  });

  it('takes project roots with their own tags, and defaults to none', () => {
    expect(parseRunnerConfig(valid).projectRoots).toEqual([]);
    const roots = [{ path: 'D:\\code', tag: 'd' }, { path: 'C:\\code\\_side', tag: 'local' }];
    const { projects: _p, ...noProjects } = valid;
    const c = parseRunnerConfig({ ...noProjects, projectRoots: roots });
    expect(c.projectRoots).toEqual(roots);
    expect(c.projects).toEqual({});
    expect(() => parseRunnerConfig({ ...valid, projectRoots: [{ path: 'D:\\a', tag: 'd' }, { path: 'D:\\b', tag: 'd' }] })).toThrow(/own tag/);
    for (const tag of ['', 'D', '-d', 'x'.repeat(17), 'a b']) {
      expect(() => parseRunnerConfig({ ...valid, projectRoots: [{ path: 'D:\\a', tag }] }), tag).toThrow();
    }
    expect(() => parseRunnerConfig({ ...valid, projectRoots: [{ path: 'D:\\a', tag: 'd', extra: 1 }] })).toThrow();
  });

  it('accepts an IPv6 listen address', () => {
    expect(parseRunnerConfig({ ...valid, listen: ['[fd7a:115c:a1e0::1]:7710'] }).listen).toHaveLength(1);
  });
});
