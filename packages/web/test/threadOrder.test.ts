import { describe, expect, it } from 'vitest';
import type { LiveMessage, TaskInfo, ThreadInfo } from '@switchboard/protocol';
import {
  cleanGroupName, compareThreads, dropChanges, dropPlaces, existingGroups, isScriptThread, filterLabel, filterThreads, lastActivity, latestTask, moveBy, moveTo, parseGroupBy, parseSort, sectionOpen,
  sectionRowId, sortThreads, treeSections,
} from '../src/threadOrder.ts';
import { applyLive, initialState, withTasks, withThread, withThreads, type AppState } from '../src/store.ts';
import { buildTree, type TreeThread } from '../src/tree.ts';

const at = (h: number) => `2026-12-09T${String(h).padStart(2, '0')}:00:00.000Z`;
const thread = (id: string, o: Partial<ThreadInfo> & { created?: number; updated?: number } = {}): ThreadInfo => ({
  id, title: o.title ?? id, createdAt: at(o.created ?? 0), updatedAt: at(o.updated ?? 0), lastSeq: 0, routerState: 'idle',
  routerDetail: null, routerQueued: 0, pinned: false, group: null, archivedAt: null, workStatus: 'active', nextStep: null, reviewOn: null, taskModel: null, taskEffort: null, ...o,
});
const task = (id: string, threadId: string, machine: string, project: string, updated: number): TaskInfo => ({
  id, threadId, machine, project, title: id, mode: 'auto', model: null, state: 'idle', detail: null, sessionId: null, procId: null,
  pausedUntil: null, lastAction: null, costUsd: 0, source: 'router', parentTaskId: null, commandsVersion: 0, createdAt: at(updated), updatedAt: at(updated), lastSeq: 0, effort: null,
});
const node = (t: ThreadInfo, tasks: TaskInfo[] = [], needs = 0): TreeThread => ({ thread: t, tasks, needs, latest: null });
const ids = (nodes: readonly TreeThread[]) => nodes.map(n => n.thread.id);

describe('reading the prefs', () => {
  it('keeps a known sort or grouping and falls back on anything else', () => {
    expect(['activity', 'name', 'created', 'needs', 'manual'].map(parseSort)).toEqual(['activity', 'name', 'created', 'needs', 'manual']);
    expect([undefined, 'size', 3, null].map(parseSort)).toEqual(['activity', 'activity', 'activity', 'activity']);
    expect(['group', 'machine', 'project', 'none'].map(parseGroupBy)).toEqual(['group', 'machine', 'project', 'none']);
    expect([undefined, 'folder', {}].map(parseGroupBy)).toEqual(['group', 'group', 'group']);
  });
});

describe('activity', () => {
  it("is the thread's own updatedAt, never a task's (those move on every output line, unseen until a fetch)", () => {
    const t = thread('A', { updated: 3 });
    expect(lastActivity(node(t))).toBe(at(3));
    expect(lastActivity(node(t, [task('a1', 'A', 'pc', 'demo', 1), task('a2', 'A', 'pc', 'demo', 7)]))).toBe(at(3));
    expect(latestTask(node(t, [task('a1', 'A', 'pc', 'demo', 5), task('a2', 'A', 'mac', 'ios', 2)]))?.id).toBe('a1');
    expect(latestTask(node(t))).toBeNull();
  });

  it('keeps its place when a thread is opened, and goes to the top when a message is sent in it', () => {
    const order = (s: AppState) => ids(sortThreads(buildTree(s.threads, s.tasks, s.approvals), 'activity'));
    let s = withTasks(withThreads(initialState(), [thread('A', { updated: 5 }), thread('B', { updated: 3 }), thread('C', { updated: 1 })]),
      [task('b1', 'B', 'pc', 'demo', 2)]);
    expect(order(s)).toEqual(['A', 'B', 'C']);
    // Opening B fetches the thread and its tasks again; its task moved on meanwhile (output lines), the thread did not.
    s = withTasks(withThread(s, thread('B', { updated: 3 })), [task('b1', 'B', 'pc', 'demo', 9)]);
    expect(order(s)).toEqual(['A', 'B', 'C']);
    // A message in C: its user_message arrives live as a thread event.
    const sent: LiveMessage = { kind: 'thread_event', threadId: 'C', event: { seq: 1, at: at(10), body: { type: 'user_message', text: 'hi', target: null, bypass: false } } };
    s = applyLive(s, sent).state;
    expect(order(s)).toEqual(['C', 'A', 'B']);
    // A message in one of B's tasks: the coordinator stamps B and sends it.
    s = applyLive(s, { kind: 'thread', thread: thread('B', { updated: 11 }) }).state;
    expect(order(s)).toEqual(['B', 'C', 'A']);
  });
});

