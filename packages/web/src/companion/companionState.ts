import type { TaskInfo, TaskState, ThreadInfo } from '@switchboard/protocol';
import type { AppState } from '../store.ts';
import { needsTotal } from '../tree.ts';
import { shownState } from '../subagents.ts';

// What the companion cat does (HANDOFF-B §6, plan 6 D12). Pure, tested in companionState.test.ts; the view
// (CompanionView.tsx) plays what this decides. Nothing here imports three.js, so the main bundle can carry it.
//
// The priority table, highest first:
//   1. anything needs the user    Alert           "Ears up" · "N things need you"
//   2. a fresh failure (once)     Sad             "Task failed" · task title
//      a turn just finished       Happy (~4 s)    "Turn done" · task title
//   3. a task working / starting  Think, Read or Draft   "Thinking along" · "N tasks working"
//      (a task whose turn ended counts while its background subagents still run: Think)
//      (or only a router)         Think                  "Thinking along" · "Router working"
//   4. nothing running            Idle for a while after work (blinking), then Sleep   "Asleep" · "Nothing running"
// A failure and a finished turn share the second row: the more recent one shows.

/** Clips the state table plays (names in public/companion/cat.glb). */
export type StateClip = 'Alert' | 'Sad' | 'Happy' | 'Think' | 'Read' | 'Draft' | 'Idle' | 'Sleep';
export const STATE_CLIPS: readonly StateClip[] = ['Alert', 'Sad', 'Happy', 'Think', 'Read', 'Draft', 'Idle', 'Sleep'];

/**
 * One-shot reactions Switchboard's cat plays by himself now and then, with how often each comes up. Grumpy (arms
 * folded, an angry slant to the lids) joins Smug's half-lidded look as the unimpressed ones.
 */
export const EMOTES = ['Smug', 'EyeRoll', 'Grumpy', 'Yawn', 'Grin', 'Wink', 'Blep'] as const;
export type Emote = (typeof EMOTES)[number];
const EMOTE_WEIGHTS: Record<Emote, number> = { Smug: 3, EyeRoll: 3, Grumpy: 2, Yawn: 2, Grin: 3, Wink: 1, Blep: 1 };

/** "Give a treat" plays these once each, in order. */
export const FEED_SEQUENCE = ['Eat', 'Happy'] as const;

export type CompanionClip = StateClip | Emote | (typeof FEED_SEQUENCE)[number];

/** Which row of the table is showing: data-companion-state on the view. */
export type Mood = 'alert' | 'failed' | 'done' | 'working' | 'idle' | 'asleep';

export interface CompanionState {
  mood: Mood;
  clip: StateClip;
  /** Played once and held on its last frame (or its Hold loop), rather than looped. */
  once: boolean;
  caption: [string, string];
}

export interface TaskMoment { taskId: string; title: string; at: number }
export type ToolKind = 'read' | 'edit';

export interface CompanionInputs {
  /** Open approvals: the status bar's bell count. */
  needs: number;
  /** Tasks working or starting. */
  working: number;
  /** Threads whose router is working or starting. */
  routers: number;
  /** The latest task whose turn finished (working → idle). */
  turnDone: TaskMoment | null;
  /** The latest task that failed. */
  failed: TaskMoment | null;
  /** What the most recently active working task is doing, when it reads or edits. */
  currentTool: ToolKind | null;
  /** When a task was last seen busy, or null if none has been since the app opened. */
  lastBusyAt: number | null;
  now: number;
}

/** How long Happy shows after a turn finishes. */
export const HAPPY_MS = 4_000;
/** How long a failure keeps Sad up (it plays once, then holds). */
export const SAD_MS = 6_000;
/** Awake and blinking for this long after the last work, then asleep. */
export const IDLE_BEFORE_SLEEP_MS = 90_000;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const fresh = (m: TaskMoment | null, now: number, ms: number): m is TaskMoment => m !== null && now - m.at >= 0 && now - m.at < ms;

/** The table. */
export function companionState(i: CompanionInputs): CompanionState {
  if (i.needs > 0) {
    return { mood: 'alert', clip: 'Alert', once: true, caption: ['Ears up', `${plural(i.needs, 'thing needs', 'things need')} you`] };
  }
  const failed = fresh(i.failed, i.now, SAD_MS) ? i.failed : null;
  const done = fresh(i.turnDone, i.now, HAPPY_MS) ? i.turnDone : null;
  if (failed && (!done || failed.at >= done.at)) {
    return { mood: 'failed', clip: 'Sad', once: true, caption: ['Task failed', failed.title] };
  }
  if (done) return { mood: 'done', clip: 'Happy', once: true, caption: ['Turn done', done.title] };
  if (i.working > 0) {
    const clip = i.currentTool === 'read' ? 'Read' : i.currentTool === 'edit' ? 'Draft' : 'Think';
    return { mood: 'working', clip, once: false, caption: ['Thinking along', plural(i.working, 'task working', 'tasks working')] };
  }
  if (i.routers > 0) {
    const what = i.routers === 1 ? 'Router working' : `${i.routers} routers working`;
    return { mood: 'working', clip: 'Think', once: false, caption: ['Thinking along', what] };
  }
  if (i.lastBusyAt !== null && i.now - i.lastBusyAt < IDLE_BEFORE_SLEEP_MS) {
    return { mood: 'idle', clip: 'Idle', once: false, caption: ['Resting', 'Nothing running'] };
  }
  return { mood: 'asleep', clip: 'Sleep', once: false, caption: ['Asleep', 'Nothing running'] };
}

