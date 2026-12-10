import type { Effort } from '@switchboard/protocol';

// The composer's model and effort pill (plan 7 P2), VS Code style: "Sonnet · high ⌄". In a task tab it shows the
// task's own model and effort; in the Router tab, the thread's defaults for new tasks, falling back visibly to the
// Settings defaults ("Default (Sonnet)"). Pure (modelEffort.test.ts); ModelPill draws it.

export const MODELS = [
  { id: 'fable', label: 'Fable' },
  { id: 'opus', label: 'Opus' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'haiku', label: 'Haiku' },
] as const;

/** Claude Code's --effort levels, lowest first (the protocol's EffortSchema, without zod in the web bundle). */
export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export const isEffort = (v: unknown): v is Effort => typeof v === 'string' && (EFFORTS as readonly string[]).includes(v);

/**
 * A model's display name: the alias's name ("sonnet" → "Sonnet"), the family of a full name that contains one
 * ("claude-opus-4-5" → "Opus"), or the name as given.
 */
export function modelName(model: string): string {
  const lower = model.toLowerCase();
  const exact = MODELS.find(m => m.id === lower);
  if (exact) return exact.label;
  const family = MODELS.find(m => lower.includes(m.id));
  return family ? family.label : model;
}

export interface ModelEffort { model: string | null; effort: Effort | null }

export interface PillLabels {
  /** Wide composers: "Sonnet · high", "Default (Sonnet) · high", "Default". */
  full: string;
  /** Mid-width: the values in force without the "Default ( )" wrapper: "Sonnet · high". */
  medium: string;
  /** The narrowest: the model's initial letter: "S · high", or "Default". */
  short: string;
  /** The tooltip and accessible name: every part spelled out, with where an inherited value comes from. */
  title: string;
}

/**
 * The pill's text for a task (own values, no fallback: null is Claude's default) or for the Router tab (the thread's
 * defaults, with the Settings defaults as the fallback).
 */
export function pillLabels(own: ModelEffort, fallback: ModelEffort | null = null, subject = 'Model and effort'): PillLabels {
  const model = own.model ?? fallback?.model ?? null;
  const effort = own.effort ?? fallback?.effort ?? null;
  const inheritedModel = !own.model && !!fallback?.model;
  const inheritedEffort = !own.effort && !!fallback?.effort;

  let full: string;
  if (!own.model && !own.effort) {
    const inherited = [fallback?.model ? modelName(fallback.model) : null, fallback?.effort ?? null].filter(Boolean);
    full = inherited.length ? `Default (${inherited.join(' · ')})` : 'Default';
  } else {
    const m = own.model ? modelName(own.model) : inheritedModel ? `Default (${modelName(fallback!.model!)})` : 'Default';
    full = effort ? `${m} · ${effort}` : m;
  }
  const mName = model ? modelName(model) : 'Default';
  const medium = effort ? `${mName} · ${effort}` : mName;
  const short = model ? (effort ? `${mName[0].toUpperCase()} · ${effort}` : mName) : effort ? `Default · ${effort}` : 'Default';

  const from = fallback ? ' (from Settings)' : '';
  const titleModel = model ? `${modelName(model)}${inheritedModel ? from : ''}` : "Claude's default";
  const titleEffort = effort ? `${effort}${inheritedEffort ? from : ''}` : 'default';
  return { full, medium, short, title: `${subject}: ${titleModel}, effort ${titleEffort}` };
}

/** The menu's Default option: "Default", or "Default (Sonnet)" where a fallback applies. */
export function defaultOptionLabel(fallback: string | null, kind: 'model' | 'effort'): string {
  if (!fallback) return 'Default';
  return `Default (${kind === 'model' ? modelName(fallback) : fallback})`;
}

/** The model choices for the menu: Default and the four aliases, plus the current value when it is a full name. */
export function modelChoices(current: string | null): { id: string | null; label: string }[] {
  const list: { id: string | null; label: string }[] = [{ id: null, label: 'Default' }, ...MODELS.map(m => ({ id: m.id, label: m.label }))];
  if (current && !MODELS.some(m => m.id === current.toLowerCase())) list.push({ id: current, label: current });
  return list;
}

/** Whether a choice is the current value (aliases compare without case). */
export const sameModel = (a: string | null, b: string | null): boolean => (a === null || b === null ? a === b : a.toLowerCase() === b.toLowerCase());
