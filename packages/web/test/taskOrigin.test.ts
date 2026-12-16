import { describe, expect, it } from 'vitest';
import type { TaskInfo } from '@switchboard/protocol';
import { messageChip, originShort, nestTasks, originText, sourceName, speakerName, taskOrigin } from '../src/taskOrigin.ts';

const task = (id: string, o: Partial<TaskInfo> = {}): TaskInfo => ({
  id, threadId: 'th', machine: 'pc', project: 'demo', title: `Task ${id}`, mode: 'auto', model: null, state: 'idle', detail: null, sessionId: null,
  procId: null, pausedUntil: null, lastAction: null, costUsd: 0, source: 'router', parentTaskId: null, commandsVersion: 0,
  createdAt: '2026-12-09T00:00:00.000Z', updatedAt: '2026-12-09T00:00:00.000Z', lastSeq: 0, effort: null, ...o,
});

describe('where a task came from', () => {
  const parent = task('p', { title: 'Fix the login' });
  const tasks = { p: parent };

  it('names the starting task, a deleted one, or a script', () => {
    expect(taskOrigin(task('c', { source: 'task', parentTaskId: 'p' }), tasks)).toEqual({ kind: 'task', parent });
    expect(taskOrigin(task('c', { source: 'task', parentTaskId: 'gone' }), tasks)).toEqual({ kind: 'deletedTask' });
    expect(taskOrigin(task('c', { source: 'script' }), tasks)).toEqual({ kind: 'script' });
    expect(originText({ kind: 'task', parent })).toBe('Started by Fix the login');
    expect(originText({ kind: 'deletedTask' })).toBe('Started by a task that was deleted');
    expect(originText({ kind: 'script' })).toBe('Started by a script');
    expect(originShort(task('c', { source: 'task', parentTaskId: 'p' }), tasks)).toBe('↳ from Fix the login');
    expect(originShort(task('c', { source: 'task', parentTaskId: 'gone' }), tasks)).toBe('↳ from a deleted task');
    expect(originShort(task('c', { source: 'script' }), tasks)).toBe('started by a script');
    expect(originShort(task('c'), tasks)).toBeNull();
    expect(originShort(undefined, tasks)).toBeNull();
  });

  it('says nothing for the user\'s and the router\'s tasks, even a router handoff with a parent', () => {
    expect(taskOrigin(task('c', { source: 'user' }), tasks)).toBeNull();
    expect(taskOrigin(task('c', { source: 'router', parentTaskId: 'p' }), tasks)).toBeNull();
  });

  it('names every source in a sentence, as a heading and as a message chip', () => {
    expect(['user', 'router', 'task', 'script'].map(s => sourceName(s as never))).toEqual(['you', 'the router', 'another task', 'a script']);
    expect(['user', 'router', 'task', 'script'].map(s => speakerName(s as never))).toEqual(['You', 'The router', 'A task', 'A script']);
    expect(['user', 'router', 'task', 'script'].map(s => messageChip(s as never))).toEqual([null, 'from the router', 'from another task', 'from a script']);
  });
});

describe('nesting a thread\'s tasks', () => {
  it('puts each started task right after its starter, one level in, and keeps the rest in order', () => {
    const list = [
      task('a'), task('b'), task('c', { source: 'task', parentTaskId: 'a' }), task('d', { source: 'task', parentTaskId: 'c' }),
      task('e', { source: 'task', parentTaskId: 'gone' }), task('f', { source: 'router', parentTaskId: 'a' }),
    ];
    expect(nestTasks(list).map(n => [n.task.id, n.depth])).toEqual([['a', 0], ['c', 1], ['d', 2], ['b', 0], ['e', 0], ['f', 0]]);
  });

  it('still lists every task when parents loop', () => {
    const list = [task('a', { source: 'task', parentTaskId: 'b' }), task('b', { source: 'task', parentTaskId: 'a' })];
    expect(nestTasks(list).map(n => n.task.id).sort()).toEqual(['a', 'b']);
  });
});
