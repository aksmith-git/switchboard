import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';
import { dropIndex, edgeScroll } from '../reorder.ts';
import { moveTo } from '../threadOrder.ts';

// Drag to reorder, or to move a thread to another section, with a finger or a mouse. Rows to reorder are marked
// data-reorder-list="<list>" and data-reorder-id="<id>" (the whole row with whatever is nested under it); the dragged
// one follows the pointer, a line shows where it will land, and on release onDrop gets the list's ids in their new
// order. The list scrolls when the pointer is near its edge. Move up and Move down in the row's menu do the same
// without dragging.
//
// Starting a drag: the grip on a row starts it at once (touch-action: none on the grip, so a finger there never
// scrolls; the row itself keeps tap, scroll and long press); with a mouse, pressing anywhere on a thread row and moving
// a few pixels starts it too (row()).
//
// Moving between sections (onMove): sections a thread may be dropped into are marked data-drop-section="<section key>"
// (the list's own key is the section's). While the pointer is over another one it is highlighted (drop-target) instead
// of showing the line, and on release onMove gets the thread id and that section's key. Groups (list "groups") only
// reorder.

const scroller = (el: HTMLElement): HTMLElement | null => {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
};

/** A mouse must travel this far before a press on a row becomes a drag. */
const MOUSE_SLOP = 6;

export interface DragHandlers {
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onClick: (e: MouseEvent<HTMLElement>) => void;
}

export interface ReorderOptions {
  onDrop: (list: string, ids: string[]) => void;
  /** A thread was dropped into another section. */
  onMove?: (id: string, section: string) => void;
  /** A drag of a thread began or ended (the tree shows drop places for sections that are not on screen while it lasts). */
  onActive?: (active: boolean, list: string) => void;
}

