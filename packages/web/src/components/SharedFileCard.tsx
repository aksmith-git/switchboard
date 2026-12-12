import { formatSize } from '@switchboard/protocol';
import { openOutside } from '../links.ts';
import type { TaskEntry } from '../transcript.ts';
import { downloadHref, shareItem, shareOpenMode, shareUrl, viewer } from '../viewer.ts';
import { Icon } from './Icons.tsx';

type SharedFile = Extract<TaskEntry, { kind: 'file' }>;

/** "expires 20 Dec" or "expired", for the card's meta line. */
export function expiryText(expiresAt: string, now = Date.now()): string {
  const t = Date.parse(expiresAt);
  if (!Number.isFinite(t)) return '';
  return t <= now ? 'link expired' : `link works until ${new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}

/**
 * A file the task shared (the share_file tool): name, size, and Open and Download. The file is fetched from the task's
 * machine when tapped, through the coordinator, so the card works from any device in the app.
 */
export function SharedFileCard({ file }: { file: SharedFile }) {
  const item = shareItem(file);
  const open = () => {
    if (shareOpenMode(file) === 'outside') openOutside(shareUrl(file.shareId));
    else viewer.open([item], 0);
  };
  return (
    <div className="file-card" data-testid="shared-file">
      <span className="att-glyph"><Icon name="file" size={20} /></span>
      <span className="file-card-text">
        <span className="file-card-name" title={file.name}>{file.name}</span>
        <span className="file-card-meta">{formatSize(file.size)} · {expiryText(file.expiresAt)}</span>
      </span>
      <span className="file-card-actions">
        <button type="button" className="btn btn-sm" onClick={open}><Icon name="external" size={14} />Open</button>
        <a className="btn btn-sm" href={downloadHref(item)} download={file.name}><Icon name="download" size={14} />Download</a>
      </span>
    </div>
  );
}
