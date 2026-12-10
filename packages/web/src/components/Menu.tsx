import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Icon, type IconName } from './Icons.tsx';

// The menus: the ⋯ menu button (thread and task actions, the composer's mode button, the tree's sort and group menus)
// and the context menu (right-click on a tree row, or a long press on touch). Both draw a MenuPanel, a WAI-ARIA menu:
// Up and Down move, Home and End jump, Esc or Tab closes it, and focus goes back where it came from. A submenu (▸)
// opens in place of the menu with a Back row on top, so it fits a phone: Right or Enter opens it, Left or Esc goes back.
// It is drawn position: fixed and kept inside the window, so a tab strip's overflow cannot clip it.

export interface MenuItem {
  label: string;
  onSelect?: () => void;
  danger?: boolean;
  /** Draws a line above the item (between the thread's actions and the task's). */
  group?: boolean;
  /** A choice (the composer's mode menu): drawn as a radio item, ticked when true. */
  checked?: boolean;
  /** Opens these items in place of the menu. */
  submenu?: readonly MenuItem[];
  /** A muted line at the top of the submenu ("Applies at next start"). */
  note?: string;
  /** Faint text on the right: a submenu's current choice. */
  hint?: string;
  /** A label row between choices, not an item. */
  heading?: boolean;
}

type Place = Pick<CSSProperties, 'top' | 'bottom' | 'left' | 'right'>;

/** The menu itself, at a place. onClose(refocus): refocus is false when the menu closed because focus moved away. */
export function MenuPanel({ label, items, place, onClose, ignore }: {
  label: string; items: readonly MenuItem[]; place: Place | null; onClose: (refocus: boolean) => void;
  /** A press here does not count as outside the menu (its button, which toggles it). */
  ignore?: RefObject<HTMLElement | null>;
}) {
  const [path, setPath] = useState<readonly MenuItem[]>([]);
  const menu = useRef<HTMLDivElement>(null);
  const parent = path.length ? path[path.length - 1] : null;
  const shown = parent?.submenu ?? items;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // The place by value: a parent that draws again (a live update) passes an equal place as a new object, and that
  // must not move the menu or send focus back to its first item.
  const at = place ? `${place.top}|${place.bottom}|${place.left}|${place.right}` : null;

  // Inside the window: a context menu near the right or bottom edge, or a submenu taller than its menu, moves in.
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el || !at) return;
    const r = el.getBoundingClientRect();
    if (r.right > window.innerWidth - 4) { el.style.left = `${Math.max(4, window.innerWidth - r.width - 4)}px`; el.style.right = 'auto'; }
    if (r.bottom > window.innerHeight - 4) { el.style.top = `${Math.max(4, window.innerHeight - r.height - 4)}px`; el.style.bottom = 'auto'; }
    if (r.top < 4) { el.style.top = '4px'; el.style.bottom = 'auto'; }
  }, [at, path]);

  // Focus moves when the menu opens (or moves) and when a submenu opens or closes, not on every draw.
  useEffect(() => {
    if (!at) return;
    // A submenu starts on its first choice, not its Back row.
    const el = menu.current;
    (el?.querySelector<HTMLElement>('[role^="menuitem"]:not(.menu-back)') ?? el?.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus();
  }, [at, path]);

  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !ignore?.current?.contains(t)) closeRef.current(false);
    };
    const resize = () => closeRef.current(false);
    // Esc closes the menu even when focus is elsewhere (a touch can leave it on the row the menu came from).
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || menu.current?.contains(document.activeElement)) return;
      e.preventDefault();
      e.stopPropagation();
      closeRef.current(true);
    };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', esc, true);
    window.addEventListener('resize', resize);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', esc, true);
      window.removeEventListener('resize', resize);
    };
  }, [ignore]);

  const open = (item: MenuItem) => setPath(p => [...p, item]);
  const back = () => setPath(p => p.slice(0, -1));

  const onKey = (e: KeyboardEvent) => {
    const all = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    const i = all.indexOf(document.activeElement as HTMLElement);
    const to = e.key === 'ArrowDown' ? (i + 1) % all.length : e.key === 'ArrowUp' ? (i - 1 + all.length) % all.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : -1;
    if (to >= 0) { e.preventDefault(); all[to]?.focus(); return; }
    if (e.key === 'Escape' || (e.key === 'ArrowLeft' && parent)) {
      e.preventDefault();
      e.stopPropagation();
      if (parent) back(); else onClose(true);
      return;
    }
    if (e.key === 'ArrowRight') {
      const item = shown.filter(x => !x.heading)[i - (parent ? 1 : 0)];
      if (item?.submenu) { e.preventDefault(); open(item); }
      return;
    }
    if (e.key === 'Tab') onClose(false);
  };

  return (
    <div ref={menu} className="menu" role="menu" aria-label={parent?.label ?? label} onKeyDown={onKey}
      onContextMenu={e => e.preventDefault()} style={place ?? { visibility: 'hidden' }}>
      {parent && (
        <button type="button" role="menuitem" tabIndex={-1} className="menu-item menu-back" onClick={back}>
          <span className="menu-check"><Icon name="back" size={14} /></span>{parent.label}
        </button>
      )}
      {parent?.note && <div className="menu-note" role="presentation">{parent.note}</div>}
      {shown.map((item, i) => (item.heading
        ? <div key={`${i}:${item.label}`} role="presentation" className={`menu-heading${item.group ? ' menu-group' : ''}`}>{item.label}</div>
        : (
          <button key={`${i}:${item.label}`} type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} tabIndex={-1}
            aria-checked={item.checked} aria-haspopup={item.submenu ? 'menu' : undefined}
            className={`menu-item${item.danger ? ' text-err' : ''}${item.group ? ' menu-group' : ''}`}
            onClick={() => {
              if (item.submenu) { open(item); return; }
              onClose(true);
              item.onSelect?.();
            }}>
            {(item.checked !== undefined || shown.some(x => x.checked !== undefined)) && (
              <span className="menu-check">{item.checked && <Icon name="check" size={14} />}</span>
            )}
            <span className="menu-label">{item.label}</span>
            {item.hint && <span className="menu-hint">{item.hint}</span>}
            {item.submenu && <Icon name="chevron" size={14} className="menu-more" />}
          </button>
        )))}
    </div>
  );
}

