import type { TaskInfo } from '@switchboard/protocol';
import { useApp } from '../app.ts';
import { originText, taskOrigin } from '../taskOrigin.ts';
import { useOpenTask } from '../ui.ts';
import { Icon } from './Icons.tsx';

// Who started a task, when it was not the user or the router (taskOrigin.ts): "Started by <task>" as a link that opens
// the starting task's tab, "Started by a task that was deleted", or "Started by a script". At the top of a task tab.

export function TaskOriginLine({ task }: { task: TaskInfo | undefined }) {
  const tasks = useApp(s => s.tasks);
  const openTask = useOpenTask();
  const origin = task ? taskOrigin(task, tasks) : null;
  if (!origin) return null;
  if (origin.kind === 'task') {
    const p = origin.parent;
    return (
      <div className="task-origin">
        <span aria-hidden="true">↳</span> Started by{' '}
        <button type="button" className="link-btn" title={`Open ${p.title} (${p.machine} · ${p.project})`}
          onClick={() => openTask(p.threadId, p.id)}>{p.title}</button>
      </div>
    );
  }
  return (
    <div className={`task-origin${origin.kind === 'script' ? ' task-origin-script' : ''}`}
      title={origin.kind === 'script' ? 'Made through the API without the app; check it before trusting it.' : undefined}>
      {origin.kind === 'script' ? <Icon name="warning" size={13} /> : <span aria-hidden="true">↳</span>} {originText(origin)}
    </div>
  );
}
