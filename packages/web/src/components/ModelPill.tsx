import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { Effort, TaskInfo, ThreadInfo } from '@switchboard/protocol';
import { setAiChoice, useAiChoice } from '../aiChoice.ts';
import { useApp, useServices, type Services } from '../app.ts';
import { errorText } from '../api.ts';
import { defaultOptionLabel, EFFORTS, modelChoices, pillLabels, sameModel, type ModelEffort } from '../modelEffort.ts';
import { withTasks, withThread } from '../store.ts';
import { Icon } from './Icons.tsx';

// The composer's model and effort pill (plan 7 P2), VS Code style: "Sonnet · high ⌄", in the bottom row before Send.
// In a task tab it shows and sets the task's model (live while the process runs) and effort (from its next start); in
// the Router tab, the thread's defaults for new tasks, falling back visibly to the Settings defaults. Its menu has two
// radio groups, Model and Effort, and stays open while you pick both. The label shortens with the composer's width
// (measured: useFitLevel): full, then the values in force, then the model's initial letter. In the Router tab its menu
// also picks the AI for new tasks (aiChoice.ts): Claude, or GPT through the Codex CLI on the account's default model, when
// the pill says just "GPT" and the Claude model and effort do not apply.

/** What the pill (and the palette's Model ▸ / Effort ▸) changes: a task, or a thread's defaults for new tasks. */
export type ModelTarget = { kind: 'task'; task: TaskInfo } | { kind: 'thread'; thread: ThreadInfo };

export function targetValues(target: ModelTarget): ModelEffort {
  return target.kind === 'task'
    ? { model: target.task.model, effort: target.task.effort }
    : { model: target.thread.taskModel, effort: target.thread.taskEffort };
}

/** Sets the model: the task's (POST /api/tasks/:id/model) or the thread's default (PATCH taskModel). */
export async function setTargetModel({ api, store }: Pick<Services, 'api' | 'store'>, target: ModelTarget, model: string | null): Promise<void> {
  if (target.kind === 'task') {
    const t = await api.setTaskModel(target.task.id, model);
    store.set(s => withTasks(s, [t]));
  } else {
    const t = await api.patchThread(target.thread.id, { taskModel: model });
    store.set(s => withThread(s, t));
  }
}

/** Sets the effort: the task's (from its next start) or the thread's default (PATCH taskEffort). */
export async function setTargetEffort({ api, store }: Pick<Services, 'api' | 'store'>, target: ModelTarget, effort: Effort | null): Promise<void> {
  if (target.kind === 'task') {
    const t = await api.setTaskEffort(target.task.id, effort);
    store.set(s => withTasks(s, [t]));
  } else {
    const t = await api.patchThread(target.thread.id, { taskEffort: effort });
    store.set(s => withThread(s, t));
  }
}

/** The Settings defaults a thread's Default falls back to; null for a task (its Default is Claude's). */
export function useFallback(target: ModelTarget): ModelEffort | null {
  const settings = useApp(s => s.settings);
  if (target.kind === 'task') return null;
  return { model: settings?.taskModel ?? null, effort: settings?.taskEffort ?? null };
}

