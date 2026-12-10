import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react';
import type { CatEmote } from '@switchboard/protocol';
import { EMOTES, emotesAllowed, FEED_SEQUENCE, planEmote, type CompanionState } from './companionState.ts';
import { CAT_CLIPS, onCat } from './catSignal.ts';
import { isStaleBuild } from '../precache.ts';
import { appUpdated } from '../update.ts';
import './companion.css';

// The companion cat with its caption and "Give a treat" (HANDOFF-B §6). It decides what plays: the state's clip, or
// a one-shot on top (a meal, an emote). The 3D itself is CatScene, loaded lazily with three.js; this file imports
// neither, so the main bundle stays light and phones (which never render it) never download them.

const CatScene = lazy(() => import('./CatScene.tsx'));

export interface CompanionViewProps {
  /** The square the cat sits in, in CSS px: 72 in the sidebar view, 120 in an empty task group. */
  /** px, or any CSS length (the sidebar view scales with the window height). */
  size: number | string;
  /** The row of the table (companionState.ts): clip, once, caption, mood. */
  state: CompanionState;
  /** Show "Give a treat" (default true). */
  feedable?: boolean;
  /** Told when the user feeds the cat. */
  onFeed?: () => void;
  /** Hold a still pose and skip emotes. Defaults to the prefers-reduced-motion media query. */
  reducedMotion?: boolean;
  /** For tests: the emote scheduler's random numbers. */
  random?: () => number;
  /** Emotes now and then while calm (default true). The cat test page turns them off while it plays one clip. */
  emotes?: boolean;
  /** For the cat test page (/cat-test): playback speed, replaying the clip, asking for a blink (CatSceneProps). */
  timeScale?: number;
  replay?: number;
  blink?: number;
}

/** How long each one-shot holds under reduced motion, where no clip runs to its end. */
const STILL_ONE_SHOT_MS = 1_500;

const REDUCED = '(prefers-reduced-motion: reduce)';
function useReducedMotion(): boolean {
  return useSyncExternalStore(
    l => { const m = matchMedia(REDUCED); m.addEventListener('change', l); return () => m.removeEventListener('change', l); },
    () => matchMedia(REDUCED).matches,
    () => false,
  );
}

let webgl2: boolean | undefined;
/** three.js needs WebGL 2. Checked once per page, with a context that is released straight away. */
export function hasWebGL2(): boolean {
  if (webgl2 !== undefined) return webgl2;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    webgl2 = !!gl;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    webgl2 = false;
  }
  return webgl2;
}

const isEmote = (clip: string | undefined) => clip !== undefined && (EMOTES as readonly string[]).includes(clip);

/**
 * A missing model, a lost chunk or a refused WebGL context must never take the app down: a quiet line instead. After
 * a deploy the old build's files may be gone (isStaleBuild): then it says so, and the view offers a reload.
 */
class SceneBoundary extends Component<{ children: ReactNode; onError: (stale: boolean) => void }, { failed: string | null; stale: boolean }> {
  state = { failed: null as string | null, stale: false };

  static getDerivedStateFromError(error: unknown) {
    return { failed: error instanceof Error ? error.message : String(error), stale: isStaleBuild(error, appUpdated()) };
  }

  componentDidCatch(error: unknown) {
    console.warn('The companion cat is unavailable; the app carries on without it.', error);
    this.props.onError(this.state.stale || isStaleBuild(error, appUpdated()));
  }

  render() {
    if (this.state.failed === null) return this.props.children;
    if (this.state.stale) return <Unavailable text="Switchboard updated" />;
    const gl = /webgl|context/i.test(this.state.failed);
    return <Unavailable text={gl ? 'The cat needs WebGL' : 'The cat couldn’t load'} />;
  }
}

const Unavailable = ({ text }: { text: string }) => <div className="companion-unavailable">{text}</div>;

