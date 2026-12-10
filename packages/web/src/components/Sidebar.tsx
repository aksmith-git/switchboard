import { useMemo } from 'react';
import { useApp } from '../app.ts';
import { needsTotal } from '../tree.ts';
import { CompanionSlot } from './CompanionSlot.tsx';
import { Icon } from './Icons.tsx';
import { NeedsYouList } from './NeedsYou.tsx';
import { SessionsTree, UsagePanel } from './Pages.tsx';
import { SideView } from './SideView.tsx';
import { collapseAllThreads, ThreadsViewActions, ThreadTree, type TreeSelection } from './ThreadTree.tsx';

// The Desktop sidebar (272 px, HANDOFF-B §5 and png/05). With Threads picked in the rail: the NEEDS YOU, THREADS,
// USAGE and COMPANION views, each collapsible. With Recent sessions picked: the sessions tree (D13).
// Short windows leave out NEEDS YOU (the status bar's bell count stands in for it, D14) and COMPANION (no cat).

export type SideMode = 'threads' | 'sessions';

export function Sidebar({ mode, selection, short, cat, onNew }: {
  mode: SideMode; selection: TreeSelection; short: boolean;
  /** The COMPANION view (companionPlace): not when Short. */
  cat: boolean;
  onNew: () => void;
}) {
  const approvals = useApp(s => s.approvals);
  const threads = useApp(s => s.threads);
  const needs = useMemo(() => needsTotal(approvals), [approvals]);

  if (mode === 'sessions') {
    return (
      <div className="sidebar">
        <div className="sidebar-head"><span>Recent sessions</span></div>
        <div className="sidebar-sessions"><SessionsTree variant="side" /></div>
      </div>
    );
  }
  return (
    <div className="sidebar">
      <div className="sidebar-head">
        <span>Switchboard</span>
        <button type="button" className="icon-btn sm" aria-label="New thread" onClick={onNew}><Icon name="plus" size={15} /></button>
        <button type="button" className="icon-btn sm" aria-label="Collapse all threads" onClick={() => collapseAllThreads(threads.map(t => t.id))}>
          <Icon name="collapseAll" size={15} />
        </button>
      </div>
      {!short && (
        // SLOT (WP3): the Needs you rows.
        <SideView id="needs" title="Needs you" count={needs}><NeedsYouList /></SideView>
      )}
      <SideView id="threads" title="Threads" grow actions={<ThreadsViewActions />}><ThreadTree selection={selection} /></SideView>
      <div className="sidebar-foot">
        <SideView id="usage" title="Usage"><UsagePanel /></SideView>
        {cat && <SideView id="companion" title="Companion"><CompanionSlot size="view" /></SideView>}
      </div>
    </div>
  );
}
