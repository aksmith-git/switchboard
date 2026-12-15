import type { ReactNode } from 'react';
import type { MachineState, SubagentStatus } from '@switchboard/protocol';
import { machineGlyph, runningGlyph, taskGlyph, type ShownState, type TaskGlyph, type TaskGlyphKind } from '../glyphs.ts';
import { runningLabel, subagentGlyph } from '../subagents.ts';

// The state glyphs of HANDOFF-B §5, as the design draws them (13 px, a 16-unit grid). Colours come from the tone
// classes in shell.css (glyph-<tone>, text-<tone>).

const SHAPES: Record<Exclude<TaskGlyphKind, 'dot' | 'ring' | 'spin'>, ReactNode> = {
  pause: <path d="M6 4v8M10 4v8" />,
  check: <path d="M3.2 8.6 6.4 11.6 12.8 4.6" />,
  moon: <path d="M12.8 10.2A5.3 5.3 0 0 1 5.8 3.2a5.3 5.3 0 1 0 7 7z" />,
  square: <rect x="4.5" y="4.5" width="7" height="7" rx="1" fill="currentColor" stroke="none" />,
  ban: <><circle cx="8" cy="8" r="5.8" /><path d="M3.9 12.1l8.2-8.2" /></>,
  x: <path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6" />,
  clock: <><circle cx="8" cy="8" r="5.8" /><path d="M8 5v3.2l2 1.3" /></>,
};

/**
 * A task state's glyph, with its label for screen readers unless `labelled` (the label is shown beside it). Pass a task's
 * shownState (subagents.ts) so background subagents still at work show the spinner.
 */
export function StateGlyph({ state, labelled = false }: { state: ShownState; labelled?: boolean }) {
  return <Glyph g={taskGlyph(state)} state={state} labelled={labelled} />;
}

/** The glyph beside a running count: the spinner only while the count is above 0 (runningGlyph). */
export function RunningGlyph({ count, labelled = false }: { count: number; labelled?: boolean }) {
  return <Glyph g={runningGlyph(count)} state={count > 0 ? 'working' : 'none'} labelled={labelled} />;
}

/** A subagent's status glyph (subagents.ts): the spinner while it runs, then a check, a cross or a square. */
export function SubagentGlyph({ status }: { status: SubagentStatus }) {
  return <Glyph g={subagentGlyph(status)} state={status} labelled={false} />;
}

/** The count of a task's running subagents on its row (tree, router task list); nothing when none run. */
export function SubagentBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="agents-badge" role="img" aria-label={runningLabel(count)} title={runningLabel(count)}>
      <Glyph g={subagentGlyph('running')} state="running" labelled /><span className="agents-badge-count">{count}</span>
    </span>
  );
}

function Glyph({ g, state, labelled }: { g: TaskGlyph; state: string; labelled: boolean }) {
  const a11y = labelled ? { 'aria-hidden': true as const } : { role: 'img', 'aria-label': g.label };
  if (g.glyph === 'dot' || g.glyph === 'ring') {
    return <span className={`glyph glyph-${g.glyph} glyph-${g.tone}`} data-state={state} {...a11y}><span /></span>;
  }
  if (g.glyph === 'spin') {
    return (
      <svg className={`glyph glyph-spin glyph-${g.tone}`} data-state={state} width="13" height="13" viewBox="0 0 16 16" fill="none" {...a11y}>
        <circle cx="8" cy="8" r="5.5" className="glyph-track" strokeWidth="1.6" />
        <path d="M8 2.5A5.5 5.5 0 0 1 13.5 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg className={`glyph glyph-${g.tone}`} data-state={state} width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" {...a11y}>
      {SHAPES[g.glyph]}
    </svg>
  );
}

/** Glyph and label, 13 px (the breadcrumb's state, the status of a task). */
export function StateLabel({ state }: { state: ShownState }) {
  const g = taskGlyph(state);
  return <span className={`state-label text-${g.text}`}><StateGlyph state={state} labelled />{g.label}</span>;
}

/** A machine's dot or ring. */
export function MachineGlyph({ state, online = true }: { state: MachineState; online?: boolean }) {
  const g = machineGlyph(state, online);
  return <span className={`mglyph mglyph-${g.shape} glyph-${g.tone}`} aria-hidden="true" />;
}
