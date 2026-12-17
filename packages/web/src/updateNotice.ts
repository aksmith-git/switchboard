import type { UpdateInfo } from '@switchboard/protocol';
import { timeAgo } from './format.ts';

// The update notice's words and links (GET /api/update; the coordinator's updates.ts does the check). The coordinator
// already builds the links from a checked version; the app still shows a link only when it points into Switchboard's
// own GitHub repository, so a bad answer can never put another address in front of the user.

const REPO_PATH = '/aksmith-git/switchboard';

/** Whether the address is on https://github.com inside Switchboard's repository. */
export function isRepoLink(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.host === 'github.com' && !u.username && !u.password
      && (u.pathname === REPO_PATH || u.pathname.startsWith(`${REPO_PATH}/`));
  } catch {
    return false;
  }
}

export interface UpdateNotice {
  headline: string;
  /** Which runners are older than the latest release; null when none are. */
  behind: string | null;
  releaseUrl: string | null;
  upgradeUrl: string | null;
}

const list = (names: readonly string[]): string =>
  names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** What to tell the user, or null when there is nothing newer (or the check is off). */
export function updateNotice(info: UpdateInfo | null): UpdateNotice | null {
  if (!info?.enabled || !info.latest) return null;
  const behind = info.machinesBehind;
  if (!info.available && behind.length === 0) return null;
  return {
    headline: info.available
      ? `Switchboard ${info.latest} is available. This hub runs ${info.current}.`
      : `Switchboard ${info.latest} is out, and some machines still run an older version.`,
    behind: behind.length ? `Older runner${behind.length === 1 ? '' : 's'}: ${list(behind)}.` : null,
    releaseUrl: isRepoLink(info.releaseUrl) ? info.releaseUrl : null,
    upgradeUrl: isRepoLink(info.upgradeUrl) ? info.upgradeUrl : null,
  };
}

/** The muted line under Settings' switch. */
export function updateStatusText(info: UpdateInfo | null, now: number): string {
  if (!info) return 'Checking…';
  if (!info.enabled) return `Off. This hub runs Switchboard ${info.current}.`;
  if (!info.latest || !info.checkedAt) return `Not checked yet. This hub runs Switchboard ${info.current}.`;
  const ago = timeAgo(info.checkedAt, now);
  const when = ago === 'now' ? 'just now' : `${ago} ago`;
  return info.available
    ? `${info.latest} is available (this hub runs ${info.current}). Checked ${when}.`
    : `Up to date: ${info.current}. Checked ${when}.`;
}

// The dot on the Settings link (the phone's foot link and the Desktop rail's gear): shown while the notice has something
// to say about a release this device has not yet seen in Settings. Opening Settings marks that release seen (per
// device, in localStorage); a newer release brings the dot back. Off, or nothing newer: no dot.

/** The stored "seen" release: a plain x.y.z, else null. */
export function parseSeenVersion(raw: unknown): string | null {
  return typeof raw === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(raw) ? raw : null;
}

export function showUpdateDot(info: UpdateInfo | null, seen: string | null): boolean {
  return updateNotice(info) !== null && info!.latest !== seen;
}

/** The release to remember as seen once Settings shows the notice; null: nothing to remember. */
export function releaseToMarkSeen(info: UpdateInfo | null): string | null {
  return updateNotice(info) ? info!.latest : null;
}
