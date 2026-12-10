import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';

// A row's menu on a long press (touch and pen, about 500 ms) and on a right-click (or the browser's own long-press
// context menu, as Android Chrome sends). Whichever comes first opens it once. Moving more than 10 px (a scroll)
// cancels the press, and the tap a long press may end with is swallowed, so the row doesn't also open.

export const LONG_PRESS_MS = 500;

export interface LongPressHandlers {
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onPointerMove: (e: PointerEvent<HTMLElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onClickCapture: (e: MouseEvent<HTMLElement>) => void;
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
}

export function useLongPress(open: (row: HTMLElement, x: number, y: number) => void, ms = LONG_PRESS_MS): LongPressHandlers {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  /** The press opened the menu: the click (and the browser's contextmenu) after it are swallowed. */
  const fired = useRef(false);
  const touch = useRef(false);
  const openRef = useRef(open);
  openRef.current = open;

  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    start.current = null;
  };
  useEffect(() => cancel, []);

  return {
    onPointerDown: e => {
      fired.current = false;
      touch.current = e.pointerType !== 'mouse';
      cancel();
      if (!touch.current || e.button !== 0) return;
      const row = e.currentTarget;
      const { clientX: x, clientY: y } = e;
      start.current = { x, y };
      timer.current = setTimeout(() => {
        timer.current = null;
        start.current = null;
        fired.current = true;
        openRef.current(row, x, y);
      }, ms);
    },
    onPointerMove: e => {
      const s = start.current;
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onClickCapture: e => {
      if (!fired.current) return;
      fired.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
    onContextMenu: e => {
      e.preventDefault();
      if (fired.current) return;
      cancel();
      if (touch.current) fired.current = true;
      openRef.current(e.currentTarget, e.clientX, e.clientY);
    },
  };
}