describe('sorting', () => {
  const a = node(thread('a', { title: 'banana', created: 3, updated: 1 }));
  const b = node(thread('b', { title: 'Apple', created: 1, updated: 2 }), [], 1);
  const c = node(thread('c', { title: 'cherry 10', created: 2, updated: 5 }));
  const d = node(thread('d', { title: 'cherry 9', created: 4, updated: 0 }), [], 2);
  const all = [a, b, c, d];

  it('puts the most recently active first by default', () => {
    expect(ids(sortThreads(all, 'activity'))).toEqual(['c', 'b', 'a', 'd']);
  });

  it('sorts by name without minding case, numbers in order', () => {
    expect(ids(sortThreads(all, 'name'))).toEqual(['b', 'a', 'd', 'c']);
  });

  it('puts the newest first when sorting by created', () => {
    expect(ids(sortThreads(all, 'created'))).toEqual(['d', 'a', 'c', 'b']);
  });

  it('puts threads that need the user first, each part by activity', () => {
    expect(ids(sortThreads(all, 'needs'))).toEqual(['b', 'd', 'c', 'a']);
  });

  it('always puts pinned threads first', () => {
    const pinned = node(thread('p', { title: 'zz', pinned: true, created: 0, updated: 0 }));
    for (const sort of ['activity', 'name', 'created', 'needs'] as const) expect(ids(sortThreads([...all, pinned], sort))[0]).toBe('p');
  });

  it('breaks ties by activity, then id, so the order is stable', () => {
    const x = node(thread('x', { title: 'same' }));
    const y = node(thread('y', { title: 'same' }));
    expect([y, x].sort(compareThreads('name')).map(n => n.thread.id)).toEqual(['x', 'y']);
  });

  it('does not change the list it is given', () => {
    const list = [a, b];
    sortThreads(list, 'name');
    expect(ids(list)).toEqual(['a', 'b']);
  });
});

describe('filtering', () => {
  const one = node(thread('one'), [task('o1', 'one', 'pc', 'demo', 1), task('o2', 'one', 'mac', 'ios', 2)]);
  const two = node(thread('two'), [task('t1', 'two', 'pc', 'other', 1)]);
  const none = node(thread('none'));

  it('keeps everything without a filter', () => {
    expect(ids(filterThreads([one, two, none], null))).toEqual(['one', 'two', 'none']);
  });

  it('keeps threads with a task on the machine, showing only those tasks', () => {
    const pc = filterThreads([one, two, none], { machine: 'pc', project: null });
    expect(ids(pc)).toEqual(['one', 'two']);
    expect(pc[0].tasks.map(t => t.id)).toEqual(['o1']);
    expect(ids(filterThreads([one, two, none], { machine: 'mac', project: null }))).toEqual(['one']);
  });

  it("narrows to one machine's project", () => {
    expect(ids(filterThreads([one, two, none], { machine: 'pc', project: 'other' }))).toEqual(['two']);
    expect(ids(filterThreads([one, two, none], { machine: 'mac', project: 'demo' }))).toEqual([]);
  });

  it('labels the chip', () => {
    expect(filterLabel({ machine: 'pc', project: null })).toBe('pc');
    expect(filterLabel({ machine: 'pc', project: 'demo' })).toBe('pc › demo');
  });
});

