import { Canvas, useFrame, useLoader, useThree } from '@react-three/fiber';
import { Suspense, useCallback, useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import {
  BLINK_RETRY_MS, blinkFits, blinksAllowed, CHANGE_BLINK_MS, DOUBLE_BLINK_GAP_MS, driftAmount, easeInOut, fadeSeconds,
  headDrift, holdClipFor, lowestLidEdge, planBlink, stillTime,
} from './companionState.ts';

// Switchboard's companion cat in three.js. This file and three.js load as one lazy chunk (assets/companion-*.js,
// vite.config.ts), only where the cat is shown: never on a phone. It plays the clip it is told, with eased crossfades,
// blinks and a slow drift of the head on top; CompanionView decides which clip (companionState.ts).

export const MODEL_URL = '/companion/cat.glb';
const FPS = 30; // the clips are baked at 30 fps; rendering faster only costs power
/** How quickly the head drift follows a change of clip (seconds to get most of the way). */
const DRIFT_FOLLOW = 0.8;

// The cat is 1.2 units tall with its feet at y = 0. Seen slightly from his right and above, with room for the ears,
// raised paws and the tail at the sides. The canvas is square, so this fits at any size.
const TARGET = new THREE.Vector3(0, 0.6, 0);
const CAMERA_DIR = new THREE.Vector3(-0.7, 0.33, 3.1).normalize();
const CAMERA_DISTANCE = 2.95;
const CAMERA_FOV = 30;

export interface CatSceneProps {
  /** The clip to play (a name in the model). */
  clip: string;
  /** Play it once and hold (or hand over to its Hold loop), instead of looping. */
  once: boolean;
  /** prefers-reduced-motion: hold a still pose, no blinks, nothing moves. */
  still: boolean;
  /** A once-clip reached its end. */
  onFinished: (clip: string) => void;
  /** The model loaded and the first pose is up. */
  onReady?: () => void;
  // For the cat test page (/cat-test); the app leaves them at their defaults.
  /** Playback speed: 1 normal, below 1 slow motion, 0 paused (clips, crossfades and the head drift). */
  timeScale?: number;
  /** A change starts the clip again from its first frame, even when it is the one playing. */
  replay?: number;
  /** A change asks for a blink now (it still waits for the lids, and never plays over clips without blinks). */
  blink?: number;
}

/** A soft round shadow under the feet: reads on light and dark sidebars, and needs no shadow map. */
function useBlobTexture(): THREE.Texture {
  return useMemo(() => {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d')!;
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(0,0,0,1)');
    grad.addColorStop(0.55, 'rgba(0,0,0,0.45)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }, []);
}

function Stage() {
  const blob = useBlobTexture();
  return (
    <>
      <hemisphereLight args={['#f4f6ff', '#7a5a44', 1.7]} />
      {/* key: soft, from above-front left, so the face is lit and the head shades the neck a little */}
      <directionalLight position={[-0.8, 3.2, 2.6]} intensity={2.1} color="#fff2e0" />
      <directionalLight position={[1.6, 1.0, 2.0]} intensity={0.8} color="#dfe6ff" />
      {/* rim from behind, so the outline separates from a dark sidebar */}
      <directionalLight position={[1.2, 2.0, -2.2]} intensity={1.8} color="#ffd9b0" />
      <mesh rotation-x={-Math.PI / 2} position={[0.02, 0.002, 0.02]} renderOrder={-1}>
        <planeGeometry args={[0.95, 0.75]} />
        <meshBasicMaterial map={blob} transparent opacity={0.22} depthWrite={false} />
      </mesh>
    </>
  );
}

/** One action's weight on its way from `from` to `to`, eased over `duration` seconds. */
interface Fade { from: number; to: number; elapsed: number; duration: number }

/**
 * Crossfades with eased weights. three.js's own fades are linear, so a clip lurches as it starts to fade and stops
 * dead as it lands; these ease in and out. Every fade restarts from the actions' current weights on one shared clock,
 * so the weights always add up to 1 and nothing falls back to the bind pose mid-way, even when a new clip arrives
 * during a fade.
 */
class Crossfader {
  private fades = new Map<THREE.AnimationAction, Fade>();
  /** The actions that have weight now (or are fading in). Blink is not one of them: it plays on top. */
  private live = new Set<THREE.AnimationAction>();

  /** Whether an action still has weight (or is fading in). */
  has(a: THREE.AnimationAction): boolean {
    return this.live.has(a);
  }

  /** Only this action, at full weight, at once (a still pose). */
  only(a: THREE.AnimationAction): void {
    this.fades.clear();
    this.live.clear();
    this.live.add(a);
    a.setEffectiveWeight(1);
  }

  to(next: THREE.AnimationAction, duration: number): void {
    if (!this.live.has(next)) next.setEffectiveWeight(0);
    this.live.add(next);
    this.fades.clear();
    for (const a of this.live) {
      const to = a === next ? 1 : 0;
      if (duration <= 0) {
        this.settle(a, to);
        continue;
      }
      this.fades.set(a, { from: a.getEffectiveWeight(), to, elapsed: 0, duration });
    }
  }

  /** Advance the fades by dt seconds; call before mixer.update. */
  step(dt: number): void {
    for (const [a, f] of this.fades) {
      f.elapsed += dt;
      const k = easeInOut(f.elapsed / f.duration);
      if (f.elapsed >= f.duration) {
        this.fades.delete(a);
        this.settle(a, f.to);
      } else {
        a.setEffectiveWeight(f.from + (f.to - f.from) * k);
      }
    }
  }

  clear(): void {
    this.fades.clear();
    this.live.clear();
  }

  private settle(a: THREE.AnimationAction, to: number): void {
    a.setEffectiveWeight(to);
    if (to === 0) {
      a.stop();
      this.live.delete(a);
    }
  }
}

function Cat({ clip, once, still, onFinished, onReady, timeScale = 1, replay = 0, blink: blinkRequest = 0 }: CatSceneProps) {
  const gltf = useLoader(GLTFLoader, MODEL_URL);
  const invalidate = useThree(s => s.invalidate);
  // useLoader caches the model per URL; each cat on the page needs its own copy of the skinned scene.
  const scene = useMemo(() => {
    const s = cloneSkinned(gltf.scene);
    s.traverse(o => { o.frustumCulled = false; }); // skinned parts move well outside their rest bounds
    return s;
  }, [gltf]);
  const mixer = useMemo(() => new THREE.AnimationMixer(scene), [scene]);
  const actions = useMemo(() => {
    const map = new Map<string, THREE.AnimationAction>();
    for (const c of gltf.animations) map.set(c.name, mixer.clipAction(c));
    return map;
  }, [gltf, mixer]);
  // The expression lids (read before a blink) and the bone the head drift turns.
  const lids = useMemo(() => {
    const m = scene.getObjectByName('LidExpr') as THREE.Mesh | undefined;
    return m?.morphTargetInfluences && m.morphTargetDictionary ? { weights: m.morphTargetInfluences, index: m.morphTargetDictionary } : null;
  }, [scene]);
  const headAdd = useMemo(() => scene.getObjectByName('head_add') ?? null, [scene]);
  const fader = useMemo(() => new Crossfader(), []);
  const current = useRef<THREE.AnimationAction | null>(null);
  // Stop only: StrictMode runs this cleanup and then the effects again on the same mixer and actions.
  useEffect(() => () => { mixer.stopAllAction(); fader.clear(); current.current = null; }, [mixer, fader]);
  const requested = useRef(clip);
  const callbacks = useRef({ onFinished, onReady });
  callbacks.current = { onFinished, onReady };
  /** Asks for a blink soon (a change of clip); set by the blink effect. */
  const blinkSoon = useRef<(() => void) | null>(null);

  const switchTo = useCallback((next: THREE.AnimationAction) => {
    const from = current.current ? current.current.getClip().name : null;
    fader.to(next, fadeSeconds(from, next.getClip().name));
    current.current = next;
  }, [fader]);

  // The clip, crossfaded from the last one; under reduced motion a still pose at once.
  const replayed = useRef(replay);
  useEffect(() => {
    requested.current = clip;
    const next = actions.get(clip);
    if (!next) return;
    const again = replay !== replayed.current;
    replayed.current = replay;
    if (still) {
      mixer.stopAllAction();
      next.reset().setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity).play();
      fader.only(next);
      next.clampWhenFinished = once;
      next.time = Math.min(stillTime(clip, once, next.getClip().duration), next.getClip().duration - 1e-3);
      next.paused = true;
      mixer.update(0);
      if (headAdd) headAdd.rotation.set(0, 0, 0);
      current.current = next;
      invalidate();
      return;
    }
    if (!again && next === current.current && next.isRunning()) return;
    // A loop that is still fading out (Think → Read → Think as the tools change) carries on from where it is; starting
    // it again from its first frame would make the pose jump.
    const carryOn = !again && !once && fader.has(next) && next.isRunning();
    if (!carryOn) {
      next.reset();
      next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity);
      next.clampWhenFinished = once;
      next.play();
    }
    const first = current.current === null;
    switchTo(next);
    if (!first) blinkSoon.current?.();
  }, [actions, mixer, fader, headAdd, switchTo, clip, once, still, invalidate, replay]);

  // The model is up: tell the view (once).
  useEffect(() => { callbacks.current.onReady?.(); }, [scene]);

  // A once-clip ends: tell the view, and if the model has a Hold loop for it (AlertHold, SadHold), keep it alive.
  useEffect(() => {
    const onDone = (e: { action: THREE.AnimationAction }) => {
      if (e.action !== current.current) return;
      const name = e.action.getClip().name;
      if (name !== requested.current) return;
      const hold = actions.get(holdClipFor(name) ?? '');
      if (hold) {
        hold.reset().setLoop(THREE.LoopRepeat, Infinity).play();
        switchTo(hold);
      }
      callbacks.current.onFinished(name);
    };
    mixer.addEventListener('finished', onDone);
    return () => mixer.removeEventListener('finished', onDone);
  }, [mixer, actions, switchTo]);

  // Blinks on top of the clip every few seconds, now and then a double one, and one just after the clip changes. None
  // over the clips that do their own eye work (Sleep, a wink, an eye roll), and a blink waits while the lids already
  // reach lower than where the blink lid comes in (companionState.ts, lowestLidEdge), so its straight edge never cuts
  // across a half-shut or slanted lid.
  const blinking = blinksAllowed(clip);
  useEffect(() => {
    const blink = actions.get('Blink');
    if (!blink || !blinking || still) {
      blinkSoon.current = null;
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    let pair: ReturnType<typeof setTimeout> | undefined;
    const fits = () => !lids || blinkFits(lowestLidEdge(lids.weights, lids.index));
    const play = () => blink.reset().setLoop(THREE.LoopOnce, 1).setEffectiveWeight(1).play();
    const fire = (double: boolean) => {
      if (!fits()) {
        schedule(BLINK_RETRY_MS, double);
        return;
      }
      play();
      if (double) pair = setTimeout(() => { if (fits()) play(); }, DOUBLE_BLINK_GAP_MS);
      const next = planBlink(Math.random(), Math.random());
      schedule(next.delayMs, next.double);
    };
    const schedule = (ms: number, double: boolean) => {
      clearTimeout(timer);
      timer = setTimeout(() => fire(double), ms);
    };
    const first = planBlink(Math.random(), Math.random());
    schedule(first.delayMs, first.double);
    blinkSoon.current = () => schedule(CHANGE_BLINK_MS, false);
    return () => {
      clearTimeout(timer);
      clearTimeout(pair);
      blinkSoon.current = null;
    };
  }, [actions, lids, blinking, still]);

  // A blink asked for by the test page.
  const blinkAsked = useRef(blinkRequest);
  useEffect(() => {
    if (blinkRequest === blinkAsked.current) return;
    blinkAsked.current = blinkRequest;
    blinkSoon.current?.();
  }, [blinkRequest]);

  // 30 frames a second while moving; nothing at all while still.
  useEffect(() => {
    if (still) return;
    let raf = 0;
    let last = 0;
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      if (t - last < 1000 / FPS - 2) return;
      last = t;
      invalidate();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [still, invalidate]);

  // The head drift: its own clock, and an amount that follows the clip smoothly rather than snapping.
  const drift = useRef({ t: Math.random() * 60, amount: driftAmount(clip) });
  useFrame((_, delta) => {
    if (still) return;
    const dt = Math.min(delta, 0.1) * timeScale;
    fader.step(dt);
    mixer.update(dt);
    if (headAdd) {
      const d = drift.current;
      d.t += dt;
      d.amount += (driftAmount(clip) - d.amount) * (1 - Math.exp(-dt / DRIFT_FOLLOW));
      const [x, y, z] = headDrift(d.t);
      headAdd.rotation.set(x * d.amount, y * d.amount, z * d.amount);
    }
  });

  return <primitive object={scene} />;
}

/** The canvas: transparent, so only the cat and his shadow show on the sidebar. */
export default function CatScene(props: CatSceneProps) {
  return (
    <Canvas
      frameloop="demand"
      dpr={[1, 2]}
      gl={{ alpha: true, antialias: true, powerPreference: 'low-power' }}
      camera={{ fov: CAMERA_FOV, near: 0.1, far: 20, position: TARGET.clone().addScaledVector(CAMERA_DIR, CAMERA_DISTANCE).toArray() }}
      onCreated={({ camera }) => camera.lookAt(TARGET)}
      style={{ width: '100%', height: '100%', display: 'block' }}
    >
      <Stage />
      <Suspense fallback={null}>
        <Cat {...props} />
      </Suspense>
    </Canvas>
  );
}
