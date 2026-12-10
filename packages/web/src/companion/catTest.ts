import {
  blinksAllowed, companionState, EMOTES, fadeSeconds, FEED_SEQUENCE, holdClipFor, STATE_CLIPS, type CompanionInputs,
  type CompanionState,
} from './companionState.ts';

// The cat test page (/cat-test, CatTest.tsx): every clip, state row and transition of the companion cat as a button,
// so the user can play each on their phone and write notes on it. Pure, tested in catTest.test.ts. The page plays them
// through the real CompanionView and CatScene; nothing here changes how the cat behaves anywhere else.

export const CAT_TEST_PATH = '/cat-test';
export const isCatTestPath = (path: string): boolean => /^\/cat-test\/?$/i.test(path);

/** Every clip in public/companion/cat.glb (catTest.test.ts reads the model and checks this list). */
export const MODEL_CLIPS = [
  'Alert', 'AlertHold', 'Blep', 'Blink', 'Cool', 'Draft', 'Eat', 'EyeRoll', 'Grin', 'Grumpy', 'Happy', 'Idle', 'Laugh',
  'Read', 'Sad', 'SadHold', 'Shock', 'Sleep', 'Smug', 'Talk', 'Think', 'Wink', 'Yawn',
] as const;

/** One step of a transition: a clip, played once (and held) or looped, for `ms` at 1× before the next step. */
export interface Step { clip: string; once: boolean; ms?: number }

export type CatTestItem =
  /** One row of the state table, played by the real CompanionView (captions, emotes now and then, Feed). */
  | { kind: 'mood'; id: string; label: string; meta: string; state: CompanionState }
  /** One clip by itself, looped or played once and held (the page's Play toggle). */
  | { kind: 'clip'; id: string; label: string; meta: string; clip: string }
  /** Clips one after another, to see the crossfade between them. */
  | { kind: 'sequence'; id: string; label: string; meta: string; steps: Step[] }
  /** The blink overlay on top of whatever plays. */
  | { kind: 'blink'; id: string; label: string; meta: string; double: boolean };

export interface CatTestGroup { title: string; note: string; items: CatTestItem[] }

const NOW = 0;
const BASE: CompanionInputs = { needs: 0, working: 0, routers: 0, turnDone: null, failed: null, currentTool: null, lastBusyAt: null, now: NOW };
const moment = (title: string) => ({ taskId: 't1', title, at: NOW });

/** The state table's rows (companionState.ts), each from inputs that pick it. */
const ROWS: { id: string; label: string; inputs: CompanionInputs }[] = [
  { id: 'alert', label: 'Needs you', inputs: { ...BASE, needs: 3 } },
  { id: 'failed', label: 'Task failed', inputs: { ...BASE, failed: moment('Deploy check') } },
  { id: 'done', label: 'Turn done', inputs: { ...BASE, turnDone: moment('Run the test suite') } },
  { id: 'working', label: 'Working (thinking)', inputs: { ...BASE, working: 1 } },
  { id: 'read', label: 'Working (reading)', inputs: { ...BASE, working: 2, currentTool: 'read' } },
  { id: 'edit', label: 'Working (editing)', inputs: { ...BASE, working: 1, currentTool: 'edit' } },
  { id: 'router', label: 'Router working', inputs: { ...BASE, routers: 1 } },
  { id: 'idle', label: 'Resting (after work)', inputs: { ...BASE, lastBusyAt: NOW } },
  { id: 'asleep', label: 'Asleep', inputs: BASE },
];

const EMOTE_SET: ReadonlySet<string> = new Set(EMOTES);
const USED: ReadonlySet<string> = new Set<string>([
  ...STATE_CLIPS, ...EMOTES, ...FEED_SEQUENCE, 'Blink',
  ...STATE_CLIPS.map(holdClipFor).filter((c): c is string => c !== null),
]);