describe('sections', () => {
  const work = node(thread('w', { group: 'Work', updated: 5 }), [task('w1', 'w', 'pc', 'demo', 5)]);
  const work2 = node(thread('w2', { group: 'Work', updated: 2 }), [task('w21', 'w2', 'mac', 'ios', 2)]);
  const home = node(thread('h', { group: 'home', updated: 3 }));
  const loose = node(thread('l', { updated: 4 }), [task('l1', 'l', 'pc', 'site', 4)]);
  const blank = node(thread('b', { group: null, updated: 1 }));
  const pinned = node(thread('p', { pinned: true, group: 'Work', updated: 0 }));
  const archived = node(thread('x', { archivedAt: at(9), pinned: true, updated: 9 }));
  const old = node(thread('y', { archivedAt: at(8), updated: 8 }));
  const all = [work, work2, home, loose, blank, pinned, archived, old];
  const shape = (o: Parameters<typeof treeSections>[1]) => treeSections(all, o).map(s => [s.key, s.label, s.meta, s.header, ids(s.nodes)]);

  it('groups by your groups: Pinned on top, the groups by name, the rest, then Archived', () => {
    expect(shape({ sort: 'activity', groupBy: 'group' })).toEqual([
      ['pinned', 'Pinned', null, true, ['p']],
      ['group:home', 'home', '1', true, ['h']],
      ['group:Work', 'Work', '2', true, ['w', 'w2']],
      ['loose', '', null, false, ['l', 'b']],
      ['archived', 'Archived (2)', null, true, ['x', 'y']],
    ]);
  });

  it("groups by the machine or project of each thread's latest task; threads without tasks go last", () => {
    expect(shape({ sort: 'activity', groupBy: 'machine' })).toEqual([
      ['pinned', 'Pinned', null, true, ['p']],
      ['machine:mac', 'mac', null, true, ['w2']],
      ['machine:pc', 'pc', null, true, ['w', 'l']],
      ['loose', '', null, false, ['h', 'b']],
      ['archived', 'Archived (2)', null, true, ['x', 'y']],
    ]);
    expect(shape({ sort: 'activity', groupBy: 'project' }).map(s => [s[0], s[1], s[2]])).toEqual([
      ['pinned', 'Pinned', null], ['project:pc/demo', 'demo', 'pc'], ['project:mac/ios', 'ios', 'mac'], ['project:pc/site', 'site', 'pc'],
      ['loose', '', null], ['archived', 'Archived (2)', null],
    ]);
  });

  it('lists everything in one run with no grouping, keeping Pinned and Archived', () => {
    expect(shape({ sort: 'name', groupBy: 'none' })).toEqual([
      ['pinned', 'Pinned', null, true, ['p']],
      ['loose', '', null, false, ['b', 'h', 'l', 'w', 'w2']],
      ['archived', 'Archived (2)', null, true, ['x', 'y']],
    ]);
  });

  it('leaves out the Archived section, and only that, when Show archived is off', () => {
    expect(shape({ sort: 'activity', groupBy: 'group', showArchived: false })).toEqual([
      ['pinned', 'Pinned', null, true, ['p']],
      ['group:home', 'home', '1', true, ['h']],
      ['group:Work', 'Work', '2', true, ['w', 'w2']],
      ['loose', '', null, false, ['l', 'b']],
    ]);
    expect(shape({ sort: 'activity', groupBy: 'group', showArchived: true }).at(-1)?.[0]).toBe('archived');
  });

  it('leaves out empty sections', () => {
    expect(treeSections([loose], { sort: 'activity', groupBy: 'group' }).map(s => s.key)).toEqual(['loose']);
    expect(treeSections([], { sort: 'activity', groupBy: 'group' })).toEqual([]);
  });

  it('names the group of a group section, for Rename group and Ungroup', () => {
    const s = treeSections(all, { sort: 'activity', groupBy: 'group' });
    expect(s.map(x => x.group)).toEqual([null, 'home', 'Work', null, null]);
  });

  it('starts sections open except Archived, and keeps a choice made by hand', () => {
    expect(sectionOpen(undefined, 'group')).toBe(true);
    expect(sectionOpen(undefined, 'pinned')).toBe(true);
    expect(sectionOpen(undefined, 'archived')).toBe(false);
    expect(sectionOpen(true, 'archived')).toBe(true);
    expect(sectionOpen(false, 'group')).toBe(false);
    expect(sectionRowId('group:Work')).toBe('section:group:Work');
  });

  it('cleans a group name: trimmed, 1 to 60 characters', () => {
    expect(cleanGroupName('  Work ')).toBe('Work');
    expect(cleanGroupName('   ')).toBeNull();
    expect(cleanGroupName('x'.repeat(60))).toBe('x'.repeat(60));
    expect(cleanGroupName('x'.repeat(61))).toBeNull();
  });

  it('lists the groups in use, by name', () => {
    expect(existingGroups(all.map(n => n.thread))).toEqual(['home', 'Work']);
  });
});

