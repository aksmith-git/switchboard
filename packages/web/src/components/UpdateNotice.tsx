import { useEffect, useSyncExternalStore } from 'react';
import type { UpdateInfo } from '@switchboard/protocol';
import type { Api } from '../api.ts';
import { useApp, useServices } from '../app.ts';
import { updateSeen, usePref } from '../ui.ts';
import { releaseToMarkSeen, showUpdateDot, updateNotice } from '../updateNotice.ts';

// The update notice (issue #8, the notice only): Home and Settings → Updates show it when the coordinator has seen a
// newer Switchboard release, and the Settings link (the phone's foot link, the Desktop rail's gear) carries a dot until
// Settings has shown it on this device. Links only: nothing is downloaded, installed or restarted from the app.

/** One copy of GET /api/update for the whole app; null until it answers (or when it fails). */
let shared: UpdateInfo | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
const snapshot = () => shared;

function refresh(api: Api): void {
  loading ??= api.update()
    .then(i => { shared = i; for (const l of listeners) l(); })
    .catch(() => {})
    .finally(() => { loading = null; });
}

/** The coordinator checks GitHub at most daily; the app asks it again hourly while open. */
const REFRESH_MS = 3_600_000;

/** GET /api/update, again whenever Settings' updateCheck changes and hourly. */
export function useUpdateInfo(): UpdateInfo | null {
  const { api } = useServices();
  const enabled = useApp(s => s.settings?.updateCheck);
  useEffect(() => {
    refresh(api);
    const timer = setInterval(() => refresh(api), REFRESH_MS);
    return () => clearInterval(timer);
  }, [api, enabled]);
  return useSyncExternalStore(subscribe, snapshot);
}

/** Whether the Settings link shows the update dot. */
export function useUpdateDot(): boolean {
  const info = useUpdateInfo();
  const seen = usePref(updateSeen);
  return showUpdateDot(info, seen);
}

/** Settings → Updates calls this: the notice it shows counts as seen on this device, so the dot clears. */
export function useMarkUpdateSeen(info: UpdateInfo | null): void {
  const release = releaseToMarkSeen(info);
  useEffect(() => {
    if (release && updateSeen.get() !== release) updateSeen.set(() => release);
  }, [release]);
}

export function UpdateNoticeView({ info }: { info: UpdateInfo | null }) {
  const n = updateNotice(info);
  if (!n) return null;
  return (
    <div className="update-notice" role="status" data-update-notice>
      <p className="update-notice-head">{n.headline}</p>
      {n.behind && <p className="update-notice-behind" data-update-behind>{n.behind}</p>}
      {(n.releaseUrl || n.upgradeUrl) && (
        <p className="update-notice-links">
          {n.releaseUrl && <a href={n.releaseUrl} target="_blank" rel="noopener noreferrer">What's new</a>}
          {n.upgradeUrl && <a href={n.upgradeUrl} target="_blank" rel="noopener noreferrer">How to upgrade</a>}
        </p>
      )}
    </div>
  );
}

/** Home's copy: shown only when there is something to say. */
export function UpdateNotice() {
  return <UpdateNoticeView info={useUpdateInfo()} />;
}
