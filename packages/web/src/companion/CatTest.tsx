import { useEffect, useMemo, useState } from 'react';
import { copyText } from '../clipboard.ts';
import { Segmented, Switch } from '../components/pages/SettingsControls.tsx';
import { swVersion } from '../settingsData.ts';
import { applyTheme, readThemeChoice, resolveTheme, safeStorage } from '../theme.ts';
import {
  ALL_ITEMS, CATALOG, clampSize, GENERAL, LIVE, NOTES_KEY, notesText, parseNotes, SIZE_DEFAULT, SIZE_MAX, SIZE_MIN, SPEEDS,
  speedLabel, stepDelay, withNote, type CatTestItem, type Notes, type Step,
} from './catTest.ts';
import { DOUBLE_BLINK_GAP_MS, type CompanionState } from './companionState.ts';
import { CompanionView } from './CompanionView.tsx';
import { LazyCompanion } from './index.tsx';
import './catTest.css';

// The cat test page (/cat-test): the real companion cat, big, with a button for every state row, clip, blink and
// transition (catTest.ts), so the user can play each on their phone and note what they think. main.tsx renders it instead
// of the app shell on that address; it changes nothing about the cat anywhere else. "Automatic" is the cat exactly as
// the app runs him, on this app's real tasks.

type Mode =
  | { kind: 'live' }
  | { kind: 'mood'; item: Extract<CatTestItem, { kind: 'mood' }> }
  | { kind: 'clip'; item: Extract<CatTestItem, { kind: 'clip' }> }
  | { kind: 'sequence'; item: Extract<CatTestItem, { kind: 'sequence' }>; step: number };

type Play = 'loop' | 'hold';
type Theme = 'light' | 'dark';

const shownTheme = (): Theme =>
  resolveTheme(readThemeChoice(safeStorage()), !!window.matchMedia?.('(prefers-color-scheme: dark)').matches);

function saveNotes(notes: Notes): void {
  try { safeStorage()?.setItem(NOTES_KEY, JSON.stringify(notes)); } catch { /* storage full or blocked */ }
}


