import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyOverlay, describeOverlay, listOverlay, resolveOverlayDir, sha256, verifyOverlay } from '../src/overlay.ts';

let root: string;
let overlay: string;
let pub: string;
let repo: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'overlay-'));
  overlay = join(root, 'home', 'overlay');
  repo = join(root, 'repo');
  pub = join(repo, 'packages', 'web', 'public');
  mkdirSync(pub, { recursive: true });
  mkdirSync(join(overlay, 'companion'), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('resolveOverlayDir', () => {
  const H = resolve('/h');
  it('defaults to the private overlay folder in the home folder', () => {
    expect(resolveOverlayDir(undefined, H)).toBe(join(H, '.switchboard', 'private', 'overlay'));
    expect(resolveOverlayDir('  ', H)).toBe(join(H, '.switchboard', 'private', 'overlay'));
  });
  it('expands ~, keeps absolute paths and reads relative ones from home', () => {
    expect(resolveOverlayDir('~/assets', H)).toBe(join(H, 'assets'));
    expect(resolveOverlayDir('/srv/assets', H)).toBe(resolve('/srv/assets'));
    expect(resolveOverlayDir('assets', H)).toBe(join(H, 'assets'));
  });
});

describe('listOverlay', () => {
  // Creating symbolic links needs a privilege on Windows.
  it.skipIf(process.platform === 'win32')('lists regular files sorted with hashes, skipping dot files and symlinks', () => {
    writeFileSync(join(overlay, 'companion', 'cat.glb'), 'model');
    writeFileSync(join(overlay, 'a.txt'), 'a');
    writeFileSync(join(overlay, '.DS_Store'), 'x');
    writeFileSync(join(root, 'outside.txt'), 'secret');
    symlinkSync(join(root, 'outside.txt'), join(overlay, 'link.txt'));
    expect(listOverlay(overlay)).toEqual([
      { rel: 'a.txt', sha256: sha256(Buffer.from('a')), bytes: 1 },
      { rel: 'companion/cat.glb', sha256: sha256(Buffer.from('model')), bytes: 5 },
    ]);
  });
  it('treats a missing directory as empty', () => {
    expect(listOverlay(join(root, 'nope'))).toEqual([]);
  });
});

describe('applyOverlay', () => {
  it('copies the files over the public folder, replacing what is there, and reports their hashes', () => {
    writeFileSync(join(overlay, 'companion', 'cat.glb'), 'new cat');
    mkdirSync(join(pub, 'companion'));
    writeFileSync(join(pub, 'companion', 'cat.glb'), 'old cat');
    writeFileSync(join(pub, 'sw.js'), 'worker');
    const r = applyOverlay(overlay, pub, repo);
    expect(r.present).toBe(true);
    expect(r.applied.map(f => f.rel)).toEqual(['companion/cat.glb']);
    expect(readFileSync(join(pub, 'companion', 'cat.glb'), 'utf8')).toBe('new cat');
    expect(readFileSync(join(pub, 'sw.js'), 'utf8')).toBe('worker');
    expect(describeOverlay(r).join('\n')).toContain(sha256(Buffer.from('new cat')));
  });
  it('is a warning, not a failure, when the overlay is absent, and leaves the public folder alone', () => {
    writeFileSync(join(pub, 'sw.js'), 'worker');
    const r = applyOverlay(join(root, 'missing'), pub, repo);
    expect(r).toMatchObject({ present: false, applied: [] });
    expect(describeOverlay(r)[0]).toContain('NOT FOUND');
    expect(readFileSync(join(pub, 'sw.js'), 'utf8')).toBe('worker');
  });
  it('says so when the overlay is empty', () => {
    expect(describeOverlay(applyOverlay(overlay, pub, repo))[0]).toContain('empty');
  });
  it.skipIf(process.platform === 'win32')('refuses an overlay inside the repository, or one that is the public folder', () => {
    const inside = join(repo, 'private', 'overlay');
    mkdirSync(inside, { recursive: true });
    expect(() => applyOverlay(inside, pub, repo)).toThrow(/outside the repository/);
    expect(() => applyOverlay(pub, pub, repo)).toThrow(/public/);
    const link = join(root, 'link');
    symlinkSync(inside, link);
    expect(() => applyOverlay(link, pub, repo)).toThrow(/outside the repository/);
  });
});

describe('verifyOverlay', () => {
  const files = [{ rel: 'companion/cat.glb', sha256: 'a'.repeat(64), bytes: 1 }];
  it('passes when the built file has the overlay hash', () => {
    expect(verifyOverlay(files, () => 'a'.repeat(64))).toEqual([]);
  });
  it('reports a missing or different file', () => {
    expect(verifyOverlay(files, () => null)).toEqual(['companion/cat.glb: missing']);
    expect(verifyOverlay(files, () => 'b'.repeat(64))[0]).toMatch(/^companion\/cat\.glb: hash bbbbbbbbbbbb is not the overlay's aaaaaaaaaaaa$/);
  });
});
