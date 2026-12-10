import type { ReactNode } from 'react';
import { BrandMark, Icon } from './Icons.tsx';

// The top bars (HANDOFF-B §5 "App shell"): 52 px on touch, in --sb-bg with no bottom border, so the colour at the top
// edge is theme-color. The title block takes all the free space; only the buttons are flex: none.

/**
 * The threads tree's bar: brand mark and "Switchboard" (which go Home), then Search and New thread, and on the phone the
 * ⋯ with the bulk actions (more, plan 8 B2).
 */
export function ThreadsTopBar({ onSearch, onNew, onHome, more }: { onSearch: () => void; onNew: () => void; onHome: () => void; more?: ReactNode }) {
  return (
    <header className="topbar topbar-threads">
      <button type="button" className="topbar-brand" aria-label="Switchboard home" onClick={onHome}><BrandMark /><span>Switchboard</span></button>
      <button type="button" className="icon-btn" aria-label="Switch thread" aria-keyshortcuts="Control+K Meta+K" onClick={onSearch}>
        <Icon name="search" size={18} />
      </button>
      <button type="button" className="icon-btn" aria-label="New thread" onClick={onNew}><Icon name="plus" size={18} /></button>
      {more}
    </header>
  );
}

/**
 * A workspace or page bar: "‹ Threads" (Compact, and pages on Medium and Wide) or the drawer button (Wide), the title
 * with its subline, then actions.
 */
export function TitleTopBar({ lead, onLead, title, subline, actions }: {
  lead: 'back' | 'menu' | null;
  onLead?: () => void;
  title: string;
  subline?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="topbar">
      {lead === 'back' && (
        <button type="button" className="back-btn" aria-label="Back to threads" onClick={onLead}>
          <Icon name="back" size={18} /><span>Threads</span>
        </button>
      )}
      {lead === 'menu' && <button type="button" className="icon-btn" aria-label="Threads" onClick={onLead}><Icon name="menu" size={18} /></button>}
      <div className={`topbar-title${lead ? '' : ' no-lead'}`}>
        <h1 title={title}>{title}</h1>
        {subline && <div className="topbar-subline">{subline}</div>}
      </div>
      {actions}
    </header>
  );
}
