import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { TaskInfo } from '@switchboard/protocol';
import { useApp, useFinePointer, useLayout, useServices } from '../app.ts';
import { errorText } from '../api.ts';
import { canSend, checkFile, fallbackName, MAX_BYTES, pastedFiles, showsThumb, type Chip } from '../attachments.ts';
import { completeProject, gptFor, inlineProjectQuery, messageFor, sendsOnKey, splitPrefix, toggleBypass, withTarget, type AiChoice } from '../composer.ts';
import { taskBusy } from '../format.ts';
import { chipText, machineProjects, rankProjects, withRecent } from '../projects.ts';
import { completeSlash, enterSends as slashEnterSends, filterSlash, slashQuery, type SlashItem } from '../slash.ts';
import { shrinkQueued } from '../shrinkImage.ts';
import { withChips, withDraft } from '../store.ts';
import { moveActive } from '../switcher.ts';
import { recentProjects, usePref } from '../ui.ts';
import { useTaskControls } from './actions.tsx';
import { AttachmentChips } from './Attachments.tsx';
import { AutoTextarea } from './AutoTextarea.tsx';
import { Confirm } from './Confirm.tsx';
import { Icon } from './Icons.tsx';
import { useActiveRow } from './listHooks.ts';
import { MoreMenu } from './Menu.tsx';
import { highlight, ProjectPicker } from './ProjectPicker.tsx';
import type { SlashOutcome } from './SlashCommands.tsx';
import { SlashMenu } from './SlashMenu.tsx';

// The message box (HANDOFF-B §5): one bordered box, the text on top and the controls inside it along the bottom, all
// on one row at 375 px. Each control has a 44 px hit area around a smaller face (30 px chips, a 32 px send square);
// under a fine pointer they shrink. The text lives in the store, so a fold or rotation never loses it.

/** The composer's text box id for a draft key, so a card can put the focus there ("Ask for changes"). */
export const composerId = (draft: string): string => `composer-${draft.replace(/[^a-z0-9-]/gi, '-')}`;

/** The files of chips that may still be uploaded (Retry), by chip key. Outside React, so they survive a tab switch. */
const pendingFiles = new Map<string, File>();
/** The uploads in progress, by chip key: removing the chip aborts its upload. */
const uploads = new Map<string, AbortController>();
const EMPTY_CHIPS: readonly Chip[] = [];
const newChipKey = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

interface Props {
  /** The store key of this composer's draft (draftKey('thread' | 'task', id)). */
  draft: string;
  /** The thread the attachments are uploaded to (a task's thread for a task composer). */
  threadId: string;
  label: string;
  placeholder: string;
  /** Machine names for the @ chips (the router composer). */
  machines?: readonly string[];
  /** Controls at the left of the bottom row, when there are no chips (the task's mode button). */
  lead?: ReactNode;
  /** Controls just before Send (the task's Stop). */
  trail?: ReactNode;
  /** The model and effort pill (plan 7 P2), after the spacer and before trail and Send. */
  pill?: ReactNode;
  /**
   * Sends the message; the draft and its chips are cleared once it resolves. For the router composer a project picked
   * in the prefix (`@pc/<project>`) comes separately (messageFor), the text keeping `@pc`. attachments: the chips'
   * upload ids (the text may be empty when there are some).
   */
  onSend: (text: string, project: string | undefined, attachments: string[], agent?: AiChoice) => Promise<void>;
  /** Router composer: the AI for a task it starts (the model pill's choice); sent with a message to a machine. */
  ai?: AiChoice;
  disabled?: boolean;
  /**
   * The slash command menu's list (plan 8, S2): typing `/` at the very start opens it above the box. Absent: no menu.
   */
  commands?: readonly SlashItem[];
  /** The box got the focus or the menu opened: fetch Claude's commands now, if not yet. */
  onCommandsWanted?: () => void;
  /**
   * Runs a sent message if it is one of Switchboard's commands (S3) instead of sending it; null: send it as typed.
   * Throws for a bad argument (shown as the error, the text kept).
   */
  onSlash?: (text: string) => Promise<SlashOutcome | null>;
}

/**
 * The chips write the same `@pc` / `@pc!` / `@pc/<project>` prefix the coordinator parses, so typing the prefix and
 * using a chip are the same thing. A machine chip opens the project picker (plan 7 P5), and typing `@pc/` offers the
 * same list inline. A message sent with `!` asks for confirmation first.
 */
