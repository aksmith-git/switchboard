import { describe, expect, it } from 'vitest';
import type { StoredEvent, TaskEventBody, ThreadEventBody } from '@switchboard/protocol';
import { emptyLog, taskStreamEnd, threadStreamEnd, withDelta, withEvents, withoutStream, withPage, withPushed } from '../src/logs.ts';

const at = '2026-12-08T00:00:00.000Z';
const text = (seq: number, t = `m${seq}`): StoredEvent<TaskEventBody> => ({ seq, at, body: { type: 'assistant_text', text: t } });
const tool = (seq: number): StoredEvent<TaskEventBody> => ({ seq, at, body: { type: 'tool_use', toolUseId: `t${seq}`, name: 'Bash', summary: 'ls', input: {} } });

describe('event logs', () => {
  it('appends contiguous events in seq order and stops at a gap', () => {
    const log = withEvents(emptyLog<TaskEventBody>(), [text(2), text(1), text(4)], taskStreamEnd);
    expect(log.events.map(e => e.seq)).toEqual([1, 2]);
    expect(log.lastSeq).toBe(2);
    expect(withEvents(log, [text(1), text(2)], taskStreamEnd)).toBe(log);
  });

  it('is loaded once a page reaches the stream\'s last seq', () => {
    const first = withPage(emptyLog<TaskEventBody>(), { events: [text(1), text(2)], lastSeq: 3 }, taskStreamEnd);
    expect(first.loaded).toBe(false);
    const done = withPage(first, { events: [text(3)], lastSeq: 3 }, taskStreamEnd);
    expect(done).toMatchObject({ loaded: true, lastSeq: 3 });
    expect(withPage(emptyLog<TaskEventBody>(), { events: [], lastSeq: 0 }, taskStreamEnd).loaded).toBe(true);
  });

  it('reports a gap for a pushed event that is not the next one, and ignores repeats', () => {
    const log = withEvents(emptyLog<TaskEventBody>(), [text(1)], taskStreamEnd);
    expect(withPushed(log, text(3), taskStreamEnd)).toEqual({ log, gap: true });
    expect(withPushed(log, text(1), taskStreamEnd)).toEqual({ log, gap: false });
    expect(withPushed(log, text(2), taskStreamEnd).log.lastSeq).toBe(2);
  });

  it('keeps streamed text until the stored reply or the end of the turn arrives', () => {
    let log = withDelta(withDelta(emptyLog<TaskEventBody>(), 'Hel'), 'lo');
    expect(log.stream).toBe('Hello');
    log = withPushed(log, tool(1), taskStreamEnd).log;
    expect(log.stream).toBe('Hello');
    log = withPushed(log, text(2, 'Hello there'), taskStreamEnd).log;
    expect(log.stream).toBe('');
    const stopped = withPushed(withDelta(log, 'x'), { seq: 3, at, body: { type: 'state', state: 'stopped', detail: null } }, taskStreamEnd).log;
    expect(stopped.stream).toBe('');
    expect(withoutStream(withDelta(log, 'y')).stream).toBe('');
  });

  it('ends the router stream with its reply or a router state change', () => {
    const reply: ThreadEventBody = { type: 'router_text', text: 'done' };
    const created: ThreadEventBody = { type: 'task_created', taskId: 'k', machine: 'pc', project: 'demo', title: 't', source: 'router' };
    expect(threadStreamEnd(reply)).toBe(true);
    expect(threadStreamEnd({ type: 'router_state', state: 'failed', detail: 'x' })).toBe(true);
    expect(threadStreamEnd(created)).toBe(false);
  });
});