export function useReorder(opts: ReorderOptions): ((list: string, id: string) => DragHandlers) & { row: (list: string, id: string) => { onPointerDown: (e: PointerEvent<HTMLElement>) => void } } {
  const cb = useRef(opts);
  cb.current = opts;
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  /** Starts the drag with `handle` (the element that captures the pointer) from the press `e`. */
  const begin = (handle: HTMLElement, e: { pointerId: number; clientX: number; clientY: number }, list: string, id: string): boolean => {
    const root = handle.closest<HTMLElement>(`[data-reorder-list="${CSS.escape(list)}"][data-reorder-id="${CSS.escape(id)}"]`);
    const tree = root?.closest<HTMLElement>('[role="tree"]');
    if (!root || !tree) return false;
    const rows = [...tree.querySelectorAll<HTMLElement>(`[data-reorder-list="${CSS.escape(list)}"]`)];
    const ids = rows.map(r => r.dataset.reorderId!);
    const others = rows.filter(r => r !== root);
    const area = scroller(root);
    const startY = e.clientY;
    const startScroll = area?.scrollTop ?? 0;
    const canMove = list !== 'groups' && !!cb.current.onMove;
    let x = e.clientX;
    let y = startY;
    let index = ids.indexOf(id);
    let target: string | null = null;
    let marked: HTMLElement | null = null;
    let frame = 0;
    handle.setPointerCapture(e.pointerId);
    root.classList.add('reorder-dragging');
    tree.classList.add('reorder-active');
    if (list !== 'groups') cb.current.onActive?.(true, list);

    const mark = (el: HTMLElement | null) => {
      if (el === marked) return;
      marked?.classList.remove('drop-target');
      el?.classList.add('drop-target');
      marked = el;
    };
    const update = () => {
      const dy = y - startY + ((area?.scrollTop ?? 0) - startScroll);
      root.style.transform = `translateY(${dy}px)`;
      // Over another section: that is the target (the dragged row has pointer-events: none, so it is not what is hit).
      const section = canMove ? document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop-section]') ?? null : null;
      target = section && section.dataset.dropSection !== list ? section.dataset.dropSection! : null;
      mark(target ? section : null);
      index = dropIndex(others.map(r => { const b = r.getBoundingClientRect(); return b.top + b.height / 2; }), y);
      others.forEach((r, i) => {
        r.classList.toggle('reorder-before', !target && i === index);
        r.classList.toggle('reorder-after', !target && index === others.length && i === others.length - 1);
      });
    };
    const tick = () => {
      if (area) {
        const b = area.getBoundingClientRect();
        const d = edgeScroll(y, b.top, b.bottom);
        if (d) { area.scrollTop += d; update(); }
      }
      frame = requestAnimationFrame(tick);
    };
    const finish = (commit: boolean) => {
      cancelAnimationFrame(frame);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', cancel);
      if (handle.hasPointerCapture(e.pointerId)) handle.releasePointerCapture(e.pointerId);
      root.classList.remove('reorder-dragging');
      root.style.transform = '';
      tree.classList.remove('reorder-active');
      mark(null);
      for (const r of others) r.classList.remove('reorder-before', 'reorder-after');
      stop.current = null;
      if (list !== 'groups') cb.current.onActive?.(false, list);
      if (!commit) return;
      if (target) cb.current.onMove?.(id, target);
      else if (index !== ids.indexOf(id)) cb.current.onDrop(list, [...moveTo(ids, id, index)]);
    };
    const move = (ev: globalThis.PointerEvent) => { x = ev.clientX; y = ev.clientY; update(); };
    const up = () => finish(true);
    const cancel = () => finish(false);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', cancel);
    stop.current = () => finish(false);
    frame = requestAnimationFrame(tick);
    return true;
  };

  const grip = (list: string, id: string): DragHandlers => ({
    // The click that ends a drag must not open the row.
    onClick: e => e.stopPropagation(),
    onPointerDown: e => {
      if (e.button !== 0 || stop.current) return;
      const el = e.currentTarget;
      if (!el.closest(`[data-reorder-list="${CSS.escape(list)}"][data-reorder-id="${CSS.escape(id)}"]`)?.closest('[role="tree"]')) return;
      e.preventDefault();
      e.stopPropagation();
      begin(el, e, list, id);
    },
  });

  // A mouse press on the row itself: a drag once it has moved MOUSE_SLOP, and then the click that ends it is swallowed.
  const row = (list: string, id: string) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.pointerType !== 'mouse' || e.button !== 0 || stop.current) return;
      if ((e.target as HTMLElement).closest('input, textarea, button, a, .tree-twisty')) return;
      const el = e.currentTarget;
      const pointerId = e.pointerId;
      const sx = e.clientX;
      const sy = e.clientY;
      const tree = el.closest<HTMLElement>('[role="tree"]');
      tree?.classList.add('reorder-pressing'); // no text selection while the mouse may be dragging
      const clean = () => {
        window.removeEventListener('pointermove', pending, true);
        window.removeEventListener('pointerup', clean, true);
        window.removeEventListener('pointercancel', clean, true);
        tree?.classList.remove('reorder-pressing');
      };
      const pending = (ev: globalThis.PointerEvent) => {
        if (ev.pointerId !== pointerId || Math.hypot(ev.clientX - sx, ev.clientY - sy) < MOUSE_SLOP) return;
        clean();
        if (!begin(el, { pointerId, clientX: ev.clientX, clientY: ev.clientY }, list, id)) return;
        const swallow = (c: globalThis.MouseEvent) => { c.stopPropagation(); c.preventDefault(); };
        window.addEventListener('click', swallow, { capture: true, once: true });
        // The click comes right after the release; if none does (released elsewhere), the listener goes soon after.
        window.addEventListener('pointerup', () => setTimeout(() => window.removeEventListener('click', swallow, true), 50), { once: true });
      };
      window.addEventListener('pointermove', pending, true);
      window.addEventListener('pointerup', clean, true);
      window.addEventListener('pointercancel', clean, true);
    },
  });

  return Object.assign(grip, { row });
}