/** What the page says under a clip's button: what plays it, and what the code does around it. */
export function clipMeta(clip: string): string {
  const parts: string[] = [];
  const rows = ROWS.filter(r => companionState(r.inputs).clip === clip).map(r => r.label.toLowerCase());
  if (rows.length) parts.push(`state: ${rows.join(', ')}`);
  if (EMOTE_SET.has(clip)) parts.push('emote');
  if ((FEED_SEQUENCE as readonly string[]).includes(clip)) parts.push('Give a treat');
  const heldBy = STATE_CLIPS.find(c => holdClipFor(c) === clip);
  if (heldBy) parts.push(`loops after ${heldBy}`);
  const hold = holdClipFor(clip);
  if (hold) parts.push(`then ${hold}`);
  if (!USED.has(clip)) parts.push('in the model, not used yet');
  if (!blinksAllowed(clip)) parts.push('no blinks');
  return parts.join(' · ');
}

const fade = (from: string, to: string) => `${fadeSeconds(from, to)} s fade`;

/** Transitions worth seeing on their own: one of each kind of crossfade in companionState.ts's FADES. */
const SEQUENCES: Extract<CatTestItem, { kind: 'sequence' }>[] = [
  { kind: 'sequence', id: 'seq-mood', label: 'Think → Read → Draft', meta: `mood change, ${fade('Think', 'Read')}`,
    steps: [{ clip: 'Think', once: false, ms: 2500 }, { clip: 'Read', once: false, ms: 3000 }, { clip: 'Draft', once: false }] },
  { kind: 'sequence', id: 'seq-startle', label: 'Idle → Alert → AlertHold', meta: `startle, ${fade('Idle', 'Alert')}, hold ${fade('Alert', 'AlertHold')}`,
    steps: [{ clip: 'Idle', once: false, ms: 2500 }, { clip: 'Alert', once: true }] },
  { kind: 'sequence', id: 'seq-sad', label: 'Think → Sad → SadHold', meta: `failure, ${fade('Think', 'Sad')}, hold ${fade('Sad', 'SadHold')}`,
    steps: [{ clip: 'Think', once: false, ms: 2500 }, { clip: 'Sad', once: true }] },
  { kind: 'sequence', id: 'seq-done', label: 'Think → Happy → Idle', meta: `turn done, ${fade('Think', 'Happy')}`,
    steps: [{ clip: 'Think', once: false, ms: 2500 }, { clip: 'Happy', once: true, ms: 4000 }, { clip: 'Idle', once: false }] },
  { kind: 'sequence', id: 'seq-sleep', label: 'Idle → Sleep', meta: `dozing off, ${fade('Idle', 'Sleep')}`,
    steps: [{ clip: 'Idle', once: false, ms: 3000 }, { clip: 'Sleep', once: false }] },
  { kind: 'sequence', id: 'seq-wake', label: 'Sleep → Think', meta: `waking up, ${fade('Sleep', 'Think')}`,
    steps: [{ clip: 'Sleep', once: false, ms: 3500 }, { clip: 'Think', once: false }] },
  { kind: 'sequence', id: 'seq-emote', label: 'Think → Smug → Think', meta: `emote in and out, ${fade('Think', 'Smug')}`,
    steps: [{ clip: 'Think', once: false, ms: 2500 }, { clip: 'Smug', once: true, ms: 3800 }, { clip: 'Think', once: false }] },
];

const clipItem = (clip: string): CatTestItem => ({ kind: 'clip', id: `clip-${clip}`, label: clip, meta: clipMeta(clip), clip });

