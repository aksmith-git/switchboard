import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { TaskInfo } from '@switchboard/protocol';
import { ROUTER_TAB } from '../route.ts';
import { wheelToLeft } from '../scroll.ts';
import { waitingJobs } from '../backgroundJobs.ts';
import { JobBadge } from './BackgroundJobs.tsx';
import { StateGlyph } from './Glyphs.tsx';
import { shownState } from '../subagents.ts';
import { Icon } from './Icons.tsx';

// The tab strip (HANDOFF-B §5): Router pinned first, then the thread's task tabs in creation order. A real tablist:
// arrow keys move between tabs and select them, Home and End jump, Delete closes a task tab. The strip scrolls
// sideways with no scroll bar (a vertical mouse wheel scrolls it too) and keeps the active tab in view. Closing a tab
// only hides it (the ⋯ menu, a middle click, Delete, or the × a fine pointer shows on hover); it never stops the task.
// A middle click on the selected Router tab goes Home instead (the thread stays as it is: nothing is deleted or stopped).

export interface TabStripProps {
  /** Shown as the Router tab; null leaves it out (the Wide and Desktop task group). */
  router: { label: string } | null;
  tasks: readonly TaskInfo[];
  /** The selected tab: ROUTER_TAB or a task id. */
  active: string | null;
  onSelect: (tab: string) => void;
  onClose: (taskId: string) => void;
  /**
   * A middle click on the Router tab (the thread's own tab, which cannot be hidden): closes the thread's workspace and
   * goes Home. Only when the Router tab is the selected one. Omitted (the Wide task group): the Router tab is inert.
   */
  onCloseRouter?: () => void;
  /** The id of the panel the tabs control. */
  panelId: string;
  label: string;
  /** Before the tabs (Short: Back) and after them (the ⋯ menu). */
  lead?: ReactNode;
  trail?: ReactNode;
}

/** A middle press would start the browser's autoscroll on Windows before the click is seen. */
const noAutoscroll = (e: MouseEvent<HTMLElement>) => { if (e.button === 1) e.preventDefault(); };

export function TabStrip({ router, tasks, active, onSelect, onClose, onCloseRouter, panelId, label, lead, trail }: TabStripProps) {
  const list = useRef<HTMLDivElement>(null);
  const ids = [...(router ? [ROUTER_TAB] : []), ...tasks.map(t => t.id)];

  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, tasks.length]);

  // A vertical mouse wheel scrolls the strip sideways. React's onWheel is passive, so preventDefault needs a listener.
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const left = wheelToLeft(e, el);
      if (left === null) return;
      e.preventDefault();
      el.scrollLeft = left;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = ids.indexOf((e.target as HTMLElement).dataset.tab ?? '');
    if (i < 0) return;
    const to = e.key === 'ArrowRight' ? (i + 1) % ids.length : e.key === 'ArrowLeft' ? (i - 1 + ids.length) % ids.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : -1;
    if (to >= 0) {
      e.preventDefault();
      onSelect(ids[to]);
      list.current?.querySelector<HTMLElement>(`[data-tab="${ids[to]}"]`)?.focus();
    } else if (e.key === 'Delete' && ids[i] !== ROUTER_TAB) {
      e.preventDefault();
      onClose(ids[i]);
    }
  };

  // Only the selected tab is in the Tab order (roving tabindex); with none selected, the first.
  const focusable = ids.includes(active ?? '') ? active : ids[0];

  return (
    <div className="tabstrip">
      {lead}
      <div ref={list} className="tabs" role="tablist" aria-label={label} onKeyDown={onKey}>
        {router && (
          <button type="button" role="tab" id={`tab-${panelId}-router`} data-tab={ROUTER_TAB} aria-selected={active === ROUTER_TAB}
            aria-controls={panelId} tabIndex={focusable === ROUTER_TAB ? 0 : -1} className="tab" onClick={() => onSelect(ROUTER_TAB)}
            onMouseDown={noAutoscroll} onAuxClick={e => { if (e.button === 1) { e.preventDefault(); if (active === ROUTER_TAB) onCloseRouter?.(); } }}>
            <Icon name="router" size={14} className="tab-icon" />
            <span className="tab-label">{router.label}</span>
          </button>
        )}
        {tasks.map(t => (
          <button key={t.id} type="button" role="tab" id={`tab-${panelId}-${t.id}`} data-tab={t.id} aria-selected={active === t.id}
            aria-controls={panelId} tabIndex={focusable === t.id ? 0 : -1} className="tab" title={t.title}
            onClick={() => onSelect(t.id)} onMouseDown={noAutoscroll} onAuxClick={e => { if (e.button === 1) { e.preventDefault(); onClose(t.id); } }}>
            <StateGlyph state={shownState(t)} />
            <span className="tab-label">{t.title}</span>
            <JobBadge count={waitingJobs(t)} />
            {t.mode === 'bypass' && <span className="badge-bypass">Bypass</span>}
            <span className="tab-close" aria-hidden="true" onClick={e => { e.stopPropagation(); onClose(t.id); }}><Icon name="close" size={12} /></span>
          </button>
        ))}
      </div>
      {trail}
    </div>
  );
}
