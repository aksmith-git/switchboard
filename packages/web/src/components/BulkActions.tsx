import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useApp, useServices } from '../app.ts';
import { errorText } from '../api.ts';
import type { BulkThreadsResult } from '@switchboard/protocol';
import {
  asksFirst, BULK_LABEL, BULK_MAX, bulkAction, bulkQuestion, bulkSummary, bulkTargets, chunks, needsTypedCount, pinnedLive, typedCountOk, withBulkResult,
  type BulkKind, type BulkRequest,
} from '../bulk.ts';
import type { TreeSection } from '../threadOrder.ts';
import type { MenuItem } from './Menu.tsx';
import { useToast } from './Toast.tsx';

// Bulk thread actions (plan 8, B2 and B3). Every place that offers them (the THREADS view's ⋯, the phone's top bar ⋯,
// a group or Archived header's menu, the palette) only asks for one with requestBulk; BulkHost, mounted once in App,
// works out the threads (bulk.ts), asks first where B3 says so, sends POST /api/threads/bulk and shows the result in a
// toast. So a menu or the palette can close at once and the dialog still stays.

const listeners = new Set<(req: BulkRequest) => void>();

/** Asks BulkHost for a bulk action. */
export function requestBulk(req: BulkRequest): void {
  for (const l of listeners) l(req);
}

/** The THREADS view's ⋯ (and the phone's top bar ⋯): the five actions over every thread, with counts as hints. */
export function useBulkMenuItems(): MenuItem[] {
  const threads = useApp(s => s.threads);
  const taskMap = useApp(s => s.tasks);
  return useMemo(() => {
    const tasks = Object.values(taskMap);
    const count = (kind: BulkKind) => bulkTargets({ kind }, threads, tasks).length;
    const item = (kind: BulkKind, extra: Partial<MenuItem> = {}): MenuItem => {
      const n = count(kind);
      return { label: BULK_LABEL[kind], hint: String(n), onSelect: () => requestBulk({ kind }), ...extra };
    };
    return [
      item('archiveFinished'),
      item('archiveAll'),
      item('unarchiveAll'),
      item('deleteArchived', { group: true, danger: true }),
      item('deleteAll', { danger: true }),
    ];
  }, [threads, taskMap]);
}

/** A section header's bulk items: Archive group and Delete group…, or for Archived, Unarchive all and Delete all archived…. */
export function sectionBulkItems(section: TreeSection | undefined): MenuItem[] {
  if (!section) return [];
  if (section.kind === 'archived') {
    return [
      { label: BULK_LABEL.unarchiveAll, onSelect: () => requestBulk({ kind: 'unarchiveAll' }) },
      { label: BULK_LABEL.deleteArchived, danger: true, onSelect: () => requestBulk({ kind: 'deleteArchived' }) },
    ];
  }
  if (section.kind !== 'group' && section.kind !== 'machine' && section.kind !== 'project' && section.kind !== 'script') return [];
  const ids = section.nodes.map(n => n.thread.id);
  const name = section.kind === 'project' && section.meta ? `${section.label} on ${section.meta}` : section.label;
  return [
    { label: BULK_LABEL.archiveSection, onSelect: () => requestBulk({ kind: 'archiveSection', ids, section: name }) },
    { label: BULK_LABEL.deleteSection, danger: true, onSelect: () => requestBulk({ kind: 'deleteSection', ids, section: name }) },
  ];
}

const NOTHING: Record<BulkKind, string> = {
  archiveFinished: 'No finished threads to archive.',
  archiveAll: 'No threads to archive.',
  archiveSection: 'No threads to archive in this group.',
  unarchiveAll: 'No archived threads.',
  deleteArchived: 'No archived threads.',
  deleteAll: 'No threads to delete.',
  deleteSection: 'No threads in this group.',
};

