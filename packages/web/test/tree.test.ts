import { describe, expect, it } from 'vitest';
import type { ApprovalInfo, TaskInfo, TaskState, ThreadInfo } from '@switchboard/protocol';
import { buildTree, needsTotal, sectionRows, threadExpanded, treeKey, treeRows, workspaceSubline } from '../src/tree.ts';

const at = (h: number) => `2026-12-08T0${h}:00:00.000Z`;
const thread = (id: string): ThreadInfo => ({ id, title: id, createdAt: at(0), updatedAt: at(0), lastSeq: 0, routerState: 'idle', routerDetail: null, routerQueued: 0, pinned: false, group: null, archivedAt: null, taskModel: null, taskEffort: null });
const task = (id: string, threadId: string, created: number, updated: number, state: TaskState): TaskInfo => ({
  id, threadId, machine: 'pc', project: 'demo', title: id, mode: 'auto', model: null, effort: null, state, detail: null, sessionId: null, procId: null,
  pausedUntil: null, lastAction: null, costUsd: 0, source: 'router', parentTaskId: null, commandsVersion: 0, createdAt: at(created), updatedAt: at(updated), lastSeq: 0,
});
const approval = (id: string, threadId: string, state: ApprovalInfo['state'] = 'pending'): ApprovalInfo => ({
  id, taskId: 'k', threadId, requestId: id, kind: 'permission', toolName: 'Bash', input: {}, summary: '', reason: null, state, note: null,
  createdAt: at(0), decidedAt: null,
});

const threads = [thread('A'), thread('B'), thread('C')];
const tasks = Object.fromEntries([
  task('a1', 'A', 1, 4, 'waiting'), task('a2', 'A', 2, 2, 'working'), task('b1', 'B', 1, 1, 'idle'),
].map(x => [x.id, x]));
const approvals = Object.fromEntries([approval('p1', 'A'), approval('p2', 'A'), approval('p3', 'B', 'allowed')].map(x => [x.id, x]));

describe('the tree', () => {
  it('lists threads in their order, each with its tasks oldest first', () => {
    const tree = buildTree(threads, tasks, approvals);
    expect(tree.map(n => [n.thread.id, n.tasks.map(t => t.id)])).toEqual([['A', ['a1', 'a2']], ['B', ['b1']], ['C', []]]);
  });

  it('counts the open approvals per thread, and in all', () => {
    expect(buildTree(threads, tasks, approvals).map(n => n.needs)).toEqual([2, 0, 0]);
    expect(needsTotal(approvals)).toBe(2);
  });

  it("gives each thread the state of its most recently updated task, or none", () => {
    expect(buildTree(threads, tasks, approvals).map(n => n.latest)).toEqual(['waiting', 'idle', null]);
  });

  it('says how many tasks a workspace has', () => {
    expect([0, 1, 3].map(workspaceSubline)).toEqual(['Router', 'Router and 1 task', 'Router and 3 tasks']);
  });
});

describe('tree rows and keys', () => {
  const tree = buildTree(threads, tasks, approvals);
  const rows = treeRows(tree, id => id === 'A');

  it('shows the tasks of expanded threads only', () => {
    expect(rows.map(r => `${r.level}:${r.id}`)).toEqual(['1:A', '2:a1', '2:a2', '1:B', '1:C']);
    expect(rows.find(r => r.id === 'B')).toMatchObject({ expanded: false, hasChildren: true });
    expect(rows.find(r => r.id === 'C')).toMatchObject({ hasChildren: false });
  });

  it('moves with Up, Down, Home and End', () => {
    expect(treeKey(rows, 'A', 'ArrowDown')).toEqual({ kind: 'focus', id: 'a1' });
    expect(treeKey(rows, 'a1', 'ArrowUp')).toEqual({ kind: 'focus', id: 'A' });
    expect(treeKey(rows, 'A', 'ArrowUp')).toBeNull();
    expect(treeKey(rows, 'C', 'ArrowDown')).toBeNull();
    expect(treeKey(rows, 'a2', 'Home')).toEqual({ kind: 'focus', id: 'A' });
    expect(treeKey(rows, 'A', 'End')).toEqual({ kind: 'focus', id: 'C' });
  });

  it('opens with Right, then steps in; closes with Left, or steps out to the thread', () => {
    expect(treeKey(rows, 'B', 'ArrowRight')).toEqual({ kind: 'expand', id: 'B' });
    expect(treeKey(rows, 'A', 'ArrowRight')).toEqual({ kind: 'focus', id: 'a1' });
    expect(treeKey(rows, 'C', 'ArrowRight')).toBeNull();
    expect(treeKey(rows, 'A', 'ArrowLeft')).toEqual({ kind: 'collapse', id: 'A' });
    expect(treeKey(rows, 'a2', 'ArrowLeft')).toEqual({ kind: 'focus', id: 'A' });
    expect(treeKey(rows, 'B', 'ArrowLeft')).toBeNull();
  });

  it('opens the row with Enter or Space, and starts from the first row when nothing has focus', () => {
    expect(treeKey(rows, 'a2', 'Enter')).toEqual({ kind: 'open', row: rows[2] });
    expect(treeKey(rows, null, ' ')).toEqual({ kind: 'open', row: rows[0] });
    expect(treeKey([], null, 'ArrowDown')).toBeNull();
  });
});

