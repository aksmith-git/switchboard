import { useState } from 'react';
import { isOpened, setOpened, shouldFold } from '../fold.ts';
import { Markdown } from './Markdown.tsx';

/** A router reply: short ones as they are, long ones folded to the first few lines with Show more / Show less. */
export function FoldedMarkdown({ id, text }: { id: string; text: string }) {
  const [open, setOpen] = useState(() => isOpened(id));
  if (!shouldFold(text)) return <Markdown text={text} />;
  const toggle = () => { setOpened(id, !open); setOpen(!open); };
  return (
    <div className="fold" data-open={open}>
      <div className="fold-body" id={`fold-${id}`}><Markdown text={text} /></div>
      <button type="button" className="fold-toggle" aria-expanded={open} aria-controls={`fold-${id}`} onClick={toggle}>
        {open ? 'Show less' : 'Show more'}
      </button>
    </div>
  );
}
