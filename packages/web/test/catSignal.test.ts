import { describe, expect, it } from 'vitest';
import { CatEmoteSchema } from '@switchboard/protocol';
import { CAT_CLIPS, onCat, signalCat } from '../src/companion/catSignal.ts';
import { STATE_CLIPS, EMOTES } from '../src/companion/companionState.ts';

describe('cat signals', () => {
  it('reach every listener until it unsubscribes', () => {
    const a: string[] = [];
    const b: string[] = [];
    const offA = onCat(e => a.push(e));
    const offB = onCat(e => b.push(e));
    signalCat('grin');
    offA();
    signalCat('wink');
    offB();
    signalCat('blep');
    expect(a).toEqual(['grin']);
    expect(b).toEqual(['grin', 'wink']);
  });

  it('only ever name clips the cat has, and never the alarming ones', () => {
    for (const e of CatEmoteSchema.options) {
      expect([...STATE_CLIPS, ...EMOTES]).toContain(CAT_CLIPS[e]);
      expect(['Alert', 'Sad', 'Sleep', 'Grumpy']).not.toContain(CAT_CLIPS[e]);
    }
  });
});
