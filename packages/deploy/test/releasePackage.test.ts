import { describe, expect, it } from 'vitest';
import { checksumsText, packageName, packagePathProblem, portableName, releaseNotes, versionProblems } from '../src/releasePackage.ts';

describe('versionProblems', () => {
  const packages = { '@switchboard/runner': '0.1.0', '@switchboard/coordinator': '0.1.0' };

  it('accepts a tag that matches package.json, and no tag at all (a local build)', () => {
    expect(versionProblems('v0.1.0', '0.1.0', packages)).toEqual([]);
    expect(versionProblems(null, '0.1.0', packages)).toEqual([]);
    expect(versionProblems('v1.0.0-rc.1', '1.0.0-rc.1', {})).toEqual([]);
  });

  it('refuses a tag for another version, a version that is not x.y.z, and packages out of step', () => {
    expect(versionProblems('v0.2.0', '0.1.0', packages).join()).toMatch(/does not match/);
    expect(versionProblems('0.1.0', '0.1.0', packages).join()).toMatch(/does not match/);
    expect(versionProblems(null, 'next', {}).join()).toMatch(/not a release version/);
    expect(versionProblems(null, '0.1.0', { '@switchboard/web': '0.0.9' }).join()).toMatch(/@switchboard\/web has version 0\.0\.9/);
  });
});

describe('packagePathProblem', () => {
  it('lets in the code, the web build, the example configs and third-party packages', () => {
    for (const p of ['packages/runner/src/main.ts', 'packages/web/dist/index.html', 'config/runner.example.json', 'config/README.md',
      'node_modules/fastify/package.json', 'scripts/setup.mjs', 'testing/fake-claude.cjs']) expect(packagePathProblem(p)).toBeNull();
  });

  it('keeps out private assets, anyone\'s configs, data and secrets, and the package links', () => {
    for (const p of ['packages/web/dist/companion/cat.glb', 'private/overlay/companion/x.png', '.switchboard/runner.json',
      'coordinator.json', 'config/runner.json', 'join-laptop.json', 'coordinator.db', 'x/.env', '.env.local', 'CLAUDE.local.md',
      '.private/plans/a.md', 'logs/runner.log', 'key.pem', 'node_modules/@switchboard/protocol/package.json', 'node_modules/.bin/vite',
      'packages\\web\\dist\\companion\\cat.gltf', 'node_modules/@fastify/send/test/fixtures/snow ☃/index.html', 'docs/café.md']) {
      expect(packagePathProblem(p), p).not.toBeNull();
    }
  });
});

describe('portableName', () => {
  it('is true for plain printable ASCII only', () => {
    for (const n of ['index.html', 'some thing.txt', '.hidden', 'a-b_c~d(1)']) expect(portableName(n), n).toBe(true);
    for (const n of ['snow ☃', 'café', 'tab\there', 'nul\u0000']) expect(portableName(n), n).toBe(false);
  });
});

it('names the package and writes checksums in the sha256sum format', () => {
  expect(packageName('0.1.0')).toBe('switchboard-0.1.0');
  expect(checksumsText([{ name: 'a.zip', sha256: 'ab' }, { name: 'a.tar.gz', sha256: 'cd' }])).toBe('ab  a.zip\ncd  a.tar.gz\n');
});

it('writes release notes with the changes, how to install, upgrade and check, and the files', () => {
  const notes = releaseNotes({ version: '0.2.0', commit: 'abc1234', previousTag: 'v0.1.0', changes: ['Setup: one command'], files: ['switchboard-0.2.0.tar.gz'] });
  expect(notes).toContain('Switchboard 0.2.0 (commit abc1234)');
  expect(notes).toContain('## Changes since v0.1.0');
  expect(notes).toContain('- Setup: one command');
  expect(notes).toContain('npm run setup');
  expect(notes).toMatch(/Upgrading/);
  expect(notes).toContain('sha256sum -c SHA256SUMS.txt');
  expect(releaseNotes({ version: '0.1.0', commit: 'abc', previousTag: null, changes: [], files: [] })).toContain('- First release.');
});
