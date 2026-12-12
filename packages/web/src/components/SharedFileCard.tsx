import { formatSize } from '@switchboard/protocol';
import { linkEnv, openOutside, outsideMode } from '../links.ts';
import type { TaskEntry } from '../transcript.ts';
import { downloadHref, shareItem, shareUrl } from '../viewer.ts';
import { Icon } from './Icons.tsx';

type SharedFile = Extract<TaskEntry, { kind: 'file' }>; // the router's file entry has the same shape

/** "expires 20 Dec" or "expired", for the card's meta line. */
export function expiryText(expiresAt: string, now = Date.now()): string {
  const t = Date.parse(expiresAt);
  if (!Number.isFinite(t)) return '';
  return t <= now ? 'link expired' : `link works until ${new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}

/**
 * A file a task or the router shared (the share_file tool): name, size, and Open and Download. The file is fetched from
 * its machine when tapped, through the coordinator. Both buttons leave the app for the browser: in the iOS home-screen
 * app that is Safari (the x-safari scheme, links.ts), elsewhere a new tab or a plain download. The address needs only the
 * Tailscale login, which Safari has like the app, so no token is in it.
 */
export function SharedFileCard({ file }: { file: SharedFile }) {
  const item = shareItem(file);
  const download = downloadHref(item);
  return (
    <div className="file-card" data-testid="shared-file">
      <span className="att-glyph"><Icon name="file" size={20} /></span>
      <span className="file-card-text">
        <span className="file-card-name" title={file.name}>{file.name}</span>
        <span className="file-card-meta">{formatSize(file.size)} · {expiryText(file.expiresAt)}</span>
      </span>
      <span className="file-card-actions">
        <button type="button" className="btn btn-sm" onClick={() => openOutside(shareUrl(file.shareId))}><Icon name="external" size={14} />Open</button>
        <a className="btn btn-sm" href={download} download={file.name} target="_blank" rel="noopener noreferrer"
          onClick={e => {
            // The home-screen app saves a download inside itself; handed to Safari it saves there.
            const env = linkEnv();
            if (env && outsideMode(env) === 'safari') { e.preventDefault(); openOutside(download); }
          }}><Icon name="download" size={14} />Download</a>
      </span>
    </div>
  );
}
