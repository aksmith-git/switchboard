import { describe, expect, it } from 'vitest';
import type { UpdateInfo } from '@switchboard/protocol';
import { isRepoLink, parseSeenVersion, releaseToMarkSeen, showUpdateDot, updateNotice, updateStatusText } from '../src/updateNotice.ts';

const RELEASE = 'https://github.com/aksmith-git/switchboard/releases/tag/v0.2.0';
const UPGRADE = 'https://github.com/aksmith-git/switchboard#upgrade';
const info = (o: Partial<UpdateInfo> = {}): UpdateInfo => ({
  enabled: true, current: '0.1.0', latest: '0.2.0', available: true, releaseUrl: RELEASE, upgradeUrl: UPGRADE,
  checkedAt: '2026-01-01T00:00:00.000Z', machinesBehind: [], ...o,
});

describe('isRepoLink', () => {
  it('allows only https links into Switchboard\'s repository on github.com', () => {
    expect(isRepoLink(RELEASE)).toBe(true);
    expect(isRepoLink(UPGRADE)).toBe(true);
    for (const bad of [
      'http://github.com/aksmith-git/switchboard', 'https://github.com/aksmith-git/switchboard-evil/releases',
      'https://github.com/someone/switchboard', 'https://github.com.example.com/aksmith-git/switchboard',
      'https://user@github.com/aksmith-git/switchboard', 'javascript:alert(1)', 'not a url', '', null, undefined,
    ]) expect(isRepoLink(bad), String(bad)).toBe(false);
  });
});

describe('updateNotice', () => {
  it('says a newer release is out, with its links', () => {
    expect(updateNotice(info())).toEqual({
      headline: 'Switchboard 0.2.0 is available. This hub runs 0.1.0.', behind: null, releaseUrl: RELEASE, upgradeUrl: UPGRADE,
    });
  });

  it('names the runners that are behind', () => {
    expect(updateNotice(info({ machinesBehind: ['pc'] }))?.behind).toBe('Older runner: pc.');
    expect(updateNotice(info({ machinesBehind: ['a', 'b', 'c'] }))?.behind).toBe('Older runners: a, b and c.');
    expect(updateNotice(info({ current: '0.2.0', available: false, machinesBehind: ['pc'] }))?.headline)
      .toBe('Switchboard 0.2.0 is out, and some machines still run an older version.');
  });

  it('says nothing when up to date, unchecked or off', () => {
    expect(updateNotice(null)).toBeNull();
    expect(updateNotice(info({ available: false }))).toBeNull();
    expect(updateNotice(info({ latest: null, available: false }))).toBeNull();
    expect(updateNotice(info({ enabled: false }))).toBeNull();
  });

  it('drops a link that leaves the repository', () => {
    const n = updateNotice(info({ releaseUrl: 'https://example.com/x', upgradeUrl: 'javascript:alert(1)' }));
    expect(n).toMatchObject({ releaseUrl: null, upgradeUrl: null });
  });
});

describe('updateStatusText', () => {
  const now = Date.parse('2026-01-01T02:00:00.000Z');
  it('describes the check', () => {
    expect(updateStatusText(null, now)).toBe('Checking…');
    expect(updateStatusText(info({ enabled: false }), now)).toBe('Off. This hub runs Switchboard 0.1.0.');
    expect(updateStatusText(info({ latest: null, checkedAt: null }), now)).toBe('Not checked yet. This hub runs Switchboard 0.1.0.');
    expect(updateStatusText(info(), now)).toBe('0.2.0 is available (this hub runs 0.1.0). Checked 2 h ago.');
    expect(updateStatusText(info({ latest: '0.1.0', available: false }), now)).toBe('Up to date: 0.1.0. Checked 2 h ago.');
  });
});

describe('the Settings dot', () => {
  it('shows while a newer release has not been seen in Settings on this device', () => {
    expect(showUpdateDot(info(), null)).toBe(true);
    expect(showUpdateDot(info(), '0.1.0')).toBe(true);
    expect(showUpdateDot(info(), '0.2.0')).toBe(false);
    // A newer release than the one seen brings it back.
    expect(showUpdateDot(info({ latest: '0.3.0' }), '0.2.0')).toBe(true);
    // Only runners behind still counts as something to see.
    expect(showUpdateDot(info({ current: '0.2.0', available: false, machinesBehind: ['pc'] }), null)).toBe(true);
  });

  it('never shows when the check is off, nothing is newer, or the answer is not in yet', () => {
    expect(showUpdateDot(null, null)).toBe(false);
    expect(showUpdateDot(info({ enabled: false }), null)).toBe(false);
    expect(showUpdateDot(info({ available: false }), null)).toBe(false);
    expect(showUpdateDot(info({ latest: null, available: false }), null)).toBe(false);
  });

  it('marks only a release the notice shows as seen', () => {
    expect(releaseToMarkSeen(info())).toBe('0.2.0');
    expect(releaseToMarkSeen(info({ available: false }))).toBeNull();
    expect(releaseToMarkSeen(info({ enabled: false }))).toBeNull();
    expect(releaseToMarkSeen(null)).toBeNull();
  });

  it('reads back only a plain version', () => {
    expect(parseSeenVersion('0.2.0')).toBe('0.2.0');
    for (const bad of [undefined, null, 2, '', 'v0.2.0', '0.2', '0.2.0-rc.1', {}]) expect(parseSeenVersion(bad)).toBeNull();
  });
});
