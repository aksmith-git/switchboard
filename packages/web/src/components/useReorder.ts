import { useEffect, useRef, type MouseEvent, type PointerEvent } from 'react';
import { dropIndex, edgeScroll } from '../reorder.ts';
import { moveTo } from '../threadOrder.ts';

// Drag to reorder with a finger or a mouse: the grip on a row starts it at once (the row itself keeps tap, scroll and
// long press). Rows to reorder are marked data-reorder-list="<list>" and data-reorder-id="<id>" (the whole row with
// whatever is nested under it); the dragged one follows the pointer, a line shows where it will land, and on release
// onDrop gets the list's ids in their new order. The list scrolls when the pointer is near its edge. Move up and
// Move down in the row's menu do the same without dragging.

const scroller = (el: HTMLElement): HTMLElement | null => {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p;
  }
  return null;
};

export function useReorder(onDrop: (list: string, ids: string[]) => void): (list: string, id: string) => {
  onPointerDown: (e: PointerEvent<HTMLElement>) => void;
  onClick: (e: MouseEvent<HTMLElement>) => void;
} {
  const drop = useRef(onDrop);
  drop.current = onDrop;
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  return (list, id) => ({
    // The click that ends a drag must not open the row.
    onClick: e => e.stopPropagation(),
    onPointerDown: e => {
      if (e.button !== 0 || stop.current) return;
      const grip = e.currentTarget;
      const root = grip.closest<HTMLElement>(`[data-reorder-list="${CSS.escape(list)}"][data-reorder-id="${CSS.escape(id)}"]`);
      const tree = root?.closest<HTMLElement>('[role="tree"]');
      if (!root || !tree) return;
      e.preventDefault();
      e.stopPropagation();
      const rows = [...tree.querySelectorAll<HTMLElement>(`[data-reorder-list="${CSS.escape(list)}"]`)];
      const ids = rows.map(r => r.dataset.reorderId!);
      const others = rows.filter(r => r !== root);
      const area = scroller(root);
      const startY = e.clientY;
      const startScroll = area?.scrollTop ?? 0;
      let y = startY;
      let index = ids.indexOf(id);
      let frame = 0;
      grip.setPointerCapture(e.pointerId);
      root.classList.add('reorder-dragging');

      const update = () => {
        const dy = y - startY + ((area?.scrollTop ?? 0) - startScroll);
        root.style.transform = `translateY(${dy}px)`;
        index = dropIndex(others.map(r => { const b = r.getBoundingClientRect(); return b.top + b.height / 2; }), y);
        others.forEach((r, i) => {
          r.classList.toggle('reorder-before', i === index);
          r.classList.toggle('reorder-after', index === others.length && i === others.length - 1);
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
        grip.removeEventListener('pointermove', move);
        grip.removeEventListener('pointerup', up);
        grip.removeEventListener('pointercancel', cancel);
        if (grip.hasPointerCapture(e.pointerId)) grip.releasePointerCapture(e.pointerId);
        root.classList.remove('reorder-dragging');
        root.style.transform = '';
        for (const r of others) r.classList.remove('reorder-before', 'reorder-after');
        stop.current = null;
        if (commit && index !== ids.indexOf(id)) drop.current(list, [...moveTo(ids, id, index)]);
      };
      const move = (ev: globalThis.PointerEvent) => { y = ev.clientY; update(); };
      const up = () => finish(true);
      const cancel = () => finish(false);
      grip.addEventListener('pointermove', move);
      grip.addEventListener('pointerup', up);
      grip.addEventListener('pointercancel', cancel);
      stop.current = () => finish(false);
      frame = requestAnimationFrame(tick);
    },
  });
}
