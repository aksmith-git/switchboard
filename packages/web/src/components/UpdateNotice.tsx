import { useEffect, useState } from 'react';
import type { UpdateInfo } from '@switchboard/protocol';
import { useApp, useServices } from '../app.ts';
import { updateNotice } from '../updateNotice.ts';

// The update notice (issue #8, the notice only): Home and Settings → Updates show it when the coordinator has seen a
// newer Switchboard release. Links only: nothing is downloaded, installed or restarted from the app.

/** GET /api/update, again whenever Settings' updateCheck changes; null until it answers (or when it fails). */
export function useUpdateInfo(): UpdateInfo | null {
  const { api } = useServices();
  const enabled = useApp(s => s.settings?.updateCheck);
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  useEffect(() => {
    let live = true;
    api.update().then(i => { if (live) setInfo(i); }).catch(() => {});
    return () => { live = false; };
  }, [api, enabled]);
  return info;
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