export const CATALOG: CatTestGroup[] = [
  {
    title: 'States',
    note: 'The state table as the app plays it: caption, clip, and emotes now and then in the calm rows.',
    items: ROWS.map(r => {
      const state = companionState(r.inputs);
      return { kind: 'mood', id: `mood-${r.id}`, label: r.label, meta: `${state.clip}${state.once ? ', once' : ''} · ${state.caption.join(' · ')}`, state };
    }),
  },
  { title: 'State clips', note: 'The clips the states play, one at a time.', items: STATE_CLIPS.map(clipItem) },
  {
    title: 'Hold loops',
    note: 'What Alert and Sad hand over to once they finish.',
    items: STATE_CLIPS.map(holdClipFor).filter((c): c is string => c !== null).map(clipItem),
  },
  { title: 'Emotes', note: 'One-shots the cat plays by himself every 3 to 5 minutes while idle or working.', items: EMOTES.map(clipItem) },
  { title: 'Meal', note: 'Give a treat plays Eat, then Happy (the button under the cat does the real thing).', items: FEED_SEQUENCE.filter(c => !(STATE_CLIPS as readonly string[]).includes(c)).map(clipItem) },
  { title: 'In the model, not used yet', note: 'Clips in cat.glb that nothing plays yet.', items: MODEL_CLIPS.filter(c => !USED.has(c)).map(clipItem) },
  {
    title: 'Blinks',
    note: 'The blink overlay on top of the current clip. It waits while the lids are low, and never plays over clips that do their own eye work.',
    items: [
      { kind: 'blink', id: 'blink-single', label: 'Blink', meta: 'Blink, 0.3 s', double: false },
      { kind: 'blink', id: 'blink-double', label: 'Double blink', meta: 'about one blink in six', double: true },
    ],
  },
  { title: 'Transitions', note: 'Clips one after another, to see each kind of crossfade.', items: SEQUENCES },
];

export const ALL_ITEMS: CatTestItem[] = CATALOG.flatMap(g => g.items);

/** Every clip the page has a button for (catTest.test.ts: all of the model's but Blink, which is an overlay). */
export const clipsWithButtons = (): string[] =>
  [...new Set(ALL_ITEMS.flatMap(i => (i.kind === 'clip' ? [i.clip] : [])))].sort();

// ---- Playback settings ----

/** Speeds the page offers (1 is normal; 0 pauses). */
export const SPEEDS = [1, 0.5, 0.25, 0.1, 0] as const;
export const speedLabel = (s: number): string => (s === 0 ? 'Pause' : s === 1 ? '1×' : `${s}×`);

/** How long a transition step waits at this speed, or null when paused (it waits until the speed changes). */
export const stepDelay = (ms: number, speed: number): number | null => (speed <= 0 ? null : ms / speed);

export const SIZE_MIN = 96;
export const SIZE_MAX = 640;
export const SIZE_DEFAULT = 200;
export const clampSize = (px: number): number => Math.round(Math.min(Math.max(Number.isFinite(px) ? px : SIZE_DEFAULT, SIZE_MIN), SIZE_MAX));

// ---- Notes ----

export const NOTES_KEY = 'switchboard.catTest.notes';
/** The note that is about the cat in general rather than one button. */
export const GENERAL = 'general';
/** The note on the cat's automatic behaviour (the app's own, on its real tasks). */
export const LIVE = 'live';

export type Notes = Readonly<Record<string, string>>;

export function parseNotes(json: string | null): Notes {
  try {
    const v: unknown = JSON.parse(json ?? '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].trim() !== ''));
  } catch {
    return {};
  }
}

/** The notes with one changed; an empty note is dropped. */
export function withNote(notes: Notes, id: string, text: string): Notes {
  const next = { ...notes };
  if (text.trim() === '') delete next[id];
  else next[id] = text;
  return next;
}

/** All notes as plain text to paste back to Claude: the general note, then each button's in the page's order. */
export function notesText(notes: Notes, build: string | null): string {
  const lines = [`Cat test notes${build ? ` (build ${build})` : ''}`];
  const general = notes[GENERAL]?.trim();
  if (general) lines.push('', `General: ${general}`);
  const live = notes[LIVE]?.trim();
  if (live) lines.push('', `Automatic: ${live}`);
  for (const g of CATALOG) {
    const noted = g.items.filter(i => notes[i.id]?.trim());
    if (!noted.length) continue;
    lines.push('', `${g.title}:`);
    for (const i of noted) lines.push(`- ${i.label}: ${notes[i.id].trim()}`);
  }
  const known = new Set([GENERAL, LIVE, ...ALL_ITEMS.map(i => i.id)]);
  const other = Object.keys(notes).filter(k => !known.has(k) && notes[k].trim());
  for (const k of other) lines.push(`- ${k}: ${notes[k].trim()}`);
  return lines.length === 1 ? `${lines[0]}\n\n(no notes)` : lines.join('\n');
}
