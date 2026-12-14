import type { ClaudeDefaults, Effort, MachineDefaults, Settings } from '@switchboard/protocol';
import { modelName } from './modelEffort.ts';

// Per-machine default model and effort for new tasks (Settings → Defaults). Pure (machineDefaults.test.ts).

/** The pattern the task API takes for a model: an alias or a full model name (the protocol's ModelAlias). */
export const MODEL_NAME = /^[a-z0-9][a-z0-9.\-[\]]{0,39}$/;

export const validModelName = (v: string): boolean => MODEL_NAME.test(v);

export const machineDefaultsOf = (settings: Settings | null, machine: string): MachineDefaults =>
  settings?.machineDefaults?.[machine] ?? { model: null, effort: null };

/**
 * What a new task on `machine` gets when nothing more specific is chosen, in words: where each value comes from, down to
 * Claude's own default on that machine (its settings file, when the runner reports it).
 */
export function inEffect(settings: Settings | null, machine: string, claude: ClaudeDefaults | null | undefined): string {
  const own = machineDefaultsOf(settings, machine);
  const part = (mine: string | null, shared: string | null, theirs: string | null | undefined, show: (v: string) => string): string => {
    if (mine) return `${show(mine)} (set for this machine)`;
    if (shared) return `${show(shared)} (the all-machines default)`;
    if (theirs) return `${show(theirs)} (Claude's own default here)`;
    return claude ? "Claude's own default (the account's)" : "Claude's own default (not reported; update this machine's runner)";
  };
  const model = part(own.model, settings?.taskModel ?? null, claude?.model, modelName);
  const effort = part(own.effort, settings?.taskEffort ?? null, claude?.effort, v => v as Effort);
  return `Model: ${model}. Effort: ${effort}.`;
}
