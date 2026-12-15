import type { MachineState, TaskState } from '@switchboard/protocol';

// What each task and machine state looks like (HANDOFF-B §5 "States"): the glyph, its colour and the label beside it.
// Tones name --sb-* colours (glyph-<tone> and text-<tone> in the CSS). Pure (glyphs.test.ts); StateGlyph and
// MachineGlyph draw them.

export type Tone = 'muted' | 'faint' | 'accent' | 'warn' | 'ok' | 'err';

export type TaskGlyphKind = 'ring' | 'pause' | 'spin' | 'dot' | 'check' | 'moon' | 'square' | 'ban' | 'x' | 'clock';

export interface TaskGlyph {
  glyph: TaskGlyphKind;
  /** The glyph's colour. A spinner's moving arc is this colour on a --sb-border-strong track. */
  tone: Tone;
  /** The colour of the label next to it. */
  text: Tone;
  label: string;
}

const TASK: Record<TaskState, TaskGlyph> = {
  queued: { glyph: 'ring', tone: 'faint', text: 'muted', label: 'Queued' },
  held: { glyph: 'pause', tone: 'faint', text: 'muted', label: 'Held' },
  starting: { glyph: 'spin', tone: 'muted', text: 'muted', label: 'Starting' },
  working: { glyph: 'spin', tone: 'accent', text: 'muted', label: 'Working' },
  waiting: { glyph: 'dot', tone: 'warn', text: 'warn', label: 'Needs you' },
  idle: { glyph: 'check', tone: 'ok', text: 'ok', label: 'Done' },
  asleep: { glyph: 'moon', tone: 'faint', text: 'muted', label: 'Asleep' },
  stopped: { glyph: 'square', tone: 'muted', text: 'muted', label: 'Stopped' },
  interrupted: { glyph: 'ban', tone: 'muted', text: 'muted', label: 'Interrupted' },
  failed: { glyph: 'x', tone: 'err', text: 'err', label: 'Failed' },
  paused: { glyph: 'pause', tone: 'warn', text: 'warn', label: 'Paused · limit' },
  expired: { glyph: 'clock', tone: 'faint', text: 'muted', label: 'Expired' },
};

/**
 * What a task row, tab or header shows: its state, or "subagents" while its turn is over (idle or interrupted) but
 * subagents it started in the background still run (subagents.ts shownState). Claude goes on when they finish, so it
 * spins like working, with its own label.
 */
export type ShownState = TaskState | 'subagents';

const SUBAGENTS: TaskGlyph = { glyph: 'spin', tone: 'accent', text: 'muted', label: 'Subagents running' };

export const taskGlyph = (s: ShownState): TaskGlyph => (s === 'subagents' ? SUBAGENTS : TASK[s]);

const NOTHING_RUNNING: TaskGlyph = { glyph: 'ring', tone: 'faint', text: 'muted', label: 'Nothing running' };

/**
 * The glyph beside a running count (the phone's overview strip, the status bar): the spinner only while something runs;
 * at 0 a still, faint ring, so nothing moves when nothing is happening.
 */
export const runningGlyph = (count: number): TaskGlyph => (count > 0 ? TASK.working : NOTHING_RUNNING);

export interface MachineGlyph {
  /** A filled dot or a hollow ring. */
  shape: 'dot' | 'ring';
  tone: Tone;
  label: string;
}

const MACHINE: Record<MachineState, MachineGlyph> = {
  online: { shape: 'dot', tone: 'ok', label: 'Online' },
  connecting: { shape: 'ring', tone: 'accent', label: 'Connecting' },
  offline: { shape: 'ring', tone: 'faint', label: 'Offline' },
  needs_login: { shape: 'dot', tone: 'warn', label: 'Needs login' },
  incompatible: { shape: 'ring', tone: 'err', label: 'Incompatible' },
  unauthorized: { shape: 'dot', tone: 'err', label: 'Unauthorized' },
};

/**
 * A machine's glyph. While the app itself is offline the coordinator's last word is stale, so every machine shows the
 * offline ring (the status bar also dims them).
 */
export function machineGlyph(s: MachineState, appOnline = true): MachineGlyph {
  return appOnline ? MACHINE[s] : { ...MACHINE.offline, label: `${MACHINE[s].label} (last known)` };
}
