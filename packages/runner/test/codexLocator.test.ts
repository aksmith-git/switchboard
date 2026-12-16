import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { codexCandidatePaths, codexSignIn, codexVersionOk, findCodex, MIN_CODEX_VERSION } from '../src/codexLocator.ts';

const FAKE = join(import.meta.dirname, '../../../testing/fake-codex.cjs');

describe('findCodex', () => {
  it('picks the newest install that answers', async () => {
    const versions: Record<string, string | null> = { '/a/codex': '0.165.0', '/b/codex': '0.178.1', '/c/codex': null };
    const found = await findCodex({
      configured: null, platform: 'darwin', env: {}, home: '/home/user',
      candidates: () => Object.keys(versions), getVersion: async p => versions[p] ?? null,
    });
    expect(found).toEqual({ path: '/b/codex', version: '0.178.1' });
  });

  it('uses only the configured path when there is one', async () => {
    const found = await findCodex({ configured: '/x/codex', platform: 'linux', env: {}, home: '/h', candidates: () => ['/b/codex'], getVersion: async () => '0.170.0' });
    expect(found?.path).toBe('/x/codex');
  });

  it('is null when nothing answers', async () => {
    expect(await findCodex({ configured: null, platform: 'linux', env: {}, home: '/h', candidates: () => [], getVersion: async () => null })).toBeNull();
  });
});

describe('codexCandidatePaths', () => {
  it('finds the native binary of an npm install on Windows, not the .cmd shim', () => {
    const appData = mkdtempSync(join(tmpdir(), 'sb-codex-loc-'));
    const exe = join(appData, 'npm', 'node_modules', '@openai', 'codex', 'vendor', 'x86_64-pc-windows-msvc', 'codex', 'codex.exe');
    mkdirSync(join(exe, '..'), { recursive: true });
    writeFileSync(exe, '');
    writeFileSync(join(appData, 'npm', 'codex.cmd'), '');
    expect(codexCandidatePaths('win32', { APPDATA: appData }, join(appData, 'home'))).toEqual([exe]);
  });

  it('finds the CLI the Codex desktop app keeps on macOS', () => {
    const home = mkdtempSync(join(tmpdir(), 'sb-codex-home-'));
    const exe = join(home, '.codex', 'plugins', '.plugin-appserver', 'codex-cli', 'CodexCLI.app', 'Contents', 'MacOS', 'codex');
    mkdirSync(join(exe, '..'), { recursive: true });
    writeFileSync(exe, '');
    expect(codexCandidatePaths('darwin', {}, home)).toContain(exe);
    expect(codexCandidatePaths('linux', {}, home)).not.toContain(exe);
  });
});

describe('codexVersionOk', () => {
  it('accepts the probed version and newer', () => {
    expect(codexVersionOk(MIN_CODEX_VERSION)).toBe(true);
    expect(codexVersionOk('0.178.0')).toBe(true);
    expect(codexVersionOk('0.164.9')).toBe(false);
  });
});

describe('codexSignIn', () => {
  it('judges by the exit code and reads only the method', async () => {
    const install = { path: process.execPath, version: '0.170.0', prefixArgs: [FAKE] };
    // The fake answers `login status` as FAKE_CODEX_LOGIN says.
    const env = (v: string) => ({ ...process.env, FAKE_CODEX_LOGIN: v });
    expect(await codexSignIn(install, env('chatgpt'))).toEqual({ signedIn: true, method: 'chatgpt' });
    expect(await codexSignIn(install, env('apikey'))).toEqual({ signedIn: true, method: 'apikey' });
    expect(await codexSignIn(install, env('out'))).toEqual({ signedIn: false, method: null });
    expect(await codexSignIn(null, env('chatgpt'))).toEqual({ signedIn: null, method: null });
  });
});
