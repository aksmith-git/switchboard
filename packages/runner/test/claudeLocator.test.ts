import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { candidatePaths, compareVersions, findClaude, parseVersion } from '../src/claudeLocator.ts';

function touch(path: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, '');
}

describe('parseVersion and compareVersions', () => {
  it('reads the version from `claude --version` output', () => {
    expect(parseVersion('2.1.337 (Claude Code)\n')).toBe('2.1.337');
    expect(parseVersion('no version here')).toBeNull();
  });

  it('compares numerically, not as text', () => {
    expect(compareVersions('2.1.337', '2.1.141')).toBeGreaterThan(0);
    expect(compareVersions('2.1.9', '2.1.10')).toBeLessThan(0);
    expect(compareVersions('2.1.10', '2.1.10')).toBe(0);
  });
});

describe('candidatePaths on Windows', () => {
  it('lists the npm exe and VS Code native binaries, skipping obsolete extension folders', () => {
    const home = mkdtempSync(join(tmpdir(), 'sb-home-'));
    const appData = join(home, 'AppData', 'Roaming');
    const npmExe = join(appData, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    const ext = join(home, '.vscode', 'extensions');
    const current = join(ext, 'anthropic.claude-code-2.1.337-win32-x64', 'resources', 'native-binary', 'claude.exe');
    const old = join(ext, 'anthropic.claude-code-2.1.336-win32-x64', 'resources', 'native-binary', 'claude.exe');
    touch(npmExe); touch(current); touch(old);
    writeFileSync(join(ext, '.obsolete'), JSON.stringify({ 'anthropic.claude-code-2.1.336-win32-x64': true }));

    const paths = candidatePaths('win32', { APPDATA: appData }, home);
    expect(paths).toContain(npmExe);
    expect(paths).toContain(current);
    expect(paths).not.toContain(old);
  });
});

describe('findClaude', () => {
  it('picks the newest version', async () => {
    const versions: Record<string, string> = { a: '2.1.141', b: '2.1.337', c: '2.1.200' };
    const found = await findClaude({
      configured: null, platform: 'win32', env: {}, home: 'unused',
      candidates: () => ['a', 'b', 'c'],
      getVersion: async p => versions[p] ?? null,
    });
    expect(found).toEqual({ path: 'b', version: '2.1.337' });
  });

  it('uses only the configured path when one is set', async () => {
    const found = await findClaude({
      configured: 'mine', platform: 'win32', env: {}, home: 'unused',
      candidates: () => ['a'],
      getVersion: async p => (p === 'mine' ? '1.0.0' : '9.9.9'),
    });
    expect(found).toEqual({ path: 'mine', version: '1.0.0' });
  });

  it('returns null when nothing answers --version', async () => {
    const found = await findClaude({
      configured: null, platform: 'darwin', env: {}, home: 'unused', candidates: () => ['a'], getVersion: async () => null,
    });
    expect(found).toBeNull();
  });
});
