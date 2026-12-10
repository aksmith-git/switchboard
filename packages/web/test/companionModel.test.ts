/// <reference types="node" />
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EMOTES, FEED_SEQUENCE, STATE_CLIPS } from '../src/companion/companionState.ts';

// The companion cat's model, when one is installed (it is not in the repo: src/companion/model.ts). Its clips are what
// companionState.ts asks for, so a model that lacks one fails here rather than as a frozen cat. Skipped without one.

const MODEL = new URL('../public/companion/cat.glb', import.meta.url);

/** The JSON chunk of a binary glTF (header, then chunk 0 = JSON). */
function glbJson(buf: Buffer): { animations?: { name?: string }[] } {
  expect(buf.toString('ascii', 0, 4)).toBe('glTF');
  expect(buf.readUInt32LE(4)).toBe(2);
  const length = buf.readUInt32LE(12);
  expect(buf.toString('ascii', 16, 20)).toBe('JSON');
  return JSON.parse(buf.toString('utf8', 20, 20 + length)) as { animations?: { name?: string }[] };
}

describe.skipIf(!existsSync(MODEL))('the cat model', () => {
  it('has every clip the companion plays', () => {
    const clips = (glbJson(readFileSync(MODEL)).animations ?? []).map(a => a.name ?? '');
    const needed = [...new Set([...STATE_CLIPS, ...EMOTES, ...FEED_SEQUENCE, 'Blink', 'AlertHold', 'SadHold'])];
    expect(needed.filter(c => !clips.includes(c))).toEqual([]);
  });
});