export default function CatTest() {
  const [mode, setMode] = useState<Mode>({ kind: 'live' });
  const [selected, setSelected] = useState<string>(LIVE);
  const [play, setPlay] = useState<Play>('loop');
  const [speed, setSpeed] = useState<number>(1);
  const [size, setSize] = useState(SIZE_DEFAULT);
  const [theme, setTheme] = useState<Theme>(shownTheme);
  const [still, setStill] = useState(false);
  const [pinned, setPinned] = useState(true);
  const [replay, setReplay] = useState(0);
  const [blink, setBlink] = useState(0);
  const [notes, setNotes] = useState<Notes>(() => parseNotes(safeStorage()?.getItem(NOTES_KEY) ?? null));
  const [build, setBuild] = useState<string | null>(null);
  const [copied, setCopied] = useState<'idle' | 'done' | 'failed'>('idle');

  useEffect(() => { document.title = 'Cat test · Switchboard'; }, []);
  useEffect(() => {
    let live = true;
    fetch('/sw.js', { cache: 'no-store' }).then(r => r.text()).then(t => { if (live) setBuild(swVersion(t)); }).catch(() => {});
    return () => { live = false; };
  }, []);
  // The background is the app's own light or dark theme, for this page only (the saved choice is left alone).
  useEffect(() => { applyTheme(theme); }, [theme]);

  // A transition steps on by time, slowed with the speed; paused, it waits.
  const seqStep: Step | null = mode.kind === 'sequence' ? mode.item.steps[mode.step] : null;
  useEffect(() => {
    if (mode.kind !== 'sequence' || !seqStep?.ms) return;
    const delay = stepDelay(seqStep.ms, speed);
    if (delay === null) return;
    const t = setTimeout(() => setMode(m => (m.kind === 'sequence' && m.item === mode.item ? { ...m, step: m.step + 1 } : m)), delay);
    return () => clearTimeout(t);
  }, [mode, seqStep, speed]);

  const blinkNow = (double: boolean) => {
    setBlink(n => n + 1);
    if (double) setTimeout(() => setBlink(n => n + 1), DOUBLE_BLINK_GAP_MS);
  };

  const pick = (item: CatTestItem) => {
    setSelected(item.id);
    setCopied('idle');
    if (item.kind === 'blink') { blinkNow(item.double); return; }
    setReplay(n => n + 1);
    if (item.kind === 'mood') setMode({ kind: 'mood', item });
    else if (item.kind === 'clip') setMode({ kind: 'clip', item });
    else setMode({ kind: 'sequence', item, step: 0 });
  };

  const reset = () => {
    setMode({ kind: 'live' });
    setSelected(LIVE);
    setSpeed(1);
    setStill(false);
    setReplay(n => n + 1);
  };

  // What the real CompanionView is given for a clip or a transition step: emotes off, so only that clip plays.
  const manual: CompanionState | null = useMemo(() => {
    if (mode.kind === 'clip') {
      return { mood: 'idle', clip: mode.item.clip as CompanionState['clip'], once: play === 'hold', caption: [mode.item.clip, play === 'hold' ? 'Once, then held' : 'Looping'] };
    }
    if (mode.kind === 'sequence' && seqStep) {
      return { mood: 'idle', clip: seqStep.clip as CompanionState['clip'], once: seqStep.once, caption: [seqStep.clip, `${mode.item.label} (${mode.step + 1}/${mode.item.steps.length})`] };
    }
    return null;
  }, [mode, seqStep, play]);

  const view = { size, timeScale: speed, replay, blink, reducedMotion: still || undefined };
  const cat = mode.kind === 'live'
    ? <LazyCompanion {...view} />
    : mode.kind === 'mood'
      ? <CompanionView {...view} state={mode.item.state} />
      : manual && <CompanionView {...view} state={manual} emotes={false} />;

  const playing = mode.kind === 'live' ? null : mode.item;
  const nowLabel = playing?.label ?? 'Automatic (this app’s real tasks)';
  const nowMeta = playing?.meta ?? 'What ships: states, emotes and blinks as the app plays them';
  const noteLabel = ALL_ITEMS.find(i => i.id === selected)?.label ?? 'Automatic';

  const setNote = (id: string, text: string) => {
    setCopied('idle');
    setNotes(n => { const next = withNote(n, id, text); saveNotes(next); return next; });
  };
  const allNotes = notesText(notes, build);
  const noteCount = Object.keys(notes).length;
  const copy = () => { copyText(allNotes).then(() => setCopied('done'), () => setCopied('failed')); };
  const clear = () => {
    if (!window.confirm('Clear every cat test note?')) return;
    setNotes({});
    saveNotes({});
  };

  return (
    <div className="cat-test">
      <header className="cat-test-head">
        <a href="/settings" className="cat-test-back">‹ Settings</a>
        <h1>Cat test</h1>
        <span className="cat-test-build mono">{build ?? ''}</span>
      </header>

      <section className={`cat-test-stage${pinned ? ' pinned' : ''}`} aria-label="The cat">
        <div className="cat-test-cat" data-cat-test-mode={mode.kind}>{cat}</div>
        <div className="cat-test-now">
          <div className="cat-test-now-label" data-cat-test-now>{nowLabel}</div>
          <div className="cat-test-now-meta">{nowMeta}</div>
        </div>
        <div className="cat-test-actions">
          <button type="button" className="btn btn-sm" onClick={() => { setReplay(n => n + 1); if (mode.kind === 'sequence') setMode({ ...mode, step: 0 }); }}>Replay</button>
          <button type="button" className="btn btn-sm" onClick={() => blinkNow(false)}>Blink</button>
          <button type="button" className="btn btn-sm btn-primary" onClick={reset}>Back to automatic</button>
        </div>
      </section>

      <section className="cat-test-controls" aria-label="Playback">
        <div className="cat-test-row">
          <span className="cat-test-key">Play</span>
          <Segmented label="Play" value={play} onChange={setPlay} options={[['loop', 'Loop'], ['hold', 'Once & hold']]} />
        </div>
        <div className="cat-test-row">
          <span className="cat-test-key">Speed</span>
          <Segmented label="Speed" value={speed} onChange={setSpeed} options={SPEEDS.map(s => [s, speedLabel(s)] as const)} />
        </div>
        <div className="cat-test-row">
          <label className="cat-test-key" htmlFor="cat-test-size">Size</label>
          <input id="cat-test-size" type="range" min={SIZE_MIN} max={SIZE_MAX} step={4} value={size}
            onChange={e => setSize(clampSize(Number(e.target.value)))} />
          <span className="cat-test-value mono">{size} px</span>
        </div>
        <div className="cat-test-row">
          <span className="cat-test-key">Background</span>
          <Segmented label="Background" value={theme} onChange={setTheme} options={[['light', 'Light'], ['dark', 'Dark']]} />
        </div>
        <div className="cat-test-row">
          <span className="cat-test-key">Still pose</span>
          <Switch label="Still pose (reduced motion)" on={still} onChange={setStill} />
          <span className="cat-test-key">Pin cat</span>
          <Switch label="Pin the cat at the top" on={pinned} onChange={setPinned} />
        </div>
      </section>

      <section className="cat-test-notes" aria-label="Notes">
        <label htmlFor="cat-test-note">Note on <span className="strong">{noteLabel}</span></label>
        <textarea id="cat-test-note" rows={2} value={notes[selected] ?? ''} placeholder="What looks off, what to change…"
          onChange={e => setNote(selected, e.target.value)} />
        <label htmlFor="cat-test-general">General note</label>
        <textarea id="cat-test-general" rows={2} value={notes[GENERAL] ?? ''} placeholder="About the cat overall"
          onChange={e => setNote(GENERAL, e.target.value)} />
        <div className="cat-test-actions">
          <button type="button" className="btn btn-primary" onClick={copy}>Copy all notes ({noteCount})</button>
          <button type="button" className="btn" disabled={noteCount === 0} onClick={clear}>Clear notes</button>
          <span className="cat-test-status" role="status">{copied === 'done' ? 'Copied' : copied === 'failed' ? 'Couldn’t copy: select the text below' : ''}</span>
        </div>
        <details>
          <summary>Show all notes as text</summary>
          <textarea readOnly rows={8} value={allNotes} aria-label="All notes as text" onFocus={e => e.currentTarget.select()} />
        </details>
      </section>

      <button type="button" className={`cat-test-item cat-test-live${mode.kind === 'live' ? ' on' : ''}`} aria-pressed={mode.kind === 'live'}
        onClick={reset}>
        <span className="cat-test-item-label">Automatic{notes[LIVE] ? ' •' : ''}</span>
        <span className="cat-test-item-meta">The cat as the app runs him, on this app’s real tasks</span>
      </button>

      {CATALOG.map(g => (
        <section key={g.title} className="cat-test-group" aria-labelledby={`cat-test-${g.title}`}>
          <h2 id={`cat-test-${g.title}`}>{g.title}</h2>
          <p className="muted small">{g.note}</p>
          <div className="cat-test-grid">
            {g.items.map(i => {
              const on = selected === i.id && i.kind !== 'blink';
              return (
                <button key={i.id} type="button" className={`cat-test-item${on ? ' on' : ''}`} aria-pressed={on} data-cat-test-item={i.id}
                  onClick={() => pick(i)}>
                  <span className="cat-test-item-label">{i.label}{notes[i.id] ? ' •' : ''}</span>
                  <span className="cat-test-item-meta">{i.meta}</span>
                </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
