import { useEffect, useState } from 'react';
import { useApp, useServices } from '../app.ts';
import {
  companionState, deriveCompanionInputs, initialMemory, nextChangeAt, remember, type CompanionMemory,
} from './companionState.ts';
import { CompanionView, type CompanionViewProps } from './CompanionView.tsx';

// The companion cat for the shell: Desktop's COMPANION sidebar view (72 px) and Wide's empty task group (120 px),
// never Compact or Medium (plan 6 D12). Mount it only there: three.js and the model load the first time it renders.
//
//   import { LazyCompanion } from './companion/index.tsx';
//   <LazyCompanion size={COMPANION_VIEW_SIZE} />  // the sidebar view: large, scaling with the window height
//   <LazyCompanion size={200} />         // the empty task group on Wide

export { CompanionView, type CompanionViewProps } from './CompanionView.tsx';
export { companionState, type CompanionState, type Mood } from './companionState.ts';

/**
 * Reads the store, runs the state table and shows the cat. Light to import: the 3D (three.js, the model) is a lazy
 * chunk that loads when this first renders, with a placeholder of the same size meanwhile.
 */
export function LazyCompanion({ size, feedable = true, ...test }: { size: number | string; feedable?: boolean }
  & Pick<CompanionViewProps, 'timeScale' | 'replay' | 'blink' | 'reducedMotion'>) {
  const { store } = useServices();
  const tasks = useApp(s => s.tasks);
  const approvals = useApp(s => s.approvals);
  const threads = useApp(s => s.threads);

  // Every store update, not every render: a task can go working → idle between two renders.
  const [memory, setMemory] = useState<CompanionMemory>(() => remember(initialMemory, store.get(), Date.now()));
  useEffect(() => {
    let last = store.get();
    setMemory(m => remember(m, last, Date.now()));
    return store.subscribe(() => {
      const next = store.get();
      if (next.tasks === last.tasks && next.threads === last.threads) return;
      last = next;
      setMemory(m => remember(m, next, Date.now()));
    });
  }, [store]);

  // Re-render when the table changes by time alone (Happy runs out, he dozes off).
  const [, setTick] = useState(0);
  const now = Date.now();
  const inputs = deriveCompanionInputs({ tasks, approvals, threads }, memory, now);
  const next = nextChangeAt(inputs);
  useEffect(() => {
    if (next === null) return;
    const t = setTimeout(() => setTick(n => n + 1), Math.max(0, next - Date.now()) + 20);
    return () => clearTimeout(t);
  }, [next]);

  return <CompanionView size={size} state={companionState(inputs)} feedable={feedable} {...test} />;
}