/** Draws the bulk confirmations and the result toast. Mounted once, in App. */
export function BulkHost() {
  const { api, store } = useServices();
  const [asking, setAsking] = useState<BulkRequest | null>(null);
  const [toast, say] = useToast();

  const run = async (req: BulkRequest, ids: readonly string[], stop: boolean) => {
    const action = bulkAction(req.kind);
    const total: BulkThreadsResult = { done: [], skipped: [] };
    try {
      for (const part of chunks(ids, BULK_MAX)) {
        const r = await api.bulkThreads(action, part, stop);
        total.done.push(...r.done);
        total.skipped.push(...r.skipped);
        store.set(s => withBulkResult(s, action, r.done, new Date().toISOString()));
      }
      say(bulkSummary(action, total, stop), total.done.length || !total.skipped.length ? 'info' : 'err');
    } catch (e) {
      say(total.done.length ? `${bulkSummary(action, total, stop)} Then: ${errorText(e)}` : errorText(e), 'err');
    }
  };

  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    const onRequest = (req: BulkRequest) => {
      const s = store.get();
      const ids = bulkTargets(req, s.threads, Object.values(s.tasks));
      // Archive all can still find pinned threads to include.
      if (!ids.length && !(req.kind === 'archiveAll' && pinnedLive(s.threads))) { say(NOTHING[req.kind]); return; }
      if (asksFirst(req.kind, ids.length)) setAsking(req);
      else void runRef.current(req, ids, false);
    };
    listeners.add(onRequest);
    return () => { listeners.delete(onRequest); };
    // say is a new function each draw but only sets state.
  }, [store]);

  return (
    <>
      {asking && (
        <BulkConfirm key={asking.kind} req={asking} onCancel={() => setAsking(null)}
          onConfirm={(ids, stop) => { setAsking(null); void run(asking, ids, stop); }} />
      )}
      {toast}
    </>
  );
}

/**
 * The confirmation (B3): the count, live as threads change; "Include pinned" for Archive all; "Stop running tasks too"
 * for deletes; and for Delete all threads the count typed in. Esc or the backdrop cancels.
 */
function BulkConfirm({ req, onConfirm, onCancel }: {
  req: BulkRequest; onConfirm: (ids: string[], stop: boolean) => void; onCancel: () => void;
}) {
  const threads = useApp(s => s.threads);
  const taskMap = useApp(s => s.tasks);
  const [includePinned, setIncludePinned] = useState(false);
  const [stop, setStop] = useState(false);
  const [typed, setTyped] = useState('');
  const ids = useMemo(() => bulkTargets(req, threads, Object.values(taskMap), includePinned), [req, threads, taskMap, includePinned]);
  const q = bulkQuestion(req, ids.length);
  const isDelete = bulkAction(req.kind) === 'delete';
  const typedNeeded = needsTypedCount(req.kind);
  const pinned = req.kind === 'archiveAll' ? pinnedLive(threads) : 0;
  const ok = ids.length > 0 && (!typedNeeded || typedCountOk(typed, ids.length));
  const titleId = useId();
  const bodyId = useId();
  const confirmBtn = useRef<HTMLButtonElement>(null);
  const typedInput = useRef<HTMLInputElement>(null);
  useEffect(() => { (typedInput.current ?? confirmBtn.current)?.focus(); }, []);

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <form className="modal bulk-modal" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId}
        onClick={e => e.stopPropagation()} onSubmit={e => { e.preventDefault(); if (ok) onConfirm(ids, isDelete && stop); }}
        onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); } }}>
        <h2 className="modal-title" id={titleId}>{q.title}</h2>
        <p className="modal-body" id={bodyId}>{q.body}</p>
        {pinned > 0 && (
          <label className="modal-check">
            <input type="checkbox" checked={includePinned} onChange={e => setIncludePinned(e.target.checked)} />
            <span>Include pinned ({pinned})</span>
          </label>
        )}
        {isDelete && (
          <label className="modal-check">
            <input type="checkbox" checked={stop} onChange={e => setStop(e.target.checked)} />
            <span>Stop running tasks too<span className="modal-check-note">Otherwise threads with work in progress are skipped.</span></span>
          </label>
        )}
        {typedNeeded && (
          <label className="modal-typed">
            <span>Type <span className="strong mono">{ids.length}</span> to confirm</span>
            <input ref={typedInput} className="input mono" inputMode="numeric" autoComplete="off" value={typed} onChange={e => setTyped(e.target.value)} />
          </label>
        )}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onCancel}>Cancel</button>
          <button type="submit" ref={confirmBtn} className={`btn ${isDelete ? 'btn-danger' : 'btn-primary'}`} disabled={!ok}>{q.confirm}</button>
        </div>
      </form>
    </div>
  );
}
