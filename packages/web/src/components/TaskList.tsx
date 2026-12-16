import type { TaskInfo } from '@switchboard/protocol';
import { useApp } from '../app.ts';
import { originShort } from '../taskOrigin.ts';
import type { TaskListItem } from '../transcript.ts';
import { useOpenTask } from '../ui.ts';
import { runningSubagents, shownState } from '../subagents.ts';
import { waitingJobs } from '../backgroundJobs.ts';
import { JobBadge } from './BackgroundJobs.tsx';
import { StateGlyph, SubagentBadge } from './Glyphs.tsx';
import { Icon } from './Icons.tsx';

// The tasks the router started, as one bordered list in its reply (HANDOFF-B §5 "Thread"): each row has the live state
// glyph, the title and `machine · project`, and opens the task's tab. A task another task or a script started says so on
// a second line ("↳ from <task>", "started by a script").

interface Props {
  threadId: string;
  tasks: readonly TaskListItem[];
  /** The task the task group shows (Wide and Desktop), marked as current. */
  openTaskId: string | null;
}

export function TaskList({ threadId, tasks, openTaskId }: Props) {
  return (
    <ul className="task-list" aria-label={tasks.length === 1 ? 'Task' : `${tasks.length} tasks`}>
      {tasks.map(t => <TaskListRow key={t.taskId} threadId={threadId} item={t} current={t.taskId === openTaskId} />)}
    </ul>
  );
}

function TaskListRow({ threadId, item, current }: { threadId: string; item: TaskListItem; current: boolean }) {
  const openTask = useOpenTask();
  const task: TaskInfo | undefined = useApp(s => s.tasks[item.taskId]);
  const tasks = useApp(s => s.tasks);
  const title = task?.title ?? item.title;
  const origin = originShort(task ?? { source: item.source, parentTaskId: null }, tasks);
  // A deleted task keeps its row where the router started it, struck out, with nothing to open.
  if (item.deleted) {
    return (
      <li>
        <div className="task-row task-row-deleted">
          <span className="task-row-glyph" />
          <span className="task-row-title">{item.title}</span>
          <span className="task-row-where">Deleted</span>
        </div>
      </li>
    );
  }
  return (
    <li>
      <button type="button" className="task-row" aria-current={current || undefined} onClick={() => openTask(threadId, item.taskId)}>
        <span className="task-row-glyph">{task ? <StateGlyph state={shownState(task)} /> : null}</span>
        <span className="task-row-title">{title}</span>
        <SubagentBadge count={runningSubagents(task)} />
        <JobBadge count={waitingJobs(task)} />
        {task?.mode === 'bypass' && <Icon name="bolt" size={13} className="text-err" label="Bypass" />}
        <span className="task-row-where mono">{task?.machine ?? item.machine} · {task?.project ?? item.project}</span>
        {origin && <span className="task-row-origin">{origin}</span>}
      </button>
    </li>
  );
}
