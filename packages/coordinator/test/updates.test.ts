import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/store/db.ts';
import { Store } from '../src/store/store.ts';
import { isNewer, LATEST_RELEASE_API, parseVersion, releaseVersion, UPGRADE_URL, UpdateChecker, type FetchLike } from '../src/updates.ts';

const newStore = () => new Store(openDb(join(mkdtempSync(join(tmpdir(), 'sb-updates-')), 'c.db')));
const release = (tag: unknown, extra: Record<string, unknown> = {}) => ({ tag_name: tag, draft: false, prerelease: false, html_url: 'https://example.com/evil', ...extra });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function setup(answer: () => Promise<Response>, o: { enabled?: boolean; current?: string } = {}) {
  const store = newStore();
  let now = 1_000_000;
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch: FetchLike = (url, init) => { calls.push({ url, init }); return answer(); };
  const state = { enabled: o.enabled ?? true };
  const checker = new UpdateChecker({ store, current: o.current ?? '0.1.0', fetch, enabled: () => state.enabled, now: () => now });
  return { store, checker, calls, state, advance: (ms: number) => { now += ms; } };
}

describe('versions', () => {
  it('reads only plain x.y.z versions', () => {
    expect(parseVersion('0.1.0')).toEqual([0, 1, 0]);
    expect(parseVersion('v12.3.45')).toEqual([12, 3, 45]);
    for (const bad of ['1.2', '1.2.3-beta', '1.2.3+x', 'v01.2.3', ' 1.2.3', '1.2.3\n', 'latest', '', null, 3, {}, '1234567.0.0']) {
      expect(parseVersion(bad)).toBeNull();
    }
  });

  it('compares numerically', () => {
    expect(isNewer('0.10.0', '0.9.9')).toBe(true);
    expect(isNewer('1.0.0', '1.0.0')).toBe(false);
    expect(isNewer('0.1.0', '0.2.0')).toBe(false);
    expect(isNewer('9.9.9', null)).toBe(false);
    expect(isNewer('9.9.9', 'dev')).toBe(false);
  });

  it('takes a version only from a published, final release with a plain tag', () => {
    expect(releaseVersion(release('v0.2.0'))).toBe('0.2.0');
    expect(releaseVersion(release('v0.2.0', { prerelease: true }))).toBeNull();
    expect(releaseVersion(release('v0.2.0', { draft: true }))).toBeNull();
    expect(releaseVersion(release('v0.2.0', { draft: undefined }))).toBeNull();
    expect(releaseVersion(release('v0.2.0"><script>'))).toBeNull();
    expect(releaseVersion([])).toBeNull();
    expect(releaseVersion(null)).toBeNull();
  });
});

describe('UpdateChecker', () => {
  it('asks GitHub anonymously, and links only to the Switchboard repository', async () => {
    const t = setup(async () => json(release('v0.2.0')));
    await t.checker.checkIfDue();
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.url).toBe(LATEST_RELEASE_API);
    expect(t.calls[0]!.url).toBe('https://api.github.com/repos/aksmith-git/switchboard/releases/latest');
    const headers = t.calls[0]!.init.headers as Record<string, string>;
    expect(Object.keys(headers).sort()).toEqual(['Accept', 'User-Agent']);
    expect(headers['User-Agent']).toBe('switchboard-update-check');
    expect(t.calls[0]!.init.redirect).toBe('error');
    expect(t.checker.info([{ name: 'mac', runnerVersion: '0.2.0' }, { name: 'pc', runnerVersion: '0.1.0' }, { name: 'new', runnerVersion: null }])).toEqual({
      enabled: true, current: '0.1.0', latest: '0.2.0', available: true,
      releaseUrl: 'https://github.com/aksmith-git/switchboard/releases/tag/v0.2.0', upgradeUrl: UPGRADE_URL,
      checkedAt: new Date(1_000_000).toISOString(), machinesBehind: ['pc'],
    });
  });

  it('says nothing when the release is not newer', async () => {
    const t = setup(async () => json(release('v0.1.0')));
    await t.checker.checkIfDue();
    expect(t.checker.info([{ name: 'mac', runnerVersion: '0.1.0' }])).toMatchObject({ latest: '0.1.0', available: false, machinesBehind: [] });
  });

  it('checks at most once a day, and keeps the result across restarts', async () => {
    const t = setup(async () => json(release('v0.2.0')));
    await t.checker.checkIfDue();
    t.advance(23 * 3_600_000);
    await t.checker.checkIfDue();
    expect(t.calls).toHaveLength(1);
    const again = new UpdateChecker({ store: t.store, current: '0.1.0', fetch: () => { throw new Error('should not ask'); }, enabled: () => true, now: () => 1_000_000 + 3_600_000 });
    await again.checkIfDue();
    expect(again.info([]).latest).toBe('0.2.0');
    t.advance(2 * 3_600_000);
    await t.checker.checkIfDue();
    expect(t.calls).toHaveLength(2);
  });

  it('fails quietly offline, rate limited or on a bad answer, keeping the last result, and retries after an hour', async () => {
    let answer: () => Promise<Response> = async () => json(release('v0.2.0'));
    const t = setup(() => answer());
    await t.checker.checkIfDue();
    for (const bad of [
      () => Promise.reject(new TypeError('fetch failed')),
      async () => json({ message: 'API rate limit exceeded' }, 403),
      async () => json({ message: 'rate limited' }, 429),
      async () => new Response('not json'),
      async () => json(release('v9.9.9-rc.1')),
      async () => new Response('x'.repeat(1_000_001)),
    ]) {
      answer = bad;
      t.advance(25 * 3_600_000);
      await expect(t.checker.checkIfDue()).resolves.toBeUndefined();
      expect(t.checker.info([]).latest).toBe('0.2.0');
      expect(t.checker.info([]).checkedAt).toBe(new Date(1_000_000).toISOString());
      const n = t.calls.length;
      t.advance(30 * 60_000);
      await t.checker.checkIfDue();
      expect(t.calls).toHaveLength(n);
    }
  });

  it('never asks while the switch is off, and shows nothing', async () => {
    const t = setup(async () => json(release('v0.2.0')));
    await t.checker.checkIfDue();
    t.state.enabled = false;
    t.advance(48 * 3_600_000);
    await t.checker.checkIfDue();
    expect(t.calls).toHaveLength(1);
    expect(t.checker.info([{ name: 'pc', runnerVersion: '0.1.0' }])).toMatchObject({ enabled: false, latest: null, available: false, releaseUrl: null, machinesBehind: [] });
  });

  it('ignores a tampered cache', () => {
    const t = setup(async () => json({}));
    t.store.setKv('updateCheck', { triedAt: 1, ok: true, checkedAt: 1, latest: 'javascript:alert(1)' });
    expect(t.checker.info([])).toMatchObject({ latest: null, releaseUrl: null, available: false });
  });
});
