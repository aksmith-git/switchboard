import { describe, expect, it } from 'vitest';
import type { TaskInfo, ThreadInfo } from '@switchboard/protocol';
import { moveActive, switcherMatches, switcherMeta } from '../src/switcher.ts';
import type { TreeThread } from '../src/tree.ts';

const node = (title: string, taskTitles: string[] = [], needs = 0): TreeThread => ({
  thread: { id: title, title } as ThreadInfo,
  tasks: taskTitles.map(t => ({ id: t, title: t }) as TaskInfo),
  needs,
  latest: null,
});

const nodes = [node('Deploy check'), node('Release checklist', ['Run the test suite']), node('Check the logs'), node('Sync service setup'), node('hey')];

describe('switcherMatches', () => {
  it('an empty query keeps every thread in order, up to the limit', () => {
    expect(switcherMatches(nodes, '  ').map(n => n.thread.title)).toEqual(nodes.map(n => n.thread.title));
    expect(switcherMatches(nodes, '', 2)).toHaveLength(2);
  });

  it('ranks a title that starts with the query, then a word that does, then a title that contains it, then a task', () => {
    expect(switcherMatches(nodes, 'check').map(n => n.thread.title)).toEqual(['Check the logs', 'Deploy check', 'Release checklist']);
    expect(switcherMatches(nodes, 'SUITE').map(n => n.thread.title)).toEqual(['Release checklist']);
    expect(switcherMatches(nodes, 'ec').map(n => n.thread.title)).toEqual(['Deploy check', 'Release checklist', 'Check the logs']);
    expect(switcherMatches(nodes, 'zzz')).toEqual([]);
  });
});

describe('moveActive', () => {
  it('Down and Up wrap; Home and End jump; other keys and empty lists do nothing', () => {
    expect(moveActive(0, 3, 'ArrowDown')).toBe(1);
    expect(moveActive(2, 3, 'ArrowDown')).toBe(0);
    expect(moveActive(0, 3, 'ArrowUp')).toBe(2);
    expect(moveActive(1, 3, 'Home')).toBe(0);
    expect(moveActive(1, 3, 'End')).toBe(2);
    expect(moveActive(1, 3, 'a')).toBeNull();
    expect(moveActive(0, 0, 'ArrowDown')).toBeNull();
  });
});

describe('switcherMeta', () => {
  it('says what needs the user first, else the task count', () => {
    expect(switcherMeta(node('a', ['x'], 1))).toBe('1 needs you');
    expect(switcherMeta(node('a', ['x'], 2))).toBe('2 need you');
    expect(switcherMeta(node('a', ['x', 'y']))).toBe('2 tasks');
    expect(switcherMeta(node('a', ['x']))).toBe('1 task');
    expect(switcherMeta(node('a'))).toBe('No tasks');
  });
});