export function Composer({ draft, threadId, label, placeholder, machines = [], lead, trail, pill, onSend, disabled, commands, onCommandsWanted, onSlash, ai = 'claude' }: Props) {
  const { api, store } = useServices();
  const text = useApp(s => s.drafts[draft] ?? '');
  const chips = useApp(s => s.chips[draft] ?? EMPTY_CHIPS);
  const fileInput = useRef<HTMLInputElement>(null);
  const statuses = useApp(s => s.machines);
  const layout = useLayout();
  const enterSends = useFinePointer();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [picker, setPicker] = useState<{ machine: string; anchor: HTMLElement } | null>(null);
  const [inlineActive, setInlineActive] = useState(0);
  const [inlineDismissed, setInlineDismissed] = useState<string | null>(null);
  const [slashActive, setSlashActive] = useState<number | null>(null);
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const recents = usePref(recentProjects);
  const setText = (t: string) => store.set(s => withDraft(s, draft, t));
  const { prefix, body } = splitPrefix(text, machines);
  // GPT picked in the model pill (router composer): only where the machine can run it (MachineStatus.gpt); the reason
  // (or a warning) shows under the box while that machine is the target.
  const gpt = gptFor(statuses.find(m => m.name === prefix.machine));
  const gptNote = machines.length && ai === 'codex' && prefix.machine ? gpt.problem : null;
  const aiName = ai === 'codex' ? 'GPT' : 'Claude';
  const inputId = composerId(draft);
  const focusNow = () => {
    const el = document.getElementById(inputId) as HTMLTextAreaElement | null;
    if (!el || document.activeElement === el) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
  };
  // Straight away (inside the tap, which iOS needs to open the keyboard), and once more after the render, which is a
  // no-op when the box already has the focus. No scrollIntoView: the keyboard inset (keyboardInset.ts) places the box.
  const focusInput = () => { focusNow(); requestAnimationFrame(focusNow); };

  // Typing `@pc/`: the machine's projects, ranked by what follows the slash, in a list above the box.
  const inline = machines.length ? inlineProjectQuery(text, machines) : null;
  const inlineList = useMemo(() => {
    if (!inline || inlineDismissed === text) return [];
    return rankProjects(machineProjects(statuses.find(m => m.name === inline.machine)), inline.query, recents[inline.machine] ?? []).slice(0, 8);
  }, [inline?.machine, inline?.query, inlineDismissed, text, statuses, recents]);
  const inlineCur = Math.min(inlineActive, Math.max(0, inlineList.length - 1));
  const listId = `${inputId}-projects`;
  const inlineEl = useRef<HTMLUListElement>(null);
  const hoverInline = useActiveRow(inlineEl, inlineCur, setInlineActive);
  const completeInline = (name: string) => {
    if (!inline) return;
    recentProjects.set(r => withRecent(r, inline.machine, name));
    setText(completeProject(text, machines, name));
    setInlineActive(0);
    focusInput();
  };

  // Typing `/` at the very start: the command menu (S2), filtered by the name typed so far, the best match highlighted
  // until the arrows or the pointer move it.
  const slashQ = commands ? slashQuery(text) : null;
  const slash = useMemo(() => (slashQ === null || slashDismissed === text || !commands ? null : filterSlash(commands, slashQ)),
    [slashQ, slashDismissed, text, commands]);
  const slashFlat = useMemo(() => slash?.sections.flatMap(s => s.items) ?? [], [slash]);
  const slashOpen = slashFlat.length > 0 && !inlineList.length;
  const slashCur = Math.min(slashActive ?? slash?.active ?? 0, Math.max(0, slashFlat.length - 1));
  const slashId = `${inputId}-commands`;
  const wantsCommands = slashQ !== null;
  useEffect(() => { if (wantsCommands) onCommandsWanted?.(); }, [wantsCommands, onCommandsWanted]);
  const completeSlashItem = (item: SlashItem) => {
    setText(completeSlash(item.name));
    setSlashActive(null);
    focusInput();
  };

  // Attachments (plan 9): each file becomes a chip and starts uploading at once; Send waits until every chip is done.
  // The chips live in the store under the draft key, so they survive a tab switch; their previews are revoked when they
  // leave the store (main.tsx).
  const patchChip = (key: string, p: Partial<Chip>) =>
    store.set(s => withChips(s, draft, c => (c.some(x => x.key === key) ? c.map(x => (x.key === key ? { ...x, ...p } : x)) : c)));
  const upload = async (key: string, f0: File) => {
    uploads.get(key)?.abort();
    const ctl = new AbortController();
    uploads.set(key, ctl);
    patchChip(key, { state: 'uploading', progress: 0, error: undefined });
    try {
      const f = await shrinkQueued(f0, ctl.signal);
      const up = await api.upload(threadId, f, f.name, p => patchChip(key, { progress: p }), { signal: ctl.signal });
      pendingFiles.delete(key);
      patchChip(key, { state: 'done', progress: 1, id: up.id, name: up.name, size: up.size, mime: up.mime });
    } catch (e) {
      // A removed chip's upload was aborted: nothing to show (patchChip finds no chip).
      patchChip(key, { state: 'failed', error: errorText(e) });
    } finally {
      if (uploads.get(key) === ctl) uploads.delete(key);
    }
  };
  /** The chips that count towards the limit (not the refused or failed ones), as the store has them now. */
  const counted = () => (store.get().chips[draft] ?? []).filter(c => c.state !== 'failed').length;
  const addFiles = (files: readonly File[]) => {
    if (disabled || !files.length) return;
    let count = counted();
    for (const f0 of files) {
      const key = newChipKey();
      const mime = f0.type || 'application/octet-stream';
      // A file with no name (some pastes) goes up under the name its chip shows.
      const f = f0.name ? f0 : new File([f0], fallbackName(f0.type), { type: f0.type, lastModified: f0.lastModified });
      const refused = checkFile(f, count);
      const chip: Chip = {
        key, name: f.name, size: f.size, mime, progress: 0,
        state: refused ? 'failed' : 'uploading', error: refused ?? undefined,
        preview: showsThumb(mime) ? URL.createObjectURL(f) : undefined,
      };
      // A file over the size limit can never go; one over the count can once a chip is removed (Retry).
      if (f.size <= MAX_BYTES) pendingFiles.set(key, f);
      store.set(s => withChips(s, draft, c => [...c, chip]));
      if (refused) continue;
      count++;
      void upload(key, f);
    }
  };
  const retry = (key: string) => {
    const f = pendingFiles.get(key);
    if (!f) return;
    const refused = checkFile(f, counted());
    if (refused) patchChip(key, { error: refused });
    else void upload(key, f);
  };
  const removeChip = (key: string) => {
    pendingFiles.delete(key);
    uploads.get(key)?.abort();
    uploads.delete(key);
    store.set(s => withChips(s, draft, c => c.filter(x => x.key !== key)));
  };

  useEffect(() => {
    if (!status) return;
    const t = setTimeout(() => setStatus(null), 6000);
    return () => clearTimeout(t);
  }, [status]);

  const send = async () => {
    setConfirming(false);
    setSending(true);
    setError(null);
    setStatus(null);
    try {
      const sent = text.trim();
      const outcome = onSlash ? await onSlash(sent) : null;
      if (outcome) {
        setText(outcome.draft ?? '');
        setSlashDismissed(null);
        if (outcome.status) setStatus(outcome.status);
        if (outcome.picker) {
          const chip = document.getElementById(inputId)?.closest('.composer')?.querySelector<HTMLElement>(`.chip-machine[data-machine="${CSS.escape(outcome.picker)}"]`);
          if (chip) setPicker({ machine: outcome.picker, anchor: chip });
        }
        if (outcome.draft) focusInput();
        return;
      }
      const m = machines.length ? messageFor(sent, machines) : { text: sent };
      const attached = chips.flatMap(c => (c.id ? [c.id] : []));
      // GPT picked for a machine that cannot run it (it changed since, or another machine): say why, send nothing.
      if (prefix.machine && ai === 'codex' && !gpt.ready) { setError(gpt.problem); return; }
      await onSend(m.text, m.project, attached, prefix.machine ? ai : undefined);
      setText('');
      // Only the chips that went: one added while it was sending stays for the next message.
      const went = new Set(chips.map(c => c.key));
      store.set(s => withChips(s, draft, c => c.filter(x => !went.has(x.key))));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSending(false);
    }
  };
  const trySend = () => {
    if (!canSend(body, chips) || sending || disabled) return;
    if (prefix.bypass) setConfirming(true);
    else void send();
  };

  return (
    <div className="composer"
      // Files dropped on the box attach (a fine pointer's way; the paperclip is the touch one).
      onDragOver={e => { if (!disabled && e.dataTransfer.types.includes('Files')) e.preventDefault(); }}
      onDrop={e => { if (e.dataTransfer.files.length) { e.preventDefault(); addFiles([...e.dataTransfer.files]); } }}>
      {error && <div className="composer-error" role="alert">{error}</div>}
      {status && <div className="composer-status" role="status">{status}</div>}
      {gptNote && <div className={`composer-status gpt-note${gpt.ready ? '' : ' blocked'}`} role="status">{gptNote}</div>}
      {slashOpen && slash && (
        <SlashMenu id={slashId} sections={slash.sections} active={slashCur} query={slashQ ?? ''} onActive={setSlashActive} onPick={completeSlashItem} />
      )}
      {inlineList.length > 0 && inline && (
        <ul ref={inlineEl} id={listId} role="listbox" aria-label={`Projects on the ${inline.machine}`} className="inline-projects">
          {inlineList.map((r, i) => (
            <li key={r.project.name} id={`${listId}-${i}`} role="option" data-index={i} aria-selected={i === inlineCur}
              className={`qp-row pp-row${i === inlineCur ? ' active' : ''}`} onMouseDown={e => e.preventDefault()}
              onMouseMove={e => hoverInline(i, e)} onClick={() => completeInline(r.project.name)}>
              <span className="qp-glyph"><Icon name="threads" size={14} /></span>
              <span className="pp-text"><span className="pp-name">{highlight(r.project.name, inline.query)}{r.recent && <span className="pp-recent">recent</span>}</span></span>
              {r.project.root && <span className="pp-root mono">{r.project.root}</span>}
            </li>
          ))}
        </ul>
      )}
      <div className={`composer-box${disabled ? ' disabled' : ''}${machines.length ? ' composer-router' : ''}`}>
        {chips.length > 0 && (
          <AttachmentChips items={chips} onRemove={removeChip} onRetry={retry} canRetry={key => pendingFiles.has(key)} />
        )}
        <AutoTextarea id={inputId} className="composer-input" rows={1} value={text} disabled={disabled} aria-label={label}
          // A pasted file or image (a screenshot) attaches; pasted text goes in as usual, also when it comes with a
          // picture of itself (Office cells).
          onPaste={e => {
            const f = pastedFiles([...e.clipboardData.files], e.clipboardData.getData('text/plain'));
            if (f.length) { e.preventDefault(); addFiles(f); }
          }}
          placeholder={placeholder} onChange={e => { setText(e.target.value); setInlineActive(0); setSlashActive(null); setStatus(null); }}
          // Fetch Claude's commands once the box is in use, so the list is there by the time `/` is typed.
          onFocus={onCommandsWanted}
          // While the command menu is open the box is its combobox (S2); otherwise a plain text box.
          role={slashOpen ? 'combobox' : undefined} aria-expanded={slashOpen ? true : undefined}
          aria-autocomplete={slashOpen ? 'list' : undefined} aria-haspopup={slashOpen ? 'listbox' : undefined}
          aria-controls={slashOpen ? slashId : inlineList.length ? listId : undefined}
          aria-activedescendant={slashOpen ? `${slashId}-${slashCur}` : inlineList.length ? `${listId}-${inlineCur}` : undefined}
          onKeyDown={e => {
            if (slashOpen && !e.nativeEvent.isComposing) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setSlashActive(moveActive(slashCur, slashFlat.length, e.key) ?? 0);
                return;
              }
              const item = slashFlat[slashCur];
              // A whole command that takes no argument (`/stop`): Enter sends it, as in Claude Code.
              if (e.key === 'Enter' && enterSends && !e.shiftKey && slashEnterSends(text, item)) { e.preventDefault(); trySend(); return; }
              if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) { e.preventDefault(); completeSlashItem(item); return; }
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setSlashDismissed(text); return; }
            }
            if (inlineList.length) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setInlineActive(moveActive(inlineCur, inlineList.length, e.key) ?? 0);
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); completeInline(inlineList[inlineCur].project.name); return; }
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setInlineDismissed(text); return; }
            }
            if (sendsOnKey(e.nativeEvent, enterSends)) { e.preventDefault(); trySend(); }
          }} />
        {/* A tap on a button here must not blur the box: the keyboard would close and open again (iOS). Only mousedown: preventing pointerdown makes WebKit drop the tap. */}
        <div className="composer-row"
          onMouseDown={e => { if ((e.target as Element).closest('.composer-chips button, .att-btn, .send-btn')) e.preventDefault(); }}>
          {machines.length > 0 ? (
            <div className="composer-chips">
              {machines.map(m => {
                const on = prefix.machine === m;
                return (
                  <button key={m} type="button" className={`chip chip-machine${on && prefix.project ? ' chip-project' : ''}`} aria-pressed={on} data-machine={m}
                    aria-haspopup="dialog" aria-label={chipText(m, on ? prefix.project : null)}
                    title={on && prefix.project ? `To ${prefix.project} on the ${m}. Pick another project` : `Send straight to the ${m}: pick a project`}
                    onClick={e => setPicker({ machine: m, anchor: e.currentTarget })}>
                    <span className="chip-face">{chipText(m, on ? prefix.project : null)}</span>
                  </button>
                );
              })}
              <button type="button" className="chip chip-bypass" aria-pressed={prefix.bypass} aria-label="Bypass mode"
                title={prefix.machine ? 'Bypass: run every tool without asking' : 'Pick a machine first'}
                disabled={!prefix.machine} onClick={() => setText(toggleBypass(text, machines))}>
                <span className="chip-face">!</span>
              </button>
            </div>
          ) : lead}
          {/* The system picker: on the iPhone, Photo Library, Take Photo or Choose File. */}
          <button type="button" className="composer-btn att-btn" aria-label="Attach files" title="Attach files" disabled={disabled}
            onClick={() => fileInput.current?.click()}>
            <Icon name="paperclip" size={18} />
          </button>
          <input ref={fileInput} type="file" multiple hidden data-testid="attach-input" tabIndex={-1}
            onChange={e => { addFiles([...(e.target.files ?? [])]); e.target.value = ''; }} />
          <span className="composer-spacer" />
          {pill}
          {trail}
          <button type="button" className="composer-btn send-btn" disabled={!canSend(body, chips) || sending || disabled} onClick={trySend}
            aria-label={sending ? 'Sending' : 'Send'}>
            <span className="send-face"><Icon name="send" /></span>
          </button>
        </div>
      </div>
      {confirming && (
        <Confirm title="Send in Bypass mode?" danger confirmLabel="Send in Bypass"
          body={`${aiName} will run every tool on the ${prefix.machine} without asking, including commands that change or delete files.`}
          onConfirm={() => void send()} onCancel={() => setConfirming(false)} />
      )}
      {picker && (
        <ProjectPicker machine={picker.machine} anchor={picker.anchor} sheet={layout.kind === 'compact'}
          projects={machineProjects(statuses.find(m => m.name === picker.machine))}
          current={prefix.machine === picker.machine ? prefix.project : null} active={prefix.machine === picker.machine}
          onPick={project => { setText(withTarget(text, machines, picker.machine, project)); focusInput(); }}
          onClear={() => setText(withTarget(text, machines, null, null))}
          onClose={() => setPicker(null)} />
      )}
    </div>
  );
}

