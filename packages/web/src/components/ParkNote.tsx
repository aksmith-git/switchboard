import { useEffect, useRef, useState } from 'react';
import type { ThreadInfo } from '@switchboard/protocol';
import { useNow, useServices } from '../app.ts';
import { errorText } from '../api.ts';
import { addDays, dayString, NEXT_STEP_MAX, parkChanges, reviewDue, reviewText } from '../park.ts';
import { withThread } from '../store.ts';

// A thread's work status on screen (issue #11; the rules are in park.ts): the dialog that parks a thread or edits its
// note, and the line over the Router tab of a thread that is parked or done.

/**
 * Parks a thread, or edits a parked thread's note: the next step (needed) and the day to look at it again (optional).
 * Enter saves (Shift+Enter makes a new line), Esc cancels.
 */
export function ParkDialog({ thread, onClose }: { thread: ThreadInfo; onClose: () => void }) {
  const { api, store } = useServices();
  const editing = thread.workStatus === 'parked';
  const [step, setStep] = useState(thread.nextStep ?? '');
  const [day, setDay] = useState(thread.reviewOn ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);

  const today = dayString(Date.now());
  const changes = parkChanges(step, day);
  const title = editing ? 'Parking note' : 'Park this thread';
  const save = async () => {
    if (!changes || busy) return;
    setBusy(true);
    setError(null);
    try {
      const t = await api.patchThread(thread.id, changes);
      store.set(s => withThread(s, t));
      onClose();
    } catch (e) { setError(errorText(e)); setBusy(false); }
  };
  const quick = (label: string, days: number) => (
    <button type="button" className="btn btn-sm" aria-pressed={day === addDays(today, days)} onClick={() => setDay(addDays(today, days))}>{label}</button>
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal" role="dialog" aria-modal="true" aria-label={title} noValidate onClick={e => e.stopPropagation()}
        onSubmit={e => { e.preventDefault(); void save(); }}
        onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
        <h2 className="modal-title">{title}</h2>
        {!editing && <p className="modal-body">It stays in your list, marked Parked, until you pick it up again. Nothing is stopped: a task that is running carries on.</p>}
        <label className="park-field">
          <span>Next step</span>
          <textarea ref={input} className="input" rows={3} maxLength={NEXT_STEP_MAX} value={step} placeholder="What will you do first when you come back?"
            onChange={e => setStep(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void save(); } }} />
        </label>
        <div className="park-field">
          <label htmlFor="park-day">Look at it again on <span className="park-optional">(optional)</span></label>
          <div className="park-day">
            <input id="park-day" type="date" className="input" value={day} min={today} onChange={e => setDay(e.target.value)} />
            {quick('Tomorrow', 1)}
            {quick('In a week', 7)}
            {day !== '' && <button type="button" className="btn btn-sm" onClick={() => setDay('')}>No date</button>}
          </div>
        </div>
        {error && <div className="card-error" role="alert">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={!changes || busy}>{editing ? 'Save' : 'Park'}</button>
        </div>
      </form>
    </div>
  );
}

/**
 * Over the Router tab of a thread that is parked (its next step, the day to look again, Resume and Edit note) or done
 * (Reopen). An active thread shows nothing. A parked thread whose day has come is drawn in the warning colours.
 */
export function WorkBanner({ thread }: { thread: ThreadInfo }) {
  const { api, store } = useServices();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const today = dayString(useNow(60_000));
  // Anything else is active, a thread kept from before the status existed included.
  if (thread.workStatus !== 'parked' && thread.workStatus !== 'done') return null;

  const activate = () => {
    setError(null);
    api.patchThread(thread.id, { workStatus: 'active' }).then(t => store.set(s => withThread(s, t)), e => setError(errorText(e)));
  };
  const parked = thread.workStatus === 'parked';
  const when = parked ? reviewText(thread.reviewOn, today) : null;
  return (
    <section className={`work-banner${reviewDue(thread, today) ? ' due' : ''}`} aria-label={parked ? 'Parked' : 'Done'}>
      <div className="work-banner-inner">
        <div className="work-banner-text">
          <div><strong>{parked ? 'Parked' : 'Done'}</strong>{when && <span className="work-banner-when"> · {when}</span>}{!parked && <span className="work-banner-when"> · You marked this thread done.</span>}</div>
          {parked && thread.nextStep && <div className="work-banner-step"><span className="work-banner-label">Next step:</span> {thread.nextStep}</div>}
          {error && <div className="card-error" role="alert">{error}</div>}
        </div>
        <div className="work-banner-actions">
          {parked && <button type="button" className="btn btn-sm" onClick={() => setEditing(true)}>Edit note</button>}
          <button type="button" className="btn btn-sm" title={parked ? 'Marks the thread Active and clears this note' : 'Marks the thread Active again'} onClick={activate}>
            {parked ? 'Resume' : 'Reopen'}
          </button>
        </div>
      </div>
      {editing && <ParkDialog thread={thread} onClose={() => setEditing(false)} />}
    </section>
  );
}
