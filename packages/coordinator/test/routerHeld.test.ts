import { describe, expect, it } from 'vitest';
import { mergeHeld } from '../src/router/service.ts';
import type { QueuedMessage } from '../src/store/store.ts';

const held = (text: string): QueuedMessage => ({ text, kind: 'notice', allowBypass: false, forcedMachine: null, hold: true });
const user = (text: string, extra: Partial<QueuedMessage> = {}): QueuedMessage => ({ text, kind: 'user', allowBypass: false, forcedMachine: null, ...extra });

describe('mergeHeld', () => {
  it('leaves a queue without leading held notices as it is', () => {
    expect(mergeHeld([])).toEqual([]);
    expect(mergeHeld([user('a'), held('n')])).toEqual([user('a'), held('n')]);
  });
  it('folds the leading held notices into the next message, keeping its kind and flags', () => {
    const next = user('hi', { allowBypass: true, forcedMachine: 'pc' });
    expect(mergeHeld([held('n1'), held('n2'), next, user('later')])).toEqual([{ ...next, text: 'n1\n\nn2\n\nhi' }, user('later')]);
  });
  it('sends held notices alone as one ordinary notice', () => {
    expect(mergeHeld([held('n1'), held('n2')])).toEqual([{ text: 'n1\n\nn2', kind: 'notice', allowBypass: false, forcedMachine: null }]);
  });
});