/** When the table's answer next changes with time alone (Happy or Sad running out, dozing off), or null. */
export function nextChangeAt(i: CompanionInputs): number | null {
  const times = [
    i.turnDone && i.turnDone.at + HAPPY_MS,
    i.failed && i.failed.at + SAD_MS,
    i.lastBusyAt !== null && i.working === 0 && i.routers === 0 ? i.lastBusyAt + IDLE_BEFORE_SLEEP_MS : null,
  ].filter((t): t is number => typeof t === 'number' && t > i.now);
  return times.length ? Math.min(...times) : null;
}

// ---- Reading the app's state ----

const BUSY: ReadonlySet<TaskState> = new Set(['starting', 'working', 'waiting']);
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'NotebookRead']);
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

/** The tool kind of a task's lastAction ("Read: src/x.ts", "Edit: …"), when it reads or edits. */
export function toolKind(lastAction: string | null): ToolKind | null {
  if (!lastAction) return null;
  const name = lastAction.split(':', 1)[0].trim();
  if (READ_TOOLS.has(name)) return 'read';
  if (EDIT_TOOLS.has(name)) return 'edit';
  return null;
}

const routerBusy = (t: ThreadInfo): boolean => t.routerState === 'working' || t.routerState === 'starting';

/** The store slices the cat reads. */
export type CompanionSource = Pick<AppState, 'tasks' | 'approvals' | 'threads'>;

/**
 * The little the cat remembers between store updates: each task's last state, so a task going from busy to idle
 * reads as a finished turn and one going to failed as a failure, and whether a router was busy. Tasks seen for the
 * first time never count (the app opening on old finished tasks is not news).
 */
export interface CompanionMemory {
  states: Readonly<Record<string, TaskState>>;
  routersBusy: boolean;
  turnDone: TaskMoment | null;
  failed: TaskMoment | null;
  lastBusyAt: number | null;
}

export const initialMemory: CompanionMemory = { states: {}, routersBusy: false, turnDone: null, failed: null, lastBusyAt: null };

/** The memory after the store's tasks or threads changed. Returns the same object when nothing it tracks changed. */
export function remember(m: CompanionMemory, s: Pick<AppState, 'tasks' | 'threads'>, now: number): CompanionMemory {
  let turnDone = m.turnDone;
  let failed = m.failed;
  const routersBusy = s.threads.some(routerBusy);
  let busy = routersBusy || m.routersBusy;
  let changed = routersBusy !== m.routersBusy || Object.keys(m.states).length !== Object.keys(s.tasks).length;
  const states: Record<string, TaskState> = {};
  for (const t of Object.values(s.tasks)) {
    states[t.id] = t.state;
    const prev = m.states[t.id];
    if (prev !== t.state) changed = true;
    const agents = shownState(t) === 'subagents';
    if (BUSY.has(t.state) || agents || (prev !== undefined && BUSY.has(prev))) busy = true;
    if (prev === undefined || prev === t.state) continue;
    // A turn that ends with background subagents still at work is not done: Claude goes on when they finish.
    if (t.state === 'idle' && BUSY.has(prev) && !agents) turnDone = { taskId: t.id, title: t.title, at: now };
    if (t.state === 'failed') failed = { taskId: t.id, title: t.title, at: now };
  }
  if (!changed && !busy) return m;
  return { states: changed ? states : m.states, routersBusy, turnDone, failed, lastBusyAt: busy ? now : m.lastBusyAt };
}

/** The table's inputs from the web store's state (tasks, approvals, threads' routers) and the cat's memory. */
export function deriveCompanionInputs(s: CompanionSource, m: CompanionMemory, now: number): CompanionInputs {
  let working = 0;
  let latest: TaskInfo | null = null;
  for (const t of Object.values(s.tasks)) {
    if (t.state !== 'working' && t.state !== 'starting') {
      // Its turn is over but its background subagents run: working, though its last tool says nothing about now.
      if (shownState(t) === 'subagents') working++;
      continue;
    }
    working++;
    if (!latest || t.updatedAt > latest.updatedAt) latest = t;
  }
  const routers = s.threads.filter(routerBusy).length;
  return {
    needs: needsTotal(s.approvals),
    working,
    routers,
    turnDone: m.turnDone,
    failed: m.failed,
    currentTool: latest ? toolKind(latest.lastAction) : null,
    lastBusyAt: working > 0 || routers > 0 ? now : m.lastBusyAt,
    now,
  };
}

