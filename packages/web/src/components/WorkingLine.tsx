import type { WorkingStep } from '../tools.ts';

/** The working line (HANDOFF-B: spinner + present-tense step), under a task's or the router's transcript. */
export function WorkingLine({ step }: { step: WorkingStep }) {
  return (
    <div className="working-line" role="status" data-key="working">
      <span className="spinner" aria-hidden="true" />
      <span className="working-text">{step.verb}{step.arg && <> <span className="mono">{step.arg}</span></>}…</span>
    </div>
  );
}