describe('manual order, group order and pins', () => {
  const g = (...names: string[]) => names.map((name, position) => ({ name, position }));
  const t = (id: string, o: Partial<ThreadInfo> & { updated?: number } = {}) => node(thread(id, o));

  it('puts threads never placed first (newest first), then the placed ones by position; pinned stay on top', () => {
    const nodes = [
      t('placed2', { position: 2, updated: 9 }), t('old', { updated: 1 }), t('placed1', { position: 1, updated: 2 }),
      t('new', { updated: 8 }), t('pin', { pinned: true, position: 5, updated: 0 }), t('pin2', { pinned: true, position: 4, updated: 0 }),
    ];
    expect(ids(sortThreads(nodes, 'manual'))).toEqual(['pin2', 'pin', 'new', 'old', 'placed1', 'placed2']);
    // Without manual, positions are ignored.
    expect(ids(sortThreads(nodes, 'activity'))).toEqual(['pin', 'pin2', 'placed2', 'new', 'placed1', 'old']);
  });

  it('lists the groups in the user\'s order, with the empty ones, and the ungrouped list apart', () => {
    const nodes = [t('a', { group: 'Zed', updated: 3 }), t('b', { group: 'Alpha', updated: 2 }), t('c', { updated: 1 }), t('d', { pinned: true, group: 'Zed' })];
    const o = { sort: 'activity' as const, groupBy: 'group' as const, groups: g('Zed', 'Empty', 'Alpha') };
    expect(treeSections(nodes, o).map(s => s.key)).toEqual(['pinned', 'group:Zed', 'group:Alpha', 'loose']);
    const s = treeSections(nodes, { ...o, emptyGroups: true });
    expect(s.map(x => [x.key, x.nodes.length, x.meta])).toEqual([
      ['pinned', 1, null], ['group:Zed', 1, '1'], ['group:Empty', 0, '0'], ['group:Alpha', 1, '1'], ['loose', 1, null],
    ]);
    // A group the list has not heard of yet follows the known ones, by name; another grouping ignores the user's order.
    const extra = treeSections([...nodes, t('e', { group: 'Beta' })], o).map(x => x.key);
    expect(extra).toEqual(['pinned', 'group:Zed', 'group:Alpha', 'group:Beta', 'loose']);
    expect(treeSections(nodes, { ...o, emptyGroups: true, groupBy: 'none' }).map(x => x.key)).toEqual(['pinned', 'loose']);
  });

  it('names the groups: the user\'s first, then the ones threads are in', () => {
    expect(existingGroups([thread('a', { group: 'B' }), thread('b', { group: 'A' }), thread('c', { group: 'Z' })], g('Z', 'Empty'))).toEqual(['Z', 'Empty', 'A', 'B']);
    expect(existingGroups([thread('a', { group: 'b' }), thread('c', { group: 'A' })])).toEqual(['A', 'b']);
  });

  it('moves an id by places or to an index, without changing the input', () => {
    const l = ['a', 'b', 'c', 'd'];
    expect(moveBy(l, 'c', -1)).toEqual(['a', 'c', 'b', 'd']);
    expect(moveBy(l, 'b', 5)).toEqual(['a', 'c', 'd', 'b']);
    expect(moveBy(l, 'a', -1)).toBe(l);
    expect(moveBy(l, 'x', 1)).toBe(l);
    expect(moveTo(l, 'a', 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveTo(l, 'd', 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(l).toEqual(['a', 'b', 'c', 'd']);
  });

  it('says what a drop into a section changes: a group or no group unpins, Pinned keeps the group, no change is null', () => {
    const t = (o: Partial<ThreadInfo>) => ({ pinned: false, group: null, archivedAt: null, ...o });
    expect(dropChanges(t({}), 'pinned', 'group')).toEqual({ pinned: true });
    expect(dropChanges(t({ pinned: true }), 'pinned', 'group')).toBeNull();
    expect(dropChanges(t({}), 'group:A', 'group')).toEqual({ pinned: false, group: 'A' });
    expect(dropChanges(t({ pinned: true, group: 'A' }), 'group:A', 'group')).toEqual({ pinned: false, group: 'A' });
    expect(dropChanges(t({ group: 'A' }), 'group:A', 'group')).toBeNull();
    expect(dropChanges(t({ group: 'A' }), 'loose', 'group')).toEqual({ pinned: false, group: null });
    expect(dropChanges(t({ pinned: true, group: 'A' }), 'loose', 'group')).toEqual({ pinned: false, group: null });
    expect(dropChanges(t({}), 'loose', 'group')).toBeNull();
    // Not grouping: "loose" is every unpinned thread, and a drop there keeps the group.
    expect(dropChanges(t({ pinned: true, group: 'A' }), 'loose', 'none')).toEqual({ pinned: false });
    expect(dropChanges(t({ group: 'A' }), 'loose', 'none')).toBeNull();
    // Archived threads and sections that are not targets do nothing.
    expect(dropChanges(t({ archivedAt: at(1) }), 'pinned', 'group')).toBeNull();
    expect(dropChanges(t({}), 'archived', 'group')).toBeNull();
    expect(dropChanges(t({}), 'machine:mac', 'machine')).toBeNull();
    // A script's thread moves only through Keep as my thread; the script section is no target.
    expect(dropChanges(t({ startedBy: 'script' }), 'pinned', 'group')).toBeNull();
    expect(dropChanges(t({ startedBy: 'script' }), 'group:A', 'group')).toBeNull();
    expect(dropChanges(t({}), 'script', 'group')).toBeNull();
    expect(dropChanges(t({ startedBy: 'user' }), 'pinned', 'group')).toEqual({ pinned: true });
  });

  it('always offers a labelled No group place while a thread from Pinned or a group is dragged, however many are ungrouped', () => {
    type By = 'group' | 'none';
    const places = (nodes: TreeThread[], from: string, by: By = 'group') =>
      dropPlaces(treeSections(nodes, { sort: 'manual', groupBy: by }), by, from).map(p => `${p.key}=${p.label}`);
    const g = (id: string) => node(thread(id, { group: 'Work' }));
    const loose = (id: string) => node(thread(id));
    const pin = (id: string) => node(thread(id, { pinned: true }));
    // Zero, one and several ungrouped threads: the place is there each time (the loose list itself has no heading).
    expect(places([g('a'), g('b')], 'group:Work')).toEqual(['pinned=Pin', 'loose=No group']);
    expect(places([g('a'), loose('x')], 'group:Work')).toEqual(['pinned=Pin', 'loose=No group']);
    expect(places([g('a'), loose('x'), loose('y'), loose('z')], 'group:Work')).toEqual(['pinned=Pin', 'loose=No group']);
    // From Pinned too; Pin is not offered while the Pinned section is on screen.
    expect(places([pin('p'), g('a'), loose('x')], 'pinned')).toEqual(['loose=No group']);
    // A thread already in no group is offered only Pin (it reorders among the loose threads).
    expect(places([g('a'), loose('x')], 'loose')).toEqual(['pinned=Pin']);
    expect(places([pin('p'), loose('x')], 'loose')).toEqual([]);
    // Not grouping by group: the place unpins.
    expect(places([pin('p'), loose('x')], 'pinned', 'none')).toEqual(['loose=Unpin']);
  });
});

describe('threads a script started', () => {
  const mine = node(thread('m', { updated: 5 }));
  const kept = node(thread('k', { startedBy: 'user', updated: 4 }));
  const script = node(thread('s', { startedBy: 'script', updated: 3 }));
  const pinnedScript = node(thread('ps', { startedBy: 'script', pinned: true, group: 'Work', updated: 6 }));
  const archivedScript = node(thread('as', { startedBy: 'script', archivedAt: at(9), updated: 9 }));
  const work = node(thread('w', { group: 'Work', updated: 1 }));
  const all = [mine, kept, script, pinnedScript, archivedScript, work];

  it('go in their own section after your threads, never in Pinned or a group; archived ones go to Archived', () => {
    const s = treeSections(all, { sort: 'activity', groupBy: 'group' });
    expect(s.map(x => [x.key, x.label, x.meta, x.header, ids(x.nodes)])).toEqual([
      ['group:Work', 'Work', '1', true, ['w']],
      ['loose', '', null, false, ['m', 'k']],
      ['script', 'Started by a script', '2', true, ['ps', 's']],
      ['archived', 'Archived (1)', null, true, ['as']],
    ]);
    expect(s[2].note).toMatch(/without the app/);
    expect(s[2].kind).toBe('script');
  });

  it('keep their section with any grouping, and start it open', () => {
    for (const groupBy of ['machine', 'project', 'none'] as const) {
      expect(treeSections(all, { sort: 'name', groupBy }).find(x => x.key === 'script')?.nodes.map(n => n.thread.id)).toEqual(['ps', 's']);
    }
    expect(sectionOpen(undefined, 'script')).toBe(true);
  });

  it('is left out when no live thread is a script\'s', () => {
    expect(treeSections([mine, archivedScript], { sort: 'activity', groupBy: 'group' }).map(x => x.key)).toEqual(['loose', 'archived']);
    expect(isScriptThread({ startedBy: 'script' })).toBe(true);
    expect(isScriptThread({})).toBe(false);
    expect(isScriptThread({ startedBy: 'user' })).toBe(false);
  });
});
