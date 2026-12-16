import { useSyncExternalStore } from 'react';
import type { AiChoice } from './composer.ts';

// The AI that runs tasks started from a thread's Router composer: Claude unless GPT is picked in the composer's model
// pill. Kept per thread for this page only: a new page load is Claude again.

let choices: Readonly<Record<string, AiChoice>> = {};
const listeners = new Set<() => void>();

export function setAiChoice(threadId: string, ai: AiChoice): void {
  if ((choices[threadId] ?? 'claude') === ai) return;
  choices = { ...choices, [threadId]: ai };
  for (const l of listeners) l();
}

export const aiChoice = (threadId: string): AiChoice => choices[threadId] ?? 'claude';

export function useAiChoice(threadId: string | null): AiChoice {
  return useSyncExternalStore(l => { listeners.add(l); return () => listeners.delete(l); }, () => (threadId ? aiChoice(threadId) : 'claude'));
}
