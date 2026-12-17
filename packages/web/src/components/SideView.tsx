import type { ReactNode } from 'react';
import { withEntry } from '../prefs.ts';
import { collapsedViews, usePref } from '../ui.ts';
import { Icon } from './Icons.tsx';

// A collapsible view (HANDOFF-B §5 "Sidebar views"): an 11 px uppercase header with a chevron, then its content. Each
// remembers whether it is collapsed (collapsedViews, by id).

export function SideView({ id, title, count, meta, grow, actions, closedByDefault = false, children }: {
  id: string;
  title: string;
  /** A warn pill (Needs you). */
  count?: number;
  /** Plain text on the right of the header (the thread count). */
  meta?: ReactNode;
  /** Takes the free height and scrolls (Threads). */
  grow?: boolean;
  /** Buttons on the right of the header, outside its toggle (the THREADS view's sort and group menus). */
  actions?: ReactNode;
  /** Starts collapsed until opened by hand (then false is stored, and remembered like any other choice). */
  closedByDefault?: boolean;
  children: ReactNode;
}) {
  const stored = usePref(collapsedViews)[id];
  const collapsed = stored ?? closedByDefault;
  const bodyId = `view-${id}`;
  return (
    <section className={`sideview${grow && !collapsed ? ' grow' : ''}`} aria-label={title} data-view={id}>
      <div className="sideview-bar">
        <h2 className="sideview-h">
          <button type="button" className="sideview-head" aria-expanded={!collapsed} aria-controls={bodyId}
            onClick={() => collapsedViews.set(v => withEntry(v, id, collapsed ? (closedByDefault ? false : undefined) : (closedByDefault ? undefined : true)))}>
            <Icon name={collapsed ? 'chevron' : 'chevronDown'} size={14} />
            <span className="sideview-title">{title}</span>
            {count !== undefined && count > 0 && <span className="pill-count">{count}</span>}
            {meta !== undefined && <span className="sideview-meta mono">{meta}</span>}
          </button>
        </h2>
        {actions && !collapsed && <div className="sideview-actions">{actions}</div>}
      </div>
      {!collapsed && <div className="sideview-body" id={bodyId}>{children}</div>}
    </section>
  );
}

/** A header that opens a screen instead of folding (the foot of the phone's tree: Recent sessions, Usage, Settings). */
/** dot: a small dot after the title, and these words after the title in its accessible name (Settings' update dot). */
export function ViewLink({ title, meta, dot, onOpen }: { title: string; meta?: ReactNode; dot?: string; onOpen: () => void }) {
  return (
    <button type="button" className="sideview-head view-link" aria-label={dot ? `${title}, ${dot}` : undefined} onClick={onOpen}>
      <Icon name="chevron" size={14} />
      <span className="sideview-title">{title}</span>
      {dot && <span className="update-dot" aria-hidden="true" data-update-dot />}
      {meta !== undefined && <span className="sideview-meta mono">{meta}</span>}
    </button>
  );
}