/**
 * The ⋯ menu button. trigger: the button's own content instead of the ⋯ icon (the composer's mode button). up: the
 * menu opens above the button, aligned to its left edge (for a button near the bottom of the screen). icon: another
 * icon than ⋯.
 */
export function MoreMenu({ label, items, className, trigger, up = false, icon, title }: {
  label: string; items: readonly MenuItem[]; className?: string; trigger?: ReactNode; up?: boolean; icon?: IconName;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);
  const button = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    if (!open || !button.current) { setPlace(null); return; }
    const r = button.current.getBoundingClientRect();
    setPlace(up
      ? { bottom: Math.round(window.innerHeight - r.top + 2), left: Math.max(4, Math.round(r.left)) }
      : { top: Math.round(r.bottom + 2), right: Math.max(4, Math.round(window.innerWidth - r.right)) });
  }, [open, up]);

  if (items.length === 0) return null;

  return (
    <>
      <button ref={button} type="button" className={trigger ? className : `icon-btn more-btn${className ? ` ${className}` : ''}`} aria-label={label}
        title={title} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}
        onKeyDown={e => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); setOpen(true); } }}>
        {trigger ?? <Icon name={icon ?? 'more'} size={icon ? 15 : undefined} />}
      </button>
      {open && (
        <MenuPanel label={label} items={items} place={place} ignore={button}
          onClose={refocus => { setOpen(false); if (refocus) button.current?.focus(); }} />
      )}
    </>
  );
}

/** A menu at a point (a right-click or a long press). Focus goes back to `from` when it closes from the keyboard. */
export function ContextMenu({ x, y, label, items, onClose, from }: {
  x: number; y: number; label: string; items: readonly MenuItem[]; onClose: () => void; from?: HTMLElement | null;
}) {
  const place = useMemo(() => ({ left: Math.round(x), top: Math.round(y) }), [x, y]);
  if (items.length === 0) return null;
  return (
    <MenuPanel label={label} items={items} place={place}
      onClose={refocus => { onClose(); if (refocus && from?.isConnected) from.focus(); }} />
  );
}
