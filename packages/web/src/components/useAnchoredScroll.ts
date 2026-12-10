import { useEffect, useLayoutEffect, type RefObject } from 'react';
import { captureAnchor, restoreTop, type Anchor, type Item } from '../scroll.ts';

// Keeps a scrolling pane on the same message across resizes, folds, content changes and remounts. Messages are the
// container's descendants with data-key; the container must be their offsetParent (position: relative). Anchors are
// kept per pane key outside React, so a pane that is shown again after a layout change returns to where it was.

const anchors = new Map<string, Anchor>();
const NEW: Anchor = { key: null, offset: 0, atBottom: true };

function items(el: HTMLElement): Item[] {
  return Array.from(el.querySelectorAll<HTMLElement>('[data-key]')).map(n => ({ key: n.dataset.key!, top: n.offsetTop, height: n.offsetHeight }));
}

function restore(el: HTMLElement, key: string): void {
  const top = restoreTop(anchors.get(key) ?? NEW, el, items(el));
  if (Math.abs(el.scrollTop - top) >= 1) el.scrollTop = top;
}

/** version changes whenever the content does (for example the log's lastSeq plus the stream length). */
export function useAnchoredScroll(ref: RefObject<HTMLElement | null>, key: string, version: unknown): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) restore(el, key);
  }, [ref, key, version]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    // A resize that clamps scrollTop fires a scroll event before the ResizeObserver runs. That scroll is the layout's,
    // not the user's: taking an anchor from it would lose the place (or stick the pane to the bottom). So a scroll seen
    // at a new size restores the anchor instead of replacing it.
    const sizeOf = () => `${el.clientWidth}x${el.clientHeight}:${el.firstElementChild?.clientWidth ?? 0}`;
    let size = sizeOf();
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const now = sizeOf();
        if (now !== size) { size = now; restore(el, key); return; }
        anchors.set(key, captureAnchor(el, items(el)));
      });
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    const observer = new ResizeObserver(() => { size = sizeOf(); restore(el, key); });
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => { cancelAnimationFrame(frame); el.removeEventListener('scroll', onScroll); observer.disconnect(); };
  }, [ref, key]);
}

/** Scrolls a pane to its end and keeps it there (after the user sends a message). */
export function stickToBottom(key: string): void {
  anchors.set(key, NEW);
}
