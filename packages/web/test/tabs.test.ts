import { describe, expect, it } from 'vitest';
import type { TaskState } from '@switchboard/protocol';
import {
  parseClosed, rightGroupTask, ROUTER, tabAfterClosing, tabForNumber, threadTasks, visibleTabs, withClosed, withReopened,
  withWaitingReopened,
  type TabTask,
} from '../src/tabs.ts';

const t = (id: string, created: number, updated = created, state: TaskState = 'idle', threadId = 'th1'): TabTask => ({
  id, threadId, state, createdAt: `2026-12-08T0${created}:00:00.000Z`, updatedAt: `2026-12-08T0${updated}:00:00.000Z`,
});

describe('the tabs of a thread', () => {
  it('are its tasks in creation order', () => {
    const tasks = [t('c', 3), t('a', 1), t('x', 2, 2, 'idle', 'th2'), t('b', 2)];
    expect(threadTasks(tasks, 'th1').map(x => x.id)).toEqual(['a', 'b', 'c']);
  });

  it('leave out closed tabs, unless the task needs the user or the tab is the active one', () => {
    const tasks = [t('a', 1), t('b', 2, 2, 'waiting'), t('c', 3), t('d', 4)];
    expect(visibleTabs(tasks, ['a', 'b', 'c'], 'c').map(x => x.id)).toEqual(['b', 'c', 'd']);
    expect(visibleTabs(tasks, [], null).map(x => x.id)).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('the right group (D3)', () => {
  const visible = [t('a', 1, 5), t('b', 2, 3), t('c', 3, 4)];
  it("shows the route's task first", () => {
    expect(rightGroupTask({ tab: 'b', visible, remembered: 'c' })).toBe('b');
  });
  it('else the task it last showed in this thread', () => {
    expect(rightGroupTask({ tab: ROUTER, visible, remembered: 'c' })).toBe('c');
  });
  it('else the latest task (most recently updated), skipping a remembered task whose tab is closed', () => {
    expect(rightGroupTask({ tab: ROUTER, visible, remembered: null })).toBe('a');
    expect(rightGroupTask({ tab: ROUTER, visible, remembered: 'gone' })).toBe('a');
  });
  it('else nothing (the empty state)', () => {
    expect(rightGroupTask({ tab: ROUTER, visible: [], remembered: null })).toBeNull();
  });
});

describe('tab numbers and closing', () => {
  const visible = [t('a', 1), t('b', 2), t('c', 3)];
  it('Ctrl/Cmd+1 is Router, 2 the first task, and a number past the end is nothing', () => {
    expect([1, 2, 4, 5].map(n => tabForNumber(n, visible))).toEqual([ROUTER, 'a', 'c', null]);
  });
  it('after closing a tab shows the one to its right, else to its left, else Router', () => {
    expect(tabAfterClosing(visible, 'b')).toBe('c');
    expect(tabAfterClosing(visible, 'c')).toBe('b');
    expect(tabAfterClosing([t('a', 1)], 'a')).toBe(ROUTER);
  });
});

describe('the closed-tab store (D4)', () => {
  it('adds and removes a closed tab per thread, and keeps the same object when nothing changes', () => {
    const a = withClosed({}, 'th1', 'k1');
    expect(a).toEqual({ th1: ['k1'] });
    expect(withClosed(a, 'th1', 'k1')).toBe(a);
    const b = withClosed(a, 'th1', 'k2');
    expect(withReopened(b, 'th1', 'k1')).toEqual({ th1: ['k2'] });
    expect(withReopened(a, 'th1', 'k1')).toEqual({});
    expect(withReopened(a, 'th2', 'k1')).toBe(a);
  });

  it('opens a closed tab again for good when its task needs the user, so it stays after they answer', () => {
    const closed = { th1: ['a', 'b'], th2: ['x'] };
    const tasks = [t('a', 1, 1, 'waiting'), t('b', 2), t('x', 3, 3, 'waiting', 'th2'), t('y', 4, 4, 'waiting', 'th2')];
    expect(withWaitingReopened(closed, tasks)).toEqual({ th1: ['b'] });
    // Answered: the task is no longer waiting, and its tab stays open.
    const after = withWaitingReopened(closed, tasks);
    expect(visibleTabs([t('a', 1), t('b', 2)], after.th1 ?? [], null).map(x => x.id)).toEqual(['a']);
  });

  it('keeps the same object when no closed tab needs the user', () => {
    const closed = { th1: ['a'] };
    expect(withWaitingReopened(closed, [t('a', 1), t('b', 2, 2, 'waiting')])).toBe(closed);
  });

  it('reads a stored value, dropping anything malformed', () => {
    expect(parseClosed({ th1: ['k1', 3], th2: 'k', th3: [] })).toEqual({ th1: ['k1'] });
    expect(parseClosed(null)).toEqual({});
    expect(parseClosed(['x'])).toEqual({});
  });
});
