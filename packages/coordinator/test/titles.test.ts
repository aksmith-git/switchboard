import { afterEach, describe, expect, it } from 'vitest';
import type { LiveMessage } from '@switchboard/protocol';
import { cleanTitle } from '../src/titles.ts';
import { startCoordinator, type TestCoordinator, type TestCoordinatorOptions } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

describe('cleanTitle', () => {
  it('keeps a plain title', () => {
    expect(cleanTitle('Fix login page totals')).toBe('Fix login page totals');
  });

  it('strips quotes, a Title label, markdown and a closing full stop', () => {
    expect(cleanTitle('"Title: Fix login page totals."')).toBe('Fix login page totals');
    expect(cleanTitle('Title: "Fix login page totals"')).toBe('Fix login page totals');
    expect(cleanTitle('**Fix login page totals**')).toBe('Fix login page totals');
    expect(cleanTitle('# Fix login page totals')).toBe('Fix login page totals');
    expect(cleanTitle('“Fix login page totals”')).toBe('Fix login page totals');
  });

  it('keeps a question mark and takes only the first line', () => {
    expect(cleanTitle('\n Why does the build fail?\nIt is about the build.')).toBe('Why does the build fail?');
  });

  it('cuts a long reply at a word', () => {
    const t = cleanTitle('A very long title that goes on and on well past the sixty characters allowed')!;
    expect(t).toBe('A very long title that goes on and on well past the sixty…');
    expect(t.length).toBeLessThanOrEqual(60);
  });

  it('answers null when nothing is left', () => {
    for (const raw of ['', '   ', '""', '.', 'Title:']) expect(cleanTitle(raw)).toBeNull();
  });
});

const runners: TestRunner[] = [];
let c: TestCoordinator | null = null;
afterEach(async () => {
  await c?.close();
  for (const r of runners.splice(0)) await r.stop();
  c = null;
});

async function setup(opts: { features?: string[]; coordinator?: TestCoordinatorOptions } = {}): Promise<TestCoordinator> {
  runners.push(await startTestRunner('pc', { features: opts.features }));
  c = await startCoordinator(runners, opts.coordinator);
  return c;
}

const titleOf = (id: string) => c!.store.getThread(id)!.title;
const threadUpdates = (id: string) => c!.live.filter((m): m is Extract<LiveMessage, { kind: 'thread' }> => m.kind === 'thread' && m.thread.id === id);

describe('naming a thread after its first message', () => {
  it('first takes the start of the message, then a short title from Claude, which every client hears of', async () => {
    await setup();
    const thread = c!.threads.create(undefined).thread;
    await c!.threads.post(thread.id, '@pc please fix the totals on the login page', 'refuse');
    await c!.namer.settle();
    // The fake names a message by its first four words; the @pc prefix never reaches it.
    expect(titleOf(thread.id)).toBe('please fix the totals');
    expect(threadUpdates(thread.id).at(-1)!.thread.title).toBe('please fix the totals');
  });

  it('names a thread once: later messages leave the title alone', async () => {
    await setup();
    const thread = c!.threads.create(undefined).thread;
    const first = await c!.threads.post(thread.id, '@pc one two three four five', 'refuse');
    await c!.namer.settle();
    expect(titleOf(thread.id)).toBe('one two three four');
    const taskId = first.target === 'task' ? first.task.id : '';
    await waitUntil(() => c!.store.getTask(taskId)!.state !== 'starting');
    await c!.threads.post(thread.id, '@pc six seven eight nine ten', 'refuse');
    await c!.namer.settle();
    expect(titleOf(thread.id)).toBe('one two three four');
  });

  it('never overwrites a title the user gave the thread meanwhile', async () => {
    await setup();
    const thread = c!.threads.create(undefined).thread;
    await c!.threads.post(thread.id, '@pc title-slow 800 the deploy is stuck again', 'refuse');
    c!.threads.rename(thread.id, 'Deploy');
    await c!.namer.settle();
    expect(titleOf(thread.id)).toBe('Deploy');
  });

  it('keeps the first-message title when Claude fails', async () => {
    await setup();
    const thread = c!.threads.create(undefined).thread;
    await c!.threads.post(thread.id, '@pc title-crash the deploy is stuck again', 'refuse');
    await c!.namer.settle();
    expect(titleOf(thread.id)).toBe('title-crash the deploy is stuck again');
  });

  it('leaves a thread that already had a title, a runner that cannot name, and titleModel null alone', async () => {
    await setup({ features: ['uploads'] });
    const named = c!.threads.create('Login work').thread;
    await c!.threads.post(named.id, '@pc please fix the totals on the login page', 'refuse');
    const plain = c!.threads.create(undefined).thread;
    await c!.threads.post(plain.id, '@pc please fix the totals on the login page', 'refuse');
    await c!.namer.settle();
    expect(titleOf(named.id)).toBe('Login work');
    expect(titleOf(plain.id)).toBe('please fix the totals on the login page');

    await c!.close();
    c = await startCoordinator(runners, { titleModel: null });
    await waitUntil(() => c!.machines.isOnline('pc'));
    const off = c.threads.create(undefined).thread;
    await c.threads.post(off.id, '@pc please fix the totals on the login page', 'refuse');
    await c.namer.settle();
    expect(titleOf(off.id)).toBe('please fix the totals on the login page');
  });
});
