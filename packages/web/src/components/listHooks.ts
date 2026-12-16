import { useEffect, useLayoutEffect, useRef, type MouseEvent, type RefObject } from 'react';
import { pointerMoved, wholeRowsHeight } from '../listRows.ts';

// The scrolling rules of the lists of rows (listRows.ts): the keyboard scrolls the active row into view, a hover only
// highlights it; and a popover list shows only whole rows.

/**
 * Scrolls the row with `data-index={index}` into view when the index moves, unless the pointer moved it. Returns the
 * rows' onMouseMove handler: `onMouseMove={e => hover(i, e)}`.
 */
export function useActiveRow(list: RefObject<HTMLElement | null>, index: number, setIndex: (i: number) => void) {
  const pointed = useRef<number | null>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const byPointer = pointed.current === index;
    pointed.current = null;
    if (!byPointer) list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [index, list]);
  return (i: number, e: MouseEvent) => {
    if (!pointerMoved(last.current, e.clientX, e.clientY)) return;
    last.current = { x: e.clientX, y: e.clientY };
    if (i === index) return;
    pointed.current = i;
    setIndex(i);
  };
}

/**
 * Caps the list's height at the last row that fits whole, so no row shows cut off at the bottom; again when the rows
 * (`rows`, a count or key, changes) or the window change. Rows are the list's `[role="option"]` elements.
 */
export function useWholeRows(list: RefObject<HTMLElement | null>, on: boolean, rows: unknown) {
  useLayoutEffect(() => {
    const el = list.current;
    if (!on || !el) return;
    const fit = () => {
      const scrolled = el.scrollTop;
      el.style.maxHeight = '';
      const top = el.getBoundingClientRect().top + el.clientTop - el.scrollTop;
      const bottoms = [...el.querySelectorAll('[role="option"]')].map(r => r.getBoundingClientRect().bottom - top);
      const h = wholeRowsHeight(bottoms, el.clientHeight);
      if (h !== null) {
        // h is in the padding box (as clientHeight is); max-height applies to the border or the content box.
        const cs = getComputedStyle(el);
        const px = (v: string) => parseFloat(v) || 0;
        const adjust = cs.boxSizing === 'border-box'
          ? px(cs.borderTopWidth) + px(cs.borderBottomWidth)
          : -(px(cs.paddingTop) + px(cs.paddingBottom));
        el.style.maxHeight = `${h + adjust}px`;
      }
      el.scrollTop = scrolled;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [list, on, rows]);
}
