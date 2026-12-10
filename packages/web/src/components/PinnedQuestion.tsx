import { useEffect, useState, type RefObject } from 'react';
import { questionText, scrolledPast, type ThreadUserRow } from '../transcript.ts';
import { Icon } from './Icons.tsx';

/** What the bar needs of a message: a router-tab row, or a task-tab row (which has no target). */
export type PinnedRow = Pick<ThreadUserRow, 'seq' | 'text' | 'attachments'> & Partial<Pick<ThreadUserRow, 'target' | 'bypass'>>;

/**
 * The user's last message, pinned over the top of the router or a task tab once it has scrolled out of view above, so they do not
 * have to scroll back to see what they asked. One line; a tap shows all of it, with "Show in chat" to scroll back to it.
 * It sits before the pane body as a zero-height layer, so it never moves the transcript (or its scroll anchor).
 */
export function PinnedQuestion({ scroller, row }: { scroller: RefObject<HTMLElement | null>; row: PinnedRow | null }) {
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState(false);
  const seq = row?.seq;

  useEffect(() => {
    setShown(false);
    setOpen(false);
    const root = scroller.current;
    const target = seq === undefined ? null : root?.querySelector<HTMLElement>(`.conversation > [data-key="${seq}"]`);
    if (!root || !target) return;
    const io = new IntersectionObserver(([e]) => {
      if (!e) return;
      const past = !e.isIntersecting && scrolledPast(e.boundingClientRect.bottom, e.rootBounds?.top ?? root.getBoundingClientRect().top);
      setShown(past);
      if (!past) setOpen(false);
    }, { root });
    io.observe(target);
    return () => io.disconnect();
  }, [scroller, seq]);

  if (!row || !shown) return null;
  const text = questionText(row);
  const showInChat = () => {
    setOpen(false);
    scroller.current?.querySelector<HTMLElement>(`.conversation > [data-key="${row.seq}"]`)?.scrollIntoView({ block: 'start' });
  };
  return (
    <div className="pinned-q" data-testid="pinned-question">
      <div className={`pinned-q-inner${open ? ' open' : ''}`}>
        <button type="button" className="pinned-q-bar" aria-expanded={open} onClick={() => setOpen(o => !o)}>
          <span className="visually-hidden">Your last message: </span>
          {row.target && <span className={`msg-target mono${row.bypass ? ' bypass' : ''}`}>@{row.target}{row.bypass ? '!' : ''}</span>}
          <span className="pinned-q-text">{text}</span>
          <Icon name="chevronDown" size={14} className="pinned-q-chevron" />
        </button>
        {open && <button type="button" className="pinned-q-jump" onClick={showInChat}>Show in chat</button>}
      </div>
    </div>
  );
}
