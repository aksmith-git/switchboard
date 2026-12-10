/// <reference types="node" />
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ALL_ITEMS, CATALOG, clampSize, clipMeta, clipsWithButtons, GENERAL, isCatTestPath, LIVE, MODEL_CLIPS, notesText, parseNotes,
  SIZE_MAX, SIZE_MIN, stepDelay, withNote,
} from '../src/companion/catTest.ts';
import { EMOTES, STATE_CLIPS } from '../src/companion/companionState.ts';

// The cat test page's catalog (/cat-test): a button for everything the cat can do, read from the model and the state
// table, so a new clip or emote shows up there without anyone remembering to add it.

const MODEL = new URL('../public/companion/cat.glb', import.meta.url);
/** The model is not in the repo (src/companion/model.ts): the checks against it run only where one is installed. */
const withModel = it.skipIf(!existsSync(MODEL));

function modelClips(): string[] {
  const glb = readFileSync(MODEL);
  const json = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12))) as { animations?: { name?: string }[] };
  return (json.animations ?? []).map(a => a.name ?? '').sort();
}

describe('the cat test catalog', () => {
  withModel('lists the model’s clips', () => {
    expect([...MODEL_CLIPS].sort()).toEqual(modelClips());
  });

  withModel('has a button for every clip in the model but Blink, which has its own buttons as an overlay', () => {
    expect(clipsWithButtons()).toEqual(modelClips().filter(c => c !== 'Blink'));
    expect(ALL_ITEMS.filter(i => i.kind === 'blink').map(i => i.label)).toEqual(['Blink', 'Double blink']);
  });

  it('has every row of the state table, with the clip the app plays for it', () => {
    const moods = ALL_ITEMS.flatMap(i => (i.kind === 'mood' ? [i.state] : []));
    expect(new Set(moods.map(s => s.mood))).toEqual(new Set(['alert', 'failed', 'done', 'working', 'idle', 'asleep']));
    expect(new Set(moods.map(s => s.clip))).toEqual(new Set(STATE_CLIPS));
  });

  it('plays only clips the model has, in its transitions too', () => {
    const steps = ALL_ITEMS.flatMap(i => (i.kind === 'sequence' ? i.steps.map(s => s.clip) : []));
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.filter(c => !(MODEL_CLIPS as readonly string[]).includes(c))).toEqual([]);
  });

  it('gives every item a unique id, and none the general note’s', () => {
    const ids = ALL_ITEMS.map(i => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(GENERAL);
    expect(ids).not.toContain(LIVE);
  });

  it('says what plays each clip', () => {
    expect(clipMeta('Think')).toBe('state: working (thinking), router working');
    expect(clipMeta('Alert')).toBe('state: needs you · then AlertHold');
    expect(clipMeta('AlertHold')).toBe('loops after Alert');
    expect(clipMeta('Wink')).toBe('emote · no blinks');
    expect(clipMeta('Eat')).toBe('Give a treat');
    expect(clipMeta('Laugh')).toBe('in the model, not used yet · no blinks');
    for (const e of EMOTES) expect(clipMeta(e)).toMatch(/^emote/);
  });

  it('groups them in the page’s order', () => {
    expect(CATALOG.map(g => g.title)).toEqual([
      'States', 'State clips', 'Hold loops', 'Emotes', 'Meal', 'In the model, not used yet', 'Blinks', 'Transitions',
    ]);
  });
});

describe('the cat test page', () => {
  it('lives at /cat-test', () => {
    expect(isCatTestPath('/cat-test')).toBe(true);
    expect(isCatTestPath('/cat-test/')).toBe(true);
    expect(isCatTestPath('/')).toBe(false);
    expect(isCatTestPath('/settings')).toBe(false);
  });

  it('slows transitions with the speed, and holds them while paused', () => {
    expect(stepDelay(2000, 1)).toBe(2000);
    expect(stepDelay(2000, 0.25)).toBe(8000);
    expect(stepDelay(2000, 0)).toBeNull();
  });

  it('keeps the size in range', () => {
    expect(clampSize(10)).toBe(SIZE_MIN);
    expect(clampSize(10_000)).toBe(SIZE_MAX);
    expect(clampSize(Number.NaN)).toBeGreaterThanOrEqual(SIZE_MIN);
    expect(clampSize(301.4)).toBe(301);
  });
});

describe('cat test notes', () => {
  it('reads only text notes, and survives junk', () => {
    expect(parseNotes(null)).toEqual({});
    expect(parseNotes('nope')).toEqual({});
    expect(parseNotes('[1]')).toEqual({});
    expect(parseNotes('{"clip-Smug":"too smug","x":3,"y":"  "}')).toEqual({ 'clip-Smug': 'too smug' });
  });

  it('drops a note cleared to nothing', () => {
    const n = withNote({}, 'clip-Smug', 'too smug');
    expect(n).toEqual({ 'clip-Smug': 'too smug' });
    expect(withNote(n, 'clip-Smug', '  ')).toEqual({});
  });

  it('copies as text in the page’s order, general note first', () => {
    const text = notesText({ 'clip-Wink': 'faster', [GENERAL]: 'love him', 'mood-alert': 'ears too slow', 'clip-Smug': 'ok', [LIVE]: 'emotes too rare' }, 'abc123');
    expect(text).toBe([
      'Cat test notes (build abc123)',
      '',
      'General: love him',
      '',
      'Automatic: emotes too rare',
      '',
      'States:',
      '- Needs you: ears too slow',
      '',
      'Emotes:',
      '- Smug: ok',
      '- Wink: faster',
    ].join('\n'));
    expect(notesText({}, null)).toBe('Cat test notes\n\n(no notes)');
  });
});
