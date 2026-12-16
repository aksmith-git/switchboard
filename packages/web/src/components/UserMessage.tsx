import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { collapseKey, isOpened, setOpened } from '../collapse.ts';
import { AttachmentChips, recordItems } from './Attachments.tsx';
import { MessageTime } from './MessageTime.tsx';
import type { AttachmentRecord } from '@switchboard/protocol';

/**
 * One of your messages. When the text is longer than a few lines it shows collapsed (a clean cut with an ellipsis, no
 * fade) with Show more / Show less; short messages are untouched. Attachments stay outside the cut.
 */
export function UserMessage({ paneKey, seq, at, text, chip, attachments }: {
  paneKey: string; seq: number; at: string; text: string; chip?: ReactNode; attachments: AttachmentRecord[];
}) {
  const key = collapseKey(paneKey, seq);
  const [open, setOpen] = useState(() => isOpened(key));
  const [overflow, setOverflow] = useState(false);
  const body = useRef<HTMLSpanElement>(null);

  // Measured while collapsed, so it is right at any width (a phone cuts sooner than a desktop).
  useLayoutEffect(() => {
    const el = body.current;
    if (open || !el) return;
    const measure = () => setOverflow(el.scrollHeight > el.clientHeight + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open, text]);

  const toggle = () => { setOpened(key, !open); setOpen(!open); };
  const id = `um-${key.replace(/[^\w-]/g, '_')}`;
  return (
    <div className="msg msg-user" data-key={seq}>
      {(chip || text) && (
        <div className="msg-main">
          {chip}
          {text && <span id={id} ref={body} className={`msg-text${open ? '' : ' clamped'}`}>{text}</span>}
        </div>
      )}
      {text && (overflow || open) && (
        <button type="button" className="msg-toggle" aria-expanded={open} aria-controls={id} onClick={toggle}>
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
      {attachments.length > 0 && <AttachmentChips items={recordItems(attachments)} />}
      <MessageTime at={at} />
    </div>
  );
}
