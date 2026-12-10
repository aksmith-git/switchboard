import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/tokens.css';
import { companionState, type CompanionInputs, type CompanionState, type Mood } from './companionState.ts';
import { CompanionView } from './CompanionView.tsx';

// Dev-only preview (companion-preview.html): the cat at 72 and 120 px on the light and dark sidebar colours.
//   ?state=alert|failed|done|working|router|read|edit|idle|asleep  one row of the table (default: working)
//   ?clip=Smug                                                any clip in the model, looping
//   ?reduced=1                                                prefers-reduced-motion
//   ?cycle=1                                                  step through the rows every 6 s
// scripts/companion-shots.ts screenshots it.

const NOW = Date.now();
const base: CompanionInputs = { needs: 0, working: 0, routers: 0, turnDone: null, failed: null, currentTool: null, lastBusyAt: null, now: NOW };
const moment = { taskId: 't1', title: 'Run the test suite', at: NOW };

const ROWS: Record<string, CompanionInputs> = {
  alert: { ...base, needs: 3 },
  failed: { ...base, failed: { ...moment, title: 'Deploy check' } },
  done: { ...base, turnDone: moment },
  working: { ...base, working: 1 },
  router: { ...base, routers: 1 },
  read: { ...base, working: 2, currentTool: 'read' },
  edit: { ...base, working: 1, currentTool: 'edit' },
  idle: { ...base, lastBusyAt: NOW },
  asleep: base,
};
const ORDER = Object.keys(ROWS);

const q = new URLSearchParams(location.search);

function stateFor(row: string): CompanionState {
  const s = companionState(ROWS[row] ?? ROWS.working);
  const clip = q.get('clip');
  return clip ? { ...s, mood: 'working' as Mood, clip: clip as CompanionState['clip'], once: false } : s;
}

function Panel({ theme, state }: { theme: 'light' | 'dark'; state: CompanionState }) {
  const reduced = q.has('reduced') ? true : undefined;
  return (
    <div data-theme={theme} style={{ background: 'var(--sb-bg-side)', padding: 16, display: 'grid', gap: 16, width: 300 }}>
      <CompanionView size={72} state={state} reducedMotion={reduced} />
      <CompanionView size={120} state={state} reducedMotion={reduced} />
    </div>
  );
}

function Preview() {
  const [row, setRow] = useState(q.get('state') ?? 'working');
  useEffect(() => {
    if (!q.has('cycle')) return;
    const t = setInterval(() => setRow(r => ORDER[(ORDER.indexOf(r) + 1) % ORDER.length]), 6_000);
    return () => clearInterval(t);
  }, []);
  const state = stateFor(row);
  return (
    <div id="preview" style={{ display: 'inline-flex', fontFamily: 'var(--sb-font-ui)' }}>
      <Panel theme="light" state={state} />
      <Panel theme="dark" state={state} />
    </div>
  );
}

document.body.style.margin = '0';
createRoot(document.getElementById('root')!).render(<StrictMode><Preview /></StrictMode>);
