import { describe, expect, it } from 'vitest';
import type { LiveMessage } from '@switchboard/protocol';
import { Bus, wireLiveEvents } from '../src/bus.ts';
import { openDb } from '../src/store/db.ts';
import { Store, taskStream, threadStream } from '../src/store/store.ts';

describe('wireLiveEvents', () => {
  it('turns appended thread and task events into live messages', () => {
    const store = new Store(openDb(':memory:'));
    const bus = new Bus();
    const live: LiveMessage[] = [];
    bus.on('live', m => live.push(m));
    wireLiveEvents(store, bus);
    const thread = store.createThread('A');
    const task = store.insertTask({ threadId: thread.id, machine: 'pc', project: 'demo', title: 't', mode: 'auto', model: null, state: 'queued', source: 'user' });
    store.appendEvent(threadStream(thread.id), { type: 'notice', text: 'hi' });
    store.appendEvent(taskStream(task.id), { type: 'notice', text: 'there' });
    store.appendEvent(taskStream('00000000-0000-4000-8000-000000000000'), { type: 'notice', text: 'no such task' });
    expect(live).toEqual([
      { kind: 'thread_event', threadId: thread.id, event: expect.objectContaining({ seq: 1, body: { type: 'notice', text: 'hi' } }) },
      { kind: 'task_event', taskId: task.id, threadId: thread.id, event: expect.objectContaining({ seq: 1, body: { type: 'notice', text: 'there' } }) },
    ]);
  });
});
