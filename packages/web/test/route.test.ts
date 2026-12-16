import { describe, expect, it } from 'vitest';
import { historyMode, isPage, pageBackSteps, parseRoute, resolveRoute, routePath, workExit, type Route } from '../src/route.ts';

const T = '0b6f3f9e-2a4c-4f1e-9b7d-3c2a1e0f9d8c';
const K = '7a1c2b3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const K2 = '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b';

describe('routes (D2)', () => {
  it('reads each route from its path and writes it back', () => {
    for (const path of ['/', `/thread/${T}/router`, `/thread/${T}/${K}`, `/tasks/${K}`, '/sessions', '/usage', '/settings', '/needs']) {
      expect(routePath(parseRoute(path))).toBe(path);
    }
    expect(parseRoute(`/thread/${T}/${K}`)).toEqual({ name: 'thread', threadId: T, tab: K });
  });

  it('reads /thread/<id> as the router tab', () => {
    expect(parseRoute(`/thread/${T}`)).toEqual({ name: 'thread', threadId: T, tab: 'router' });
    expect(routePath(parseRoute(`/thread/${T}/`))).toBe(`/thread/${T}/router`);
  });

  it('opens the old addresses: /threads/<id> is the router tab, /tasks/<id> a task until its thread is known', () => {
    expect(routePath(parseRoute(`/threads/${T}`))).toBe(`/thread/${T}/router`);
    const task = parseRoute(`/tasks/${K}`);
    expect(task).toEqual({ name: 'task', taskId: K });
    expect(resolveRoute(task, null)).toBe(task);
    expect(resolveRoute(task, T)).toEqual({ name: 'thread', threadId: T, tab: K });
  });

  it('treats anything unknown, and malformed ids or tabs, as the threads tree; ids are lower-cased', () => {
    expect(parseRoute('/threads/nope')).toEqual({ name: 'threads' });
    expect(parseRoute(`/thread/${T}/nope`)).toEqual({ name: 'threads' });
    expect(parseRoute('/elsewhere')).toEqual({ name: 'threads' });
    expect(parseRoute(`/thread/${T.toUpperCase()}/${K.toUpperCase()}`)).toEqual({ name: 'thread', threadId: T, tab: K });
  });

  it('knows the pages', () => {
    expect(['/sessions', '/usage', '/settings', '/needs', '/'].map(p => isPage(parseRoute(p)))).toEqual([true, true, true, true, false]);
  });
});

describe('history (D1)', () => {
  const tab = (threadId: string, t: string): Route => ({ name: 'thread', threadId, tab: t });
  it('replaces the entry when switching tabs in one thread, so swipe back never walks through tabs', () => {
    expect(historyMode(tab(T, 'router'), tab(T, K))).toBe('replace');
    expect(historyMode(tab(T, K), tab(T, K2))).toBe('replace');
  });

  it('replaces a task route with its thread tab', () => {
    expect(historyMode({ name: 'task', taskId: K }, tab(T, K))).toBe('replace');
  });

  it('replaces the Needs you sheet with what was picked on it', () => {
    expect(historyMode({ name: 'needs' }, tab(T, K))).toBe('replace');
  });

  it('pushes everything else: another thread, the tree, a page, the sheet', () => {
    expect(historyMode({ name: 'threads' }, tab(T, 'router'))).toBe('push');
    expect(historyMode(tab(T, K), tab(K2, 'router'))).toBe('push');
    expect(historyMode(tab(T, K), { name: 'needs' })).toBe('push');
    expect(historyMode({ name: 'usage' }, { name: 'threads' })).toBe('push');
  });
});

describe('back to work from a page', () => {
  const work: Route = { name: 'thread', threadId: T, tab: K };
  it('returns to the thread and tab last shown, by a step back when that is the entry before', () => {
    expect(workExit(`/thread/${T}/${K}`, work)).toEqual({ route: work, back: true });
    expect(workExit('/usage', work)).toEqual({ route: work, back: false });
    expect(workExit(undefined, work)).toEqual({ route: work, back: false });
  });
  it('goes to the tree when no thread was open', () => {
    expect(workExit('/', null)).toEqual({ route: { name: 'threads' }, back: true });
    expect(workExit('/usage', { name: 'usage' })).toEqual({ route: { name: 'threads' }, back: false });
  });
  it("a page's Back steps back to a thread or the tree, never through another page", () => {
    expect(pageBackSteps(`/thread/${T}/router`)).toBe(true);
    expect(pageBackSteps('/')).toBe(true);
    expect(pageBackSteps('/usage')).toBe(false);
    expect(pageBackSteps(undefined)).toBe(false);
  });
});
