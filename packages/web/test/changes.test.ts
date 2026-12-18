import { describe, expect, it } from 'vitest';
import { changeDay, changesFromGitLog, GIT_LOG_ARGS, MAX_CHANGES, parseChanges } from '../src/changes.ts';

/** `git log` output in GIT_LOG_ARGS' format: date, subject and body per commit. */
const log = (...commits: Array<[date: string, subject: string, body?: string]>): string =>
  commits.map(([date, subject, body]) => `${date}\x1f${subject}\x1f${body ?? ''}\x1e\n`).join('');
const D = '2026-12-17T12:00:00+00:00';
const texts = (out: string): string[] => changesFromGitLog(out).map(c => c.text);

describe('GIT_LOG_ARGS', () => {
  it('reads one line of history, in the format changesFromGitLog takes', () => {
    expect(GIT_LOG_ARGS).toContain('--first-parent');
    expect(GIT_LOG_ARGS).toContain('--format=%cI%x1f%s%x1f%b%x1e');
  });
});

describe('changesFromGitLog', () => {
  it('keeps a commit\'s subject and date, newest first as git gives them', () => {
    expect(changesFromGitLog(log(
      ['2026-12-17T12:00:00+00:00', 'Router: ask for decisions as short dot points'],
      ['2026-12-16T12:00:00+00:00', 'Live events for a log still loading are no longer lost', 'A longer explanation.'],
    ))).toEqual([
      { date: '2026-12-17T12:00:00+00:00', text: 'Router: ask for decisions as short dot points' },
      { date: '2026-12-16T12:00:00+00:00', text: 'Live events for a log still loading are no longer lost' },
    ]);
  });

  it('shows a merged branch as what it brought, without the branch name', () => {
    expect(texts(log([D, 'Merge setup-wizard: a project wizard to bring in existing folders (issue #10)'])))
      .toEqual(['A project wizard to bring in existing folders (issue #10)']);
  });

  it('shows a GitHub pull request merge as the pull request\'s title', () => {
    expect(texts(log([D, 'Merge pull request #20 from someone/thread-status', 'Threads: a work status and a parking note\n\nMore about it.'])))
      .toEqual(['Threads: a work status and a parking note']);
  });

  it('leaves out merges that say nothing about a change', () => {
    expect(texts(log(
      [D, 'Merge branch \'main\' into thread-status'],
      [D, 'Merge remote-tracking branch \'origin/main\''],
      [D, 'Merge 1a2b3c4 into 5d6e7f8'],
      [D, 'Merge pull request #21 from someone/no-title'],
      [D, 'Sidebar: a labelled No group place'],
    ))).toEqual(['Sidebar: a labelled No group place']);
  });

  it('keeps at most MAX_CHANGES, and cuts a very long line', () => {
    const many = log(...Array.from({ length: MAX_CHANGES + 5 }, (_, i): [string, string] => [D, `Change ${i}`]));
    expect(changesFromGitLog(many)).toHaveLength(MAX_CHANGES);
    expect(texts(many)[0]).toBe('Change 0');
    expect(changesFromGitLog(many, 2)).toHaveLength(2);
    const [long] = texts(log([D, 'x'.repeat(500)]));
    expect(long).toHaveLength(200);
    expect(long!.endsWith('…')).toBe(true);
  });

  it('skips what it cannot read', () => {
    expect(changesFromGitLog('')).toEqual([]);
    expect(changesFromGitLog('not a log')).toEqual([]);
    expect(texts(log(['yesterday', 'No real date'], [D, '   '], [D, 'A real change']))).toEqual(['A real change']);
  });
});

describe('parseChanges', () => {
  it('keeps a list of changes as written', () => {
    const list = [{ date: D, text: 'One' }, { date: D, text: 'Two' }];
    expect(parseChanges(list)).toEqual(list);
    expect(parseChanges(JSON.parse(JSON.stringify(changesFromGitLog(log([D, 'One'])))))).toEqual([{ date: D, text: 'One' }]);
  });

  it('drops anything that is not a dated line of text', () => {
    expect(parseChanges(null)).toEqual([]);
    expect(parseChanges('changes')).toEqual([]);
    expect(parseChanges({ date: D, text: 'One' })).toEqual([]);
    expect(parseChanges([{ date: D, text: 'One' }, { date: 'soon', text: 'Two' }, { date: D }, { date: D, text: 7 }, { date: D, text: ' ' }, null, 'x']))
      .toEqual([{ date: D, text: 'One' }]);
  });

  it('keeps only its own fields, at most MAX_CHANGES, with long lines cut', () => {
    expect(parseChanges([{ date: D, text: 'One', extra: true }])).toEqual([{ date: D, text: 'One' }]);
    expect(parseChanges(Array.from({ length: MAX_CHANGES + 5 }, () => ({ date: D, text: 'One' })))).toHaveLength(MAX_CHANGES);
    expect(parseChanges([{ date: D, text: 'x'.repeat(500) }])[0]!.text).toHaveLength(200);
  });
});

describe('changeDay', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  it('gives the day and month, with the year when it is not this year', () => {
    expect(changeDay('2026-12-17T12:00:00Z', now)).toBe('17 Dec');
    expect(changeDay('2025-03-04T12:00:00Z', now)).toBe('4 Mar 2025');
  });
});