export function ModelPill({ target }: { target: ModelTarget }) {
  const services = useServices();
  const fallback = useFallback(target);
  const own = targetValues(target);
  const subject = target.kind === 'task' ? 'Task model and effort' : 'Model and effort for new tasks';
  const ai = useAiChoice(target.kind === 'thread' ? target.thread.id : null);
  const gpt = target.kind === 'thread' && ai === 'codex';
  const labels = gpt
    ? { full: 'GPT', medium: 'GPT', short: 'GPT', title: "AI for new tasks: GPT (Codex), the account's default model" }
    : pillLabels(own, fallback, subject);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pos, setPos] = useState<{ bottom: number; right: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const level = useFitLevel(button, measure);
  const ids = useId();

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(t);
  }, [error]);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const r = button.current.getBoundingClientRect();
    setPos({ bottom: Math.round(window.innerHeight - r.top + 2), right: Math.max(4, Math.round(window.innerWidth - r.right)) });
  }, [open]);

  useEffect(() => {
    if (!open || !pos) return;
    const items = menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]');
    (menu.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]') ?? items?.[0])?.focus();
    const away = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) close(false);
    };
    const resize = () => close(false);
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('resize', resize);
    return () => { document.removeEventListener('pointerdown', away, true); window.removeEventListener('resize', resize); };
    // Only when it opens and is placed: picking keeps the focus where it is.
  }, [open, pos !== null]);

  const pickModel = (model: string | null) => {
    if (sameModel(model, own.model)) return;
    setTargetModel(services, target, model).catch(e => setError(errorText(e)));
  };
  const pickEffort = (effort: Effort | null) => {
    if (effort === own.effort) return;
    setTargetEffort(services, target, effort).catch(e => setError(errorText(e)));
  };

  const onKey = (e: KeyboardEvent) => {
    const all = Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? []);
    const i = all.indexOf(document.activeElement as HTMLElement);
    const to = e.key === 'ArrowDown' ? (i + 1) % all.length : e.key === 'ArrowUp' ? (i - 1 + all.length) % all.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : -1;
    if (to >= 0) { e.preventDefault(); all[to]?.focus(); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    if (e.key === 'Tab') close(false);
  };

  const models = modelChoices(own.model);
  const note = target.kind === 'task' ? `${ids}-note` : undefined;
  return (
    <>
      <button ref={button} type="button" className={`model-pill${own.model || own.effort || gpt ? ' set' : ''}`} aria-haspopup="menu" aria-expanded={open}
        aria-label={labels.title} title={labels.title} onClick={() => setOpen(o => !o)}
        onKeyDown={e => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); setOpen(true); } }}>
        <span className="pill-face" data-fit={['full', 'medium', 'short'][level]}>
          <span className="pill-text">{[labels.full, labels.medium, labels.short][level]}</span>
          <Icon name="chevronDown" size={12} />
        </span>
      </button>
      <span ref={measure} className="pill-measure" aria-hidden="true">
        {[labels.full, labels.medium, labels.short].map((l, i) => (
          <span key={i} className="pill-face"><span className="pill-text">{l}</span><Icon name="chevronDown" size={12} /></span>
        ))}
      </span>
      {open && (
        <div ref={menu} className="menu model-menu" role="menu" aria-label={subject} onKeyDown={onKey} style={pos ?? { visibility: 'hidden' }}>
          {target.kind === 'thread' && <div className="menu-caption">Defaults for new tasks in this thread</div>}
          {target.kind === 'thread' && (
            <div role="group" aria-labelledby={`${ids}-ai`}>
              <div className="menu-heading" id={`${ids}-ai`}>AI</div>
              <MenuRadio checked={!gpt} onSelect={() => setAiChoice(target.thread.id, 'claude')} label="Claude" />
              <MenuRadio checked={gpt} onSelect={() => setAiChoice(target.thread.id, 'codex')} label="GPT (Codex)" describedBy={gpt ? `${ids}-gpt` : undefined} />
              {gpt && <div className="menu-note" id={`${ids}-gpt`}>On the account's default GPT model, and only on machines with Codex signed in.</div>}
            </div>
          )}
          {!gpt && <>
          <div role="group" aria-labelledby={`${ids}-model`} className={target.kind === 'thread' ? 'menu-group' : undefined}>
            <div className="menu-heading" id={`${ids}-model`}>Model</div>
            {models.map(c => (
              <MenuRadio key={c.id ?? 'default'} checked={sameModel(c.id, own.model)} onSelect={() => pickModel(c.id)}
                label={c.id === null ? defaultOptionLabel(fallback?.model ?? null, 'model') : c.label} />
            ))}
          </div>
          <div role="group" aria-labelledby={`${ids}-effort`} className="menu-group">
            <div className="menu-heading" id={`${ids}-effort`}>Effort</div>
            <MenuRadio checked={own.effort === null} onSelect={() => pickEffort(null)} describedBy={note}
              label={defaultOptionLabel(fallback?.effort ?? null, 'effort')} />
            {EFFORTS.map(e => <MenuRadio key={e} checked={own.effort === e} onSelect={() => pickEffort(e)} label={e} describedBy={note} />)}
            {note && <div className="menu-note" id={note}>Effort applies at the task's next start.</div>}
          </div>
          </>}
        </div>
      )}
      {error && <div className="toast" role="alert" onClick={() => setError(null)}>{error}</div>}
    </>
  );
}

/**
 * Which label fits (0 full, 1 medium, 2 short): the widest whose face, measured off screen, fits the row's width left
 * over by everything else in it (the chips, the mode button, Stop, Send). Measured again when the row, any of its
 * other controls or the labels change size, and when controls come and go (Stop).
 */
function useFitLevel(button: RefObject<HTMLButtonElement | null>, measure: RefObject<HTMLSpanElement | null>): number {
  const [level, setLevel] = useState(0);
  useLayoutEffect(() => {
    const btn = button.current;
    const faces = measure.current;
    const row = btn?.closest<HTMLElement>('.composer-row');
    if (!btn || !faces || !row) return;
    const inFlow = (el: Element) => el !== btn && el !== faces && !el.classList.contains('composer-spacer')
      && !['fixed', 'absolute'].includes(getComputedStyle(el).position);
    const fit = () => {
      const others = Array.from(row.children).filter(inFlow);
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
      const cs = getComputedStyle(btn);
      const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
      const used = others.reduce((w, el) => w + el.getBoundingClientRect().width, 0) + gap * (others.length + 1);
      const room = row.clientWidth - used - pad;
      const widths = Array.from(faces.children).map(f => f.getBoundingClientRect().width);
      const i = widths.findIndex(w => w <= room);
      setLevel(i < 0 ? widths.length - 1 : i);
    };
    const sizes = new ResizeObserver(fit);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(row);
      for (const f of Array.from(faces.children)) sizes.observe(f);
      for (const el of Array.from(row.children).filter(inFlow)) sizes.observe(el);
    };
    const kids = new MutationObserver(() => { watch(); fit(); });
    kids.observe(row, { childList: true });
    watch();
    fit();
    return () => { sizes.disconnect(); kids.disconnect(); };
  }, [button, measure]);
  return level;
}

function MenuRadio({ label, checked, onSelect, describedBy }: { label: string; checked: boolean; onSelect: () => void; describedBy?: string }) {
  return (
    <button type="button" role="menuitemradio" tabIndex={-1} aria-checked={checked} aria-describedby={describedBy} className="menu-item"
      onClick={onSelect} onKeyDown={e => { if (e.key === ' ') { e.preventDefault(); onSelect(); } }}>
      <span className="menu-check">{checked && <Icon name="check" size={14} />}</span>
      {label}
    </button>
  );
}
