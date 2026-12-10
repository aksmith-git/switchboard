import type { CSSProperties } from 'react';
import { formatSize, type AttachmentRecord } from '@switchboard/protocol';
import { shortName, showsThumb, type Chip } from '../attachments.ts';
import { Icon } from './Icons.tsx';

// Attachment chips (plan 9): in the composer above the text (with a progress ring, × and Retry), and under a sent
// message (read-only, each a link that opens the file in a new tab).

type Item = Pick<Chip, 'key' | 'name' | 'size' | 'mime'> & Partial<Pick<Chip, 'state' | 'progress' | 'error' | 'preview' | 'id'>>;

/** A thumbnail for an image, a file glyph for anything else; the short name and the size (or why it failed). */
export function AttachmentChips({ items, onRemove, onRetry, canRetry = () => true }: {
  items: readonly Item[];
  onRemove?: (key: string) => void;
  onRetry?: (key: string) => void;
  /** Whether a failed chip can be tried again (not a file over the size limit). */
  canRetry?: (key: string) => boolean;
}) {
  return (
    <ul className="att-chips" aria-label="Attachments">
      {items.map(c => {
        const thumb = c.preview ?? (c.id && showsThumb(c.mime) ? `/api/uploads/${c.id}` : null);
        const failed = c.state === 'failed';
        const progress = c.progress ?? 0;
        const body = (
          <>
            {thumb ? <img className="att-thumb" src={thumb} alt="" /> : <span className="att-glyph"><Icon name="file" size={16} /></span>}
            <span className="att-name" title={c.name}>{shortName(c.name)}</span>
            <span className="att-size">{failed ? c.error : formatSize(c.size)}</span>
            {c.state === 'uploading' && (
              <span className="att-ring" style={{ '--p': progress } as CSSProperties} role="progressbar" aria-label={`Uploading ${c.name}`}
                aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} />
            )}
          </>
        );
        return (
          <li key={c.key} className={`att-chip${failed ? ' tone-danger' : ''}`}>
            {c.id && !onRemove
              ? <a className="att-open" href={`/api/uploads/${c.id}`} target="_blank" rel="noreferrer">{body}</a>
              : <span className="att-open">{body}</span>}
            {failed && onRetry && canRetry(c.key) && <button type="button" className="att-retry" aria-label={`Retry ${c.name}`} onClick={() => onRetry(c.key)}>Retry</button>}
            {onRemove && (
              <button type="button" className="att-x" aria-label={`Remove ${c.name}`} title="Remove" onClick={() => onRemove(c.key)}>
                <Icon name="x" size={14} />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** A sent message's attachments as chips. */
export const recordItems = (records: readonly AttachmentRecord[]): Item[] =>
  records.map(r => ({ key: r.id, id: r.id, name: r.name, size: r.size, mime: r.mime }));