// ---- Motion: blinks, crossfades, idle drift, emotes, still poses ----

/**
 * Next blink delay in ms; `r` is a 0..1 random number. 1.8 to 6.5 s, most of them short (about 3.4 s on average) with
 * the odd long stare, as real blinks come, rather than evenly spread like a metronome.
 */
export function nextBlinkMs(r: number): number {
  const x = Math.min(Math.max(r, 0), 1);
  return Math.round(1_800 + x * x * 4_700);
}

/** About one blink in six is a double blink, the second this long after the first starts (Blink is 0.3 s). */
export const DOUBLE_BLINK_CHANCE = 0.16;
export const DOUBLE_BLINK_GAP_MS = 380;
/** A blink this long after the clip changes, so a change of mood reads as a glance (and hides the crossfade). */
export const CHANGE_BLINK_MS = 140;

/** The next blink: how long to wait, and whether it comes as a pair. `r1` and `r2` are 0..1 random numbers. */
export function planBlink(r1: number, r2: number): { delayMs: number; double: boolean } {
  return { delayMs: nextBlinkMs(r1), double: r2 < DOUBLE_BLINK_CHANCE };
}

/**
 * Clips that do their own eye work, so the Blink overlay stays off them: Sleep (shut), EyeRoll (the eyes travel up),
 * Wink, Yawn, Blep and Laugh (squeezed shut).
 */
const NO_BLINK: ReadonlySet<string> = new Set(['Sleep', 'EyeRoll', 'Wink', 'Yawn', 'Blep', 'Laugh']);
export const blinksAllowed = (clip: string): boolean => !NO_BLINK.has(clip);

// The lids (LidExpr in the model) are one sheet per eye that wipes down through morph targets: L1..L8 are straight
// levels (L8 shut), angry1..4 and sad1..4 are slanted ones, and a clip shares one strength between the three. Their
// slant is the cat's expression and is never flattened here. The Blink overlay is a second, straight lid (LidBlink) that
// jumps in at BLINK_ENTRY_LEVEL, closes, and jumps out from there again. Over a lid whose edge already sits lower than
// that, anywhere along the eye (half shut, or a steep sad or angry slant), the blink's straight edge would show as a
// second line sliding across it. So a blink waits for the lid to be higher than BLINK_MAX_LID.
const LID_LEVELS = 8;
const SLANT_LEVELS = 4;
/** Where a slanted lid's edge sits at full strength, from the inner corner (u = 0) to the outer one (u = 1). */
const SLANTS = { angry: [0.62, 0.18], sad: [0.16, 0.6] } as const;
export const BLINK_ENTRY_LEVEL = 0.7;
export const BLINK_MAX_LID = 0.64;
/** How soon to look again when a blink had to wait for the lids. */
export const BLINK_RETRY_MS = 450;

/**
 * How far down the expression lids reach, 0 (wide open) to 1 (shut), at their lowest point on either eye. `weights` is
 * the lid mesh's morph influences, `index` its target names (three.js's morphTargetDictionary).
 */
export function lowestLidEdge(weights: ArrayLike<number>, index: Readonly<Record<string, number>>): number {
  const w = (name: string) => { const i = index[name]; return i === undefined ? 0 : weights[i] ?? 0; };
  let lowest = 0;
  for (const side of ['L', 'R']) {
    for (const u of [0, 1]) {
      let edge = 0;
      for (let k = 1; k <= LID_LEVELS; k++) edge += w(`${side}${k}`) * k / LID_LEVELS;
      for (const [kind, [inner, outer]] of Object.entries(SLANTS)) {
        const at = inner + (outer - inner) * u;
        for (let k = 1; k <= SLANT_LEVELS; k++) edge += w(`${kind}${side}${k}`) * k / SLANT_LEVELS * at;
      }
      lowest = Math.max(lowest, edge);
    }
  }
  return lowest;
}

/** Whether a blink can play over lids reaching down to `lowestEdge` without its edge showing across them. */
export const blinkFits = (lowestEdge: number): boolean => lowestEdge <= BLINK_MAX_LID;

/** Ease-in-out (sine) for crossfade weights: no jolt as a clip starts to fade, none as it settles. */
export function easeInOut(t: number): number {
  const x = Math.min(Math.max(t, 0), 1);
  return 0.5 - 0.5 * Math.cos(Math.PI * x);
}

