import type { TaskInfo } from '@switchboard/protocol';
import { runningSubagents, shownState } from '../subagents.ts';
import { revealTree, treeFilter } from '../ui.ts';
import { waitingJobs } from '../backgroundJobs.ts';
import { JobBadge } from './BackgroundJobs.tsx';
import { StateLabel, SubagentBadge } from './Glyphs.tsx';

// A task tab's one-line header (HANDOFF-B §5): `pc › switchboard › Task title` in mono, the state on the right. It
// replaces the old task header; Auto / Bypass and Stop are in the ⋯ menu (and the composer, WP3). The machine and the
// project are links (plan 7, P7): each filters the tree to that machine or project and brings the tree on screen.

export function Breadcrumb({ task }: { task: TaskInfo | undefined }) {
  const show = (machine: string, project: string | null) => {
    treeFilter.set(() => ({ machine, project }));
    revealTree();
  };
  return (
    <div className="breadcrumb">
      <nav className="crumbs mono" aria-label="Task">
        {task ? (
          <>
            <button type="button" className="crumb-link" title={`Threads with tasks on ${task.machine}`}
              onClick={() => show(task.machine, null)}>{task.machine}</button>
            <span className="crumb-sep" aria-hidden="true">›</span>
            <button type="button" className="crumb-link" title={`Threads with tasks in ${task.project} on ${task.machine}`}
              onClick={() => show(task.machine, task.project)}>{task.project}</button>
            <span className="crumb-sep" aria-hidden="true">›</span>
            <span className="crumb-title" title={task.title}>{task.title}</span>
          </>
        ) : <span>Loading…</span>}
      </nav>
      {/* While the label itself says "Subagents running" the count badge would repeat it. */}
      {task && shownState(task) !== 'subagents' && <SubagentBadge count={runningSubagents(task)} />}
      {task && <JobBadge count={waitingJobs(task)} />}
      {task && <StateLabel state={shownState(task)} />}
    </div>
  );
}
