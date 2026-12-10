import { EventEmitter } from 'node:events';
import type { LiveMessage, TaskEvent, TaskInfo, ThreadEvent } from '@switchboard/protocol';
import type { Store } from './store/store.ts';

export type TaskOutcomeKind = 'turn_done' | 'needs_you' | 'failed' | 'interrupted' | 'paused' | 'stopped' | 'expired';

/** What the router (plan 3) is told when a task finishes a turn, needs the user, or ends. */
export interface TaskOutcome { kind: TaskOutcomeKind; task: TaskInfo; summary: string }

/** In-process events: live messages for every /ws client, and task outcomes. */
export class Bus extends EventEmitter<{ live: [LiveMessage]; outcome: [TaskOutcome] }> {
  constructor() {
    super();
    this.setMaxListeners(200);
  }

  publish(message: LiveMessage): void {
    this.emit('live', message);
  }

  outcome(outcome: TaskOutcome): void {
    this.emit('outcome', outcome);
  }
}

/** Every committed thread or task event becomes a live message. */
export function wireLiveEvents(store: Store, bus: Bus): void {
  store.on('appended', (stream, event) => {
    if (stream.startsWith('thread:')) {
      bus.publish({ kind: 'thread_event', threadId: stream.slice('thread:'.length), event: event as ThreadEvent });
    } else if (stream.startsWith('task:')) {
      const taskId = stream.slice('task:'.length);
      const task = store.getTask(taskId);
      if (task) bus.publish({ kind: 'task_event', taskId, threadId: task.threadId, event: event as TaskEvent });
    }
  });
}