/** Crossfade lengths in seconds, one table so every change of state moves at the same pace. */
export const FADES = {
  /** Most changes: one mood to the next. */
  normal: 0.45,
  /** Into a startle (Alert, Shock): ears up at once. */
  startle: 0.2,
  /** In and out of a one-shot (an emote, the meal). */
  oneShot: 0.35,
  /** A once-clip handing over to its Hold loop (the poses match, so this only smooths the seam). */
  hold: 0.3,
  /** Dozing off. */
  toSleep: 0.9,
  /** Waking up. */
  fromSleep: 0.6,
} as const;

const STARTLES: ReadonlySet<string> = new Set(['Alert', 'Shock']);
const ONE_SHOTS: ReadonlySet<string> = new Set<string>([...EMOTES, ...FEED_SEQUENCE]);

/** How long the crossfade from `from` (null: nothing yet, the first pose shows at once) to `to` takes, in seconds. */
export function fadeSeconds(from: string | null, to: string): number {
  if (from === null) return 0;
  if (from === to) return 0;
  if (holdClipFor(from) === to) return FADES.hold;
  if (STARTLES.has(to)) return FADES.startle;
  if (to === 'Sleep') return FADES.toSleep;
  if (from === 'Sleep') return FADES.fromSleep;
  if (ONE_SHOTS.has(from) || ONE_SHOTS.has(to)) return FADES.oneShot;
  return FADES.normal;
}

/**
 * A slow, small drift of the head (pitch, yaw, roll in radians) at `t` seconds, laid over every clip through the
 * head_add bone that only overlays key. Sums of slow sines with periods that never line up, so it never repeats in a
 * way the eye catches. At most about 1.6 degrees.
 */
export function headDrift(t: number): [number, number, number] {
  const deg = Math.PI / 180;
  const s = (period: number, phase: number) => Math.sin((2 * Math.PI * t) / period + phase);
  return [
    deg * (0.65 * s(9.7, 0.4) + 0.35 * s(4.3, 1.9)),
    deg * (1.0 * s(13.1, 2.2) + 0.6 * s(6.1, 0.3)),
    deg * (0.7 * s(11.3, 4.1) + 0.3 * s(5.3, 2.7)),
  ];
}

/** How much of headDrift a clip gets: a little while asleep or ears up (they hold still on purpose), else all of it. */
export function driftAmount(clip: string): number {
  if (clip === 'Sleep') return 0.35;
  if (clip === 'Alert' || clip === 'AlertHold' || clip === 'Shock') return 0.3;
  return 1;
}

/** At most one emote this often. */
export const EMOTE_GAP_MS = 3 * 60_000;
/** Plus up to this much, so they don't come like clockwork. */
export const EMOTE_JITTER_MS = 2 * 60_000;

/** Emotes only cut into the calm rows: never over an alert, a reaction to a turn, or sleep. */
export const emotesAllowed = (mood: Mood): boolean => mood === 'idle' || mood === 'working';

/** Which emote, from a 0..1 random number, weighted. */
export function pickEmote(r: number): Emote {
  const total = EMOTES.reduce((n, e) => n + EMOTE_WEIGHTS[e], 0);
  let x = Math.min(Math.max(r, 0), 0.999999) * total;
  for (const e of EMOTES) {
    if (x < EMOTE_WEIGHTS[e]) return e;
    x -= EMOTE_WEIGHTS[e];
  }
  return EMOTES[0];
}

/**
 * The next emote and how long to wait for it, given when the last one played (or when the cat appeared). Never
 * sooner than EMOTE_GAP_MS after the last one.
 */
export function planEmote(lastEmoteAt: number, now: number, random: () => number): { emote: Emote; delayMs: number } {
  const delayMs = Math.max(0, lastEmoteAt + EMOTE_GAP_MS - now) + random() * EMOTE_JITTER_MS;
  return { emote: pickEmote(random()), delayMs };
}

/** Once-clips that have a looping follow-on in the model, so the held pose stays alive. */
const HOLDS: Partial<Record<CompanionClip, string>> = { Alert: 'AlertHold', Sad: 'SadHold' };
export const holdClipFor = (clip: string): string | null => HOLDS[clip as CompanionClip] ?? null;

/** Clips whose still pose sits part-way through, as a fraction of their length (Eat: the plate is up). */
const STILL_AT: Partial<Record<CompanionClip, number>> = { Eat: 0.45 };

/**
 * The time of the still pose for a clip under prefers-reduced-motion: STILL_AT when set, else a once-clip's last
 * frame (the pose it holds), else a loop's first frame.
 */
export function stillTime(clip: string, once: boolean, duration: number): number {
  const at = STILL_AT[clip as CompanionClip];
  if (at !== undefined) return at * duration;
  return once ? duration : 0;
}
