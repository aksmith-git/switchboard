import { useApp, useNow, useUsage } from '../app.ts';
import { statusUsage } from '../format.ts';
import type { Page } from '../route.ts';
import { currentLimits } from '../usageBars.ts';
import { OverviewStrip } from './OverviewStrip.tsx';
import { SideView, ViewLink } from './SideView.tsx';
import { ThreadListMenu, ThreadsViewActions, ThreadTree, type TreeSelection } from './ThreadTree.tsx';
import { ThreadsTopBar } from './TopBar.tsx';
import { useUpdateDot } from './UpdateNotice.tsx';

// The threads tree as a screen (png/01): the Compact home, the Medium sidebar, the left half of Wide without a thread,
// and the Wide drawer. The top bar, the THREADS view with its sort and group menus, and at its foot Recent sessions,
// Usage and Settings, which open those screens (D13). Settings carries the update dot (UpdateNotice.tsx).

export function ThreadsScreen({ selection, onSearch, onNew, onPage, onHome, overview = false }: {
  selection: TreeSelection;
  onSearch: () => void;
  onNew: () => void;
  onPage: (page: Page) => void;
  /** The brand mark goes Home (plan 7, P7). */
  onHome: () => void;
  /** The phone's overview strip under the top bar (plan 7, P7): Compact only. */
  overview?: boolean;
}) {
  const count = useApp(s => s.threads.length);
  const usage = useUsage();
  const now = useNow();
  const limits = currentLimits(usage?.limits ?? [], now);
  const weekly = limits.length ? statusUsage(limits) : null;
  const updateDot = useUpdateDot();
  return (
    <div className="threads-screen">
      <ThreadsTopBar onSearch={onSearch} onNew={onNew} onHome={onHome} more={overview ? <ThreadListMenu /> : undefined} />
      {overview && <OverviewStrip onUsage={() => onPage('usage')} />}
      <div className="threads-views">
        <SideView id="threads" title="Threads" meta={count} grow actions={<ThreadsViewActions bulk={!overview} />}>
          <ThreadTree selection={selection} />
        </SideView>
      </div>
      <nav className="threads-foot" aria-label="Pages">
        <ViewLink title="Recent sessions" onOpen={() => onPage('sessions')} />
        <ViewLink title="Import chats" onOpen={() => onPage('import')} />
        <ViewLink title="Usage" meta={weekly ? `${weekly.percent}%` : undefined} onOpen={() => onPage('usage')} />
        <ViewLink title="Settings" dot={updateDot ? 'update available' : undefined} onOpen={() => onPage('settings')} />
      </nav>
    </div>
  );
}
