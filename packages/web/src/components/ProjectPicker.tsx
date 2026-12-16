import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ProjectDetail } from '@switchboard/protocol';
import { matchRanges } from '../fuzzy.ts';
import { rankProjects, shortPath, withRecent } from '../projects.ts';
import { moveActive } from '../switcher.ts';
import { recentProjects, usePref } from '../ui.ts';
import { Icon } from './Icons.tsx';
import { useActiveRow, useWholeRows } from './listHooks.ts';

// The router composer's project picker (plan 7 P5): the @pc / @mac chip opens a searchable list of that machine's
// projects (name, folder, root tag), the recent ones first, filtered fuzzily. "Let the router choose" is first; when
// the machine is already picked, the last option clears it. On the phone it is a full-height sheet with the search
// focused; elsewhere a popover above the chip. Arrows move, Enter picks, Esc closes and gives the focus back.

export interface ProjectPickerProps {
  machine: string;
  projects: readonly ProjectDetail[];
  /** The project in the composer's prefix now (null: none, or the router chooses). */
  current: string | null;
  /** The machine is in the prefix now: offers "Clear" as the last option. */
  active: boolean;
  /** The chip it opened from: the popover sits above it, and the focus goes back to it. */
  anchor: HTMLElement | null;
  sheet: boolean;
  /** A project, or null for "Let the router choose". */
  onPick: (project: string | null) => void;
  /** Takes the machine out of the prefix. */
  onClear: () => void;
  onClose: () => void;
}

type Option = { kind: 'router' } | { kind: 'project'; project: ProjectDetail; recent: boolean } | { kind: 'clear' };

export function ProjectPicker({ machine, projects, current, active, anchor, sheet, onPick, onClear, onClose }: ProjectPickerProps) {
  const recents = usePref(recentProjects)[machine] ?? [];
  const [q, setQ] = useState('');
  const [active_, setActive] = useState(0);
  // Placed from the start (above the chip), so the search box is visible, and can take the focus, on the first paint.
  const [pos] = useState<{ left: number; bottom: number } | null>(() => (sheet || !anchor ? null : placeAbove(anchor)));
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const ranked = useMemo(() => rankProjects(projects, q, recents), [projects, q, recents]);
  const options: Option[] = useMemo(() => [
    ...(q.trim() ? [] : [{ kind: 'router' } as const]),
    ...ranked.map(r => ({ kind: 'project', ...r }) as const),
    ...(active && !q.trim() ? [{ kind: 'clear' } as const] : []),
  ], [ranked, q, active]);
  const cur = Math.min(active_, Math.max(0, options.length - 1));

  useEffect(() => {
    input.current?.focus();
    // Back to the chip, unless a pick already moved the focus on (to the message box): a second move would make the
    // iOS keyboard close and open again.
    return () => {
      const at = document.activeElement;
      if (anchor?.isConnected && (!at || at === document.body || at === input.current)) anchor.focus();
    };
  }, [anchor]);
  const hover = useActiveRow(list, cur, setActive);
  useWholeRows(list, !sheet, options.length);

  const choose = (o: Option) => {
    if (o.kind === 'clear') onClear();
    else if (o.kind === 'router') onPick(null);
    else {
      recentProjects.set(r => withRecent(r, machine, o.project.name));
      onPick(o.project.name);
    }
    onClose();
  };
  const optionId = (i: number) => `${listId}-${i}`;
  const title = `Project on the ${machine}`;
  // Esc anywhere in the picker (its Close button, or the panel itself after a click on it) closes it, and goes no further:
  // App's Esc would otherwise go Home.
  const onDialogKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
  };

  const body = (
    <>
      <div className="qp-input">
        <Icon name="search" size={15} />
        <input ref={input} role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={options.length ? optionId(cur) : undefined} aria-label={`Find a project on the ${machine}`}
          placeholder={`Find a project on the ${machine}`} value={q} autoComplete="off" spellCheck={false}
          onChange={e => { setQ(e.target.value); setActive(0); }}
          onKeyDown={e => {
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return; }
            if (e.key === 'Enter') { e.preventDefault(); if (options[cur]) choose(options[cur]); return; }
            if (e.key === 'Tab') { e.preventDefault(); return; }
            if (e.key === 'Home' || e.key === 'End') return;
            const next = moveActive(cur, options.length, e.key);
            if (next !== null) { e.preventDefault(); setActive(next); }
          }} />
      </div>
      <ul ref={list} id={listId} role="listbox" aria-label={`Projects on the ${machine}`} className="qp-list pp-list">
        {options.map((o, i) => (
          <li key={o.kind === 'project' ? o.project.name : o.kind} id={optionId(i)} role="option" data-index={i}
            aria-selected={i === cur} className={`qp-row pp-row${i === cur ? ' active' : ''}${o.kind === 'project' && o.project.name === current ? ' current' : ''}`}
            onMouseMove={e => hover(i, e)} onClick={() => choose(o)}>
            {o.kind === 'router' && (
              <>
                <span className="qp-glyph"><Icon name="router" size={14} /></span>
                <span className="pp-text"><span className="pp-name">Let the router choose</span>
                  <span className="pp-path">Any project on the {machine}</span></span>
                {active && current === null && <span className="pp-check"><Icon name="check" size={14} label="Current" /></span>}
              </>
            )}
            {o.kind === 'project' && (
              <>
                <span className="qp-glyph"><Icon name="threads" size={14} /></span>
                <span className="pp-text">
                  <span className="pp-name">{highlight(o.project.name, q)}{o.recent && <span className="pp-recent">recent</span>}</span>
                  {o.project.path && <span className="pp-path mono" title={o.project.path}>{shortPath(o.project.path, sheet ? 44 : 52)}</span>}
                </span>
                {o.project.root && <span className="pp-root mono">{o.project.root}</span>}
                {o.project.name === current && <span className="pp-check"><Icon name="check" size={14} label="Current" /></span>}
              </>
            )}
            {o.kind === 'clear' && (
              <>
                <span className="qp-glyph"><Icon name="x" size={14} /></span>
                <span className="pp-text"><span className="pp-name">Clear @{machine}</span>
                  <span className="pp-path">Send to the router instead</span></span>
              </>
            )}
          </li>
        ))}
      </ul>
      {options.length === 0 && <p className="qp-empty" role="status">{projects.length ? 'No project matches.' : `The ${machine} has no projects.`}</p>}
    </>
  );

  if (sheet) {
    return (
      <div className="pp-sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onKeyDown={onDialogKey}>
        <div className="pp-sheet-head">
          <span className="pp-sheet-title">{title}</span>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
        </div>
        {body}
      </div>
    );
  }
  return (
    <div className="pp-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="quickpick pp-popover" role="dialog" aria-modal="true" aria-label={title} style={pos ?? undefined} tabIndex={-1}
        onKeyDown={onDialogKey}>
        {body}
      </div>
    </div>
  );
}

function placeAbove(anchor: HTMLElement): { left: number; bottom: number } {
  const r = anchor.getBoundingClientRect();
  return { left: Math.max(8, Math.min(Math.round(r.left), window.innerWidth - 368)), bottom: Math.round(window.innerHeight - r.top + 4) };
}

/** The project name with the letters that matched in bold. */
export function highlight(text: string, query: string): ReactNode {
  const ranges = matchRanges(query, text);
  if (!ranges.length) return text;
  const out: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([s, e], i) => {
    if (s > at) out.push(text.slice(at, s));
    out.push(<mark key={i} className="qp-hl">{text.slice(s, e)}</mark>);
    at = e;
  });
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}
