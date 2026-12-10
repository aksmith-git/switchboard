import { useRef, type KeyboardEvent, type ReactNode } from 'react';

// The controls Settings' rows use (HANDOFF-B §9: rows with a label, a muted note and the control on the right, no
// plain form look): a switch, a segmented radio group and a native select in the design's tokens.

export function SetRow({ label, note, children }: { label: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-text">
        <span className="set-label">{label}</span>
        {note && <span className="set-note">{note}</span>}
      </div>
      {children && <div className="set-control">{children}</div>}
    </div>
  );
}

export function Switch({ label, on, disabled, onChange }: { label: string; on: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} className={`switch-btn${on ? ' on' : ''}`}
      onClick={() => onChange(!on)}>
      <span className="switch-track"><span className="switch-thumb" /></span>
    </button>
  );
}

/** A radio group drawn as joined buttons (arrow keys move and pick, as in a native one). */
export function Segmented<T extends string | number>({ label, value, options, onChange, disabled }: {
  label: string;
  value: T;
  /** The value, the visible text, and an accessible name when the text is a letter ("S" → "Small"). */
  options: readonly (readonly [T, string, string?])[];
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  const group = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const i = (options.findIndex(([v]) => v === value) + step + options.length) % options.length;
    onChange(options[i][0]);
    group.current?.querySelectorAll<HTMLElement>('[role="radio"]')[i]?.focus();
  };
  return (
    <div ref={group} className="segmented" role="radiogroup" aria-label={label} onKeyDown={onKey}>
      {options.map(([v, text, name]) => (
        <button key={String(v)} type="button" role="radio" aria-checked={value === v} tabIndex={value === v ? 0 : -1} disabled={disabled}
          aria-label={name} title={name} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>{text}</button>
      ))}
    </div>
  );
}

/** A native select (the phone's wheel, the desktop's list), styled with the tokens. '' stands for null. */
export function Select<T extends string>({ label, value, options, onChange, disabled }: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <select className="select" aria-label={label} value={value} disabled={disabled} onChange={e => onChange(e.target.value as T)}>
      {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
    </select>
  );
}