/**
 * The task composer's controls (D10): the mode button (shield "Auto ⌄", or bolt "Bypass" in err red) with a menu of
 * Auto and Bypass (which asks first), and Stop while the task runs.
 */
export function useTaskComposerControls(task: TaskInfo | undefined): { lead: ReactNode; trail: ReactNode } {
  const controls = useTaskControls(task);
  if (!task) return { lead: null, trail: null };
  const bypass = task.mode === 'bypass';
  const lead = (
    <>
      <MoreMenu label={`Permission mode: ${bypass ? 'Bypass' : 'Auto'}`} up className={`mode-btn${bypass ? ' bypass' : ''}`}
        trigger={<><Icon name={bypass ? 'bolt' : 'shield'} size={15} /><span>{bypass ? 'Bypass' : 'Auto'}</span><Icon name="chevronDown" size={12} /></>}
        items={[
          { label: 'Auto', checked: !bypass, onSelect: () => controls.setMode('auto') },
          { label: 'Bypass', checked: bypass, danger: true, onSelect: () => { if (!bypass) controls.askBypass(); } },
        ]} />
      {controls.dialog}
    </>
  );
  const trail = taskBusy(task.state) ? (
    <button type="button" className="composer-btn stop-btn" aria-label="Stop task" title="Stop task" onClick={controls.stop}>
      <span className="stop-face"><Icon name="stop" /></span>
    </button>
  ) : null;
  return { lead, trail };
}
