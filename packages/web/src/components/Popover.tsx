import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

// A small popover above a status bar item (plan 7, P8 "Status bar items open their own small menus or popovers"): a
// non-modal dialog drawn position: fixed, kept inside the window. It takes focus when it opens; Esc, a press outside
// or a resize closes it, and Esc gives focus back to its item.

export function Popover({ anchor, label, onClose, children, className }: {
  anchor: HTMLElement;
  label: string;
  onClose: (refocus: boolean) => void;
  children: ReactNode;
  className?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const a = anchor.getBoundingClientRect();
    const w = el.offsetWidth;
    const left = Math.max(4, Math.min(Math.round(a.left), window.innerWidth - w - 4));
    setPlace({ left, bottom: Math.max(4, Math.round(window.innerHeight - a.top + 4)) });
  }, [anchor]);

  useEffect(() => { if (place) panel.current?.focus(); }, [place]);

  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !anchor.contains(t)) closeRef.current(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      closeRef.current(true);
    };
    const resize = () => closeRef.current(false);
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', esc, true);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', esc, true);
      window.removeEventListener('resize', resize);
    };
  }, [anchor]);

  return (
    <div ref={panel} className={`popover${className ? ` ${className}` : ''}`} role="dialog" aria-label={label} tabIndex={-1}
      style={place ?? { visibility: 'hidden', left: 0, bottom: 0 }}>
      {children}
    </div>
  );
}