describe('sectioned rows', () => {
  const tree = buildTree(threads, tasks, approvals);
  const [A, B, C] = tree;
  const sections = [
    { rowId: 'section:pinned', header: true, nodes: [A] },
    { rowId: 'section:group:Work', header: true, nodes: [B] },
    { rowId: 'section:loose', header: false, nodes: [C] },
    { rowId: 'section:archived', header: true, nodes: [] },
  ];
  const rows = sectionRows(sections, id => id === 'A', id => id !== 'section:group:Work');

  it('draws each header, then its threads one level down and their tasks two down, when open', () => {
    expect(rows.map(r => `${r.level}:${r.id}`)).toEqual([
      '1:section:pinned', '2:A', '3:a1', '3:a2', '1:section:group:Work', '1:C', '1:section:archived',
    ]);
    expect(rows[0]).toMatchObject({ kind: 'section', expanded: true, hasChildren: true, parentId: null, threadId: '' });
    expect(rows[1]).toMatchObject({ kind: 'thread', parentId: 'section:pinned' });
    expect(rows[2]).toMatchObject({ kind: 'task', parentId: 'A', threadId: 'A' });
    expect(rows[4]).toMatchObject({ expanded: false, hasChildren: true });
    expect(rows[5]).toMatchObject({ kind: 'thread', parentId: null });
    expect(rows[6]).toMatchObject({ hasChildren: false });
  });

  it('opens and closes headers with Right and Left, and steps out from a thread to its header', () => {
    expect(treeKey(rows, 'section:group:Work', 'ArrowRight')).toEqual({ kind: 'expand', id: 'section:group:Work' });
    expect(treeKey(rows, 'section:pinned', 'ArrowRight')).toEqual({ kind: 'focus', id: 'A' });
    expect(treeKey(rows, 'section:pinned', 'ArrowLeft')).toEqual({ kind: 'collapse', id: 'section:pinned' });
    expect(treeKey(rows, 'A', 'ArrowLeft')).toEqual({ kind: 'collapse', id: 'A' });
    expect(treeKey(rows, 'a1', 'ArrowLeft')).toEqual({ kind: 'focus', id: 'A' });
    expect(treeKey(rows, 'C', 'ArrowLeft')).toBeNull();
    expect(treeKey(rows, 'section:archived', 'ArrowRight')).toBeNull();
  });

  it('steps out from a closed grouped thread to its header', () => {
    const closed = sectionRows(sections, () => false, () => true);
    expect(treeKey(closed, 'B', 'ArrowLeft')).toEqual({ kind: 'focus', id: 'section:group:Work' });
  });
});

describe('which threads are expanded', () => {
  it('expands the open thread and threads that need the user, and leaves the rest closed', () => {
    expect(threadExpanded(undefined, true, 0)).toBe(true);
    expect(threadExpanded(undefined, false, 2)).toBe(true);
    expect(threadExpanded(undefined, false, 0)).toBe(false);
  });

  it('keeps what the user chose by hand, even for a thread that needs them', () => {
    expect(threadExpanded(false, false, 2)).toBe(false);
    expect(threadExpanded(false, true, 1)).toBe(false);
    expect(threadExpanded(true, false, 0)).toBe(true);
  });

  it('gives the tree rows of a thread that needs the user', () => {
    const tree = buildTree(threads, tasks, approvals);
    const shown = treeRows(tree, id => threadExpanded(undefined, false, tree.find(n => n.thread.id === id)!.needs));
    expect(shown.map(r => r.id)).toEqual(['A', 'a1', 'a2', 'B', 'C']);
    const collapsed = treeRows(tree, id => threadExpanded(id === 'A' ? false : undefined, false, tree.find(n => n.thread.id === id)!.needs));
    expect(collapsed.map(r => r.id)).toEqual(['A', 'B', 'C']);
  });
});