export function CompanionView({
  size, state, feedable = true, onFeed, reducedMotion, random = Math.random, emotes = true, timeScale, replay, blink,
}: CompanionViewProps) {
  const mediaReduced = useReducedMotion();
  const still = reducedMotion ?? mediaReduced;
  const [webgl] = useState(hasWebGL2);
  // stale: the scene failed after a deploy, so the view offers Reload (SceneBoundary).
  const [failed, setFailed] = useState<false | 'quiet' | 'stale'>(false);
  const [ready, setReady] = useState(false);
  // one-shots on top of the state's clip: ['Eat', 'Happy'] for a meal, or one emote
  const [queue, setQueue] = useState<string[]>([]);
  const lastEmoteAt = useRef(Date.now());

  const clip = queue[0] ?? state.clip;
  const once = queue.length > 0 || state.once;
  const feeding = queue.length > 0 && !isEmote(queue[0]);
  const available = webgl && !failed;

  const feed = useCallback(() => {
    setQueue([...FEED_SEQUENCE]);
    onFeed?.();
  }, [onFeed]);

  // Poking the cat makes him grin (while he's awake and calm, and nothing else is playing).
  const smile = useCallback(() => setQueue(q => (q.length ? q : ['Grin'])), []);

  const onFinished = useCallback((name: string) => setQueue(q => (q[0] === name ? q.slice(1) : q)), []);
  const onReady = useCallback(() => setReady(true), []);
  const onError = useCallback((stale: boolean) => setFailed(stale ? 'stale' : 'quiet'), []);

  // An emote never runs over a state that matters (an alert, a finished turn, sleep).
  const calm = emotes && emotesAllowed(state.mood);

  // The router can ask for a clip too (cat_emote); the same guards as a poke.
  const ask = useRef<(emote: CatEmote) => void>(() => {});
  ask.current = emote => { if (calm && available) setQueue(q => (q.length ? q : [CAT_CLIPS[emote]])); };
  useEffect(() => onCat(emote => ask.current(emote)), []);
  useEffect(() => {
    if (!calm) setQueue(q => (isEmote(q[0]) ? [] : q));
  }, [calm]);

  // Now and then, while calm: one emote, no more than one every few minutes; none under reduced motion.
  const idle = queue.length === 0;
  useEffect(() => {
    if (!calm || still || !idle || !ready || !available) return;
    const plan = planEmote(lastEmoteAt.current, Date.now(), random);
    const t = setTimeout(() => {
      lastEmoteAt.current = Date.now();
      setQueue(q => (q.length ? q : [plan.emote]));
    }, plan.delayMs);
    return () => clearTimeout(t);
  }, [calm, still, idle, ready, available, random]);

  // Under reduced motion nothing reaches its end, so one-shots step on by time. Without a cat, they just end.
  const head = queue[0];
  useEffect(() => {
    if (head === undefined || (available && !still)) return;
    const t = setTimeout(() => setQueue(q => (q[0] === head ? q.slice(1) : q)), available ? STILL_ONE_SHOT_MS : 0);
    return () => clearTimeout(t);
  }, [head, still, available]);

  const style = { '--companion-size': typeof size === 'number' ? `${size}px` : size } as CSSProperties;
  return (
    <div className="companion" data-clip={clip} data-companion-state={state.mood} data-companion-ready={ready || undefined} style={style}>
      <div className="companion-stage" aria-hidden="true" onClick={calm && available ? smile : undefined} data-smiles={calm && available ? '' : undefined}>
        {webgl ? (
          <SceneBoundary onError={onError}>
            <Suspense fallback={<div className="companion-placeholder" />}>
              <CatScene clip={clip} once={once} still={still} onFinished={onFinished} onReady={onReady} timeScale={timeScale} replay={replay} blink={blink} />
            </Suspense>
          </SceneBoundary>
        ) : <Unavailable text="The cat needs WebGL" />}
      </div>
      <div className="companion-text">
        <div className="companion-line1" title={state.caption[0]}>{state.caption[0]}</div>
        <div className="companion-line2" title={state.caption[1]}>{state.caption[1]}</div>
        {feedable && available && (
          <button type="button" className="companion-feed" disabled={feeding} onClick={feed}>Give a treat</button>
        )}
        {failed === 'stale' && (
          <button type="button" className="companion-feed" aria-label="Switchboard updated: reload" onClick={() => location.reload()}>Reload</button>
        )}
      </div>
    </div>
  );
}
