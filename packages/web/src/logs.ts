import type { StoredEvent, TaskEventBody, ThreadEventBody } from '@switchboard/protocol';

// One thread's or task's event log in the browser: the stored events (contiguous seq from 1), whether the first load
// finished, and the live streaming text (never stored by the coordinator). Adapted from an earlier
// project. Pure (logs.test.ts).

export interface EventLog<T> {
  events: StoredEvent<T>[];
  /** The newest seq held. */
  lastSeq: number;
  /** The first full load has finished. */
  loaded: boolean;
  /** Text being streamed for the reply in progress. */
  stream: string;
}

/** Whether a stored event ends the streamed text (the full text arrived, or the turn is over). */
export type StreamEnd<T> = (body: T) => boolean;

export const emptyLog = <T>(): EventLog<T> => ({ events: [], lastSeq: 0, loaded: false, stream: '' });

/** The task stream ends with the stored reply text, the end of the turn, or a state other than working. */
export const taskStreamEnd: StreamEnd<TaskEventBody> = b =>
  b.type === 'assistant_text' || b.type === 'turn_done' || (b.type === 'state' && b.state !== 'working');

/** The router stream ends with its stored reply or a router state change (it failed or stopped). */
export const threadStreamEnd: StreamEnd<ThreadEventBody> = b => b.type === 'router_text' || b.type === 'router_state';

/** Appends the events after lastSeq in order, stopping at a gap. */
export function withEvents<T>(log: EventLog<T>, events: readonly StoredEvent<T>[], end: StreamEnd<T>): EventLog<T> {
  let { lastSeq, stream } = log;
  const added: StoredEvent<T>[] = [];
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.seq <= lastSeq) continue;
    if (e.seq !== lastSeq + 1) break;
    added.push(e);
    lastSeq = e.seq;
    if (stream && end(e.body)) stream = '';
  }
  return added.length === 0 ? log : { ...log, events: [...log.events, ...added], lastSeq, stream };
}

/** A page of GET …/events?after=lastSeq. The load is complete once the log reaches the page's lastSeq. */
export function withPage<T>(log: EventLog<T>, page: { events: readonly StoredEvent<T>[]; lastSeq: number }, end: StreamEnd<T>): EventLog<T> {
  const next = withEvents(log, page.events, end);
  const loaded = next.lastSeq >= page.lastSeq;
  return loaded === next.loaded ? next : { ...next, loaded };
}

/** A live event. gap: it is not the next one, so the caller fetches the events after lastSeq. */
export function withPushed<T>(log: EventLog<T>, event: StoredEvent<T>, end: StreamEnd<T>): { log: EventLog<T>; gap: boolean } {
  if (event.seq <= log.lastSeq) return { log, gap: false };
  if (event.seq !== log.lastSeq + 1) return { log, gap: true };
  return { log: withEvents(log, [event], end), gap: false };
}

/** Streamed text (task_delta or thread_delta). */
export function withDelta<T>(log: EventLog<T>, text: string): EventLog<T> {
  return text ? { ...log, stream: log.stream + text } : log;
}

/** Drops streamed text that will never be completed (the process stopped without a stored reply). */
export function withoutStream<T>(log: EventLog<T>): EventLog<T> {
  return log.stream ? { ...log, stream: '' } : log;
}
