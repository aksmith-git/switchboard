import { describe, expect, it } from 'vitest';
import { fuzzyScore, matchRanges } from '../src/fuzzy.ts';

const rank = (q: string, texts: string[]) =>
  texts.map(t => ({ t, s: fuzzyScore(q, t) })).filter(x => x.s !== null).sort((a, b) => b.s! - a.s!).map(x => x.t);

describe('fuzzyScore', () => {
  it('needs every letter of the query, in order, ignoring case', () => {
    expect(fuzzyScore('pla', 'plum-line-app')).not.toBeNull();
    expect(fuzzyScore('PLA', 'plum-line-app')).not.toBeNull();
    expect(fuzzyScore('alp', 'plum-line-app')).toBeNull();
    expect(fuzzyScore('demox', 'demo')).toBeNull();
  });

  it('scores an empty query 0', () => {
    expect(fuzzyScore('  ', 'anything')).toBe(0);
  });

  it('ranks a whole match, then a prefix, then word starts, then letters scattered inside', () => {
    expect(rank('demo', ['old-demo-site', 'demonstrate', 'demo', 'dxexmxo', 'xdxexmxo'])).toEqual(['demo', 'demonstrate', 'old-demo-site', 'dxexmxo']);
  });

  it('prefers word starts (an acronym) to letters inside words', () => {
    expect(rank('pla', ['plum-line-app', 'xplanet'])[0]).toBe('plum-line-app');
    expect(rank('slb', ['switchboard-live-b', 'sxlxb'])[0]).toBe('switchboard-live-b');
  });

  it('needs the first letter at the start of a word, unless the query is in the text as typed', () => {
    expect(fuzzyScore('dark', 'Export this thread as markdown')).toBeNull();
    expect(fuzzyScore('sb', 'switchboard')).not.toBeNull();
    expect(fuzzyScore('sb', 'jsb')).not.toBeNull();
    expect(fuzzyScore('sx', 'jsbx')).toBeNull();
  });

  it('counts camelCase capitals as word starts', () => {
    expect(rank('ts', ['ThreadSwitcher', 'tasks'])[0]).toBe('ThreadSwitcher');
  });

  it('prefers a shorter text on a tie', () => {
    expect(rank('ios', ['ios-app', 'ios'])).toEqual(['ios', 'ios-app']);
  });
});

describe('matchRanges', () => {
  it('marks a substring match in one range', () => {
    expect(matchRanges('line', 'plum-line-app')).toEqual([[5, 9]]);
  });

  it('marks each matched letter otherwise, joining neighbours', () => {
    expect(matchRanges('pla', 'plum-line-app')).toEqual([[0, 2], [10, 11]]);
    expect(matchRanges('zz', 'plus')).toEqual([]);
    expect(matchRanges('', 'plus')).toEqual([]);
  });
});
