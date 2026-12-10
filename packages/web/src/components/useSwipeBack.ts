import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { EDGE, swipeOutcome, swipeTrack } from '../navAnim.ts';

/** How long the screen takes to finish a swipe or spring back after release (styles/motion.css), in ms. */
export const SETTLE_MS = 260;

/**
 * The phone's back swipe (Compact), as on iOS: a touch from the left edge drags the screen right with the finger, over
 * the threads tree, which App draws underneath while this returns true. On release the screen slides the rest of the
 * way and onBack runs, or it springs back. The finger's position goes to the shell as --swipe-x (and --swipe-p, 0 to
 * 1) and the phase as data-swipe ("drag", "settle"), outside React, so a drag re-renders nothing; motion.css moves
 * the panes.
 */
export function useSwipeBack(shell: RefObject<HTMLElement | null>, enabled: boolean, onBack: () => void): boolean {
  const [peek, setPeek] = useState(false);
  const back = useRef(onBack);
  back.current = onBack;

  // A layout effect, so a finished swipe's styles are gone before the tree it went back to is painted.
  useLayoutEffect(() => {
    const el = shell.current;
    if (!el || !enabled) return;
    let touch: { x0: number; y0: number; dragging: boolean; samples: { x: number; t: number }[] } | null = null;
    let timer = 0;
    const setX = (x: number) => {
      el.style.setProperty('--swipe-x', `${x}px`);
      el.style.setProperty('--swipe-p', String(Math.min(1, x / Math.max(1, el.clientWidth))));
    };
    const reset = () => {
      delete el.dataset.swipe;
      el.style.removeProperty('--swipe-x');
      el.style.removeProperty('--swipe-p');
    };

    const start = (e: TouchEvent) => {
      const p = e.touches[0];
      touch = !timer && e.touches.length === 1 && p.clientX <= EDGE ? { x0: p.clientX, y0: p.clientY, dragging: false, samples: [] } : null;
    };
    const move = (e: TouchEvent) => {
      if (!touch) return;
      if (e.touches.length !== 1) { cancel(); return; }
      const p = e.touches[0];
      const dx = p.clientX - touch.x0, dy = p.clientY - touch.y0;
      if (!touch.dragging) {
        const s = swipeTrack(dx, dy);
        if (s === 'abandon') { touch = null; return; }
        if (s === 'pending') return;
        touch.dragging = true;
        el.dataset.swipe = 'drag';
        setPeek(true);
      }
      e.preventDefault();
      const x = Math.max(0, dx);
      setX(x);
      touch.samples.push({ x, t: e.timeStamp });
      while (touch.samples.length > 2 && e.timeStamp - touch.samples[0].t > 100) touch.samples.shift();
    };
    const settle = (complete: boolean) => {
      el.dataset.swipe = 'settle';
      void el.offsetWidth; // the transition is on before the screen moves
      setX(complete ? el.clientWidth : 0);
      timer = window.setTimeout(() => {
        timer = 0;
        if (complete) { back.current(); return; }
        reset();
        setPeek(false);
      }, SETTLE_MS + 30);
    };
    const end = () => {
      const t = touch;
      touch = null;
      if (!t?.dragging) return;
      const s = t.samples, last = s[s.length - 1], first = s[0];
      const velocity = last && first && last.t > first.t ? (last.x - first.x) / (last.t - first.t) : 0;
      settle(swipeOutcome({ dx: last?.x ?? 0, velocity, width: el.clientWidth }) === 'complete');
    };
    const cancel = () => {
      const t = touch;
      touch = null;
      if (t?.dragging) settle(false);
    };

    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', cancel);
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', cancel);
      window.clearTimeout(timer);
      reset();
      setPeek(false);
    };
  }, [shell, enabled]);

  return peek && enabled;
}
