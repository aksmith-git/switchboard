import { useEffect, useMemo, useRef } from 'react';
import { useApp } from '../app.ts';
import { needsRow, needsText, type NeedsKind } from '../needs.ts';
import { pendingApprovals } from '../transcript.ts';
import { askedBy } from '../approvals.ts';
import { showApprovalLater } from '../approvalFocus.ts';
import { useOpenTask } from '../ui.ts';
import { Icon, type IconName } from './Icons.tsx';

// The Needs you list (HANDOFF-B §5 "Needs you rows"): in the Desktop sidebar's NEEDS YOU view and on the /needs sheet
// (Compact, Medium and Wide), which the status bar's bell opens. Each row is the kind's icon, a verb and its object,
// and the machine on the right ("Run npm test", "Review plan: …", "Answer: …"). Opening a row lands on its thread with
// that task's tab active (D1), through useOpenTask.

const ICONS: Record<NeedsKind, IconName> = { permission: 'warning', plan: 'plan', question: 'question' };
const KIND: Record<NeedsKind, string> = { permission: 'Permission', plan: 'Plan', question: 'Question' };

/** The open approvals, oldest first. onOpened runs after a row is opened (the sheet closes). */
export function NeedsYouList({ onOpened }: { onOpened?: () => void }) {
  const approvals = useApp(s => s.approvals);
  const tasks = useApp(s => s.tasks);
  const open = useMemo(() => pendingApprovals(approvals), [approvals]);
  const openTask = useOpenTask();
  if (open.length === 0) return <p className="needs-empty">Nothing needs you.</p>;
  return (
    <ul className="needs-list">
      {open.map(a => {
        const task = tasks[a.taskId];
        const row = needsRow(a, task?.project);
        const text = needsText(row);
        const from = askedBy(a, task?.subagents);
        const where = [task?.title, from].filter(Boolean).join(' · ');
        return (
          <li key={a.id}>
            <button type="button" className="needs-item" data-kind={row.kind} title={where ? `${text} (${where})` : text}
              onClick={() => { onOpened?.(); showApprovalLater(a.id); openTask(a.threadId, a.taskId); }}>
              <Icon name={ICONS[row.kind]} size={14} className="text-warn" label={KIND[row.kind]} />
              <span className="needs-text">{text}</span>
              {task && <span className="needs-machine mono">{task.machine}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The /needs sheet: over the screen it was opened from; Esc, the backdrop or Close closes it. */
export function NeedsSheet({ onClose }: { onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const count = useApp(s => pendingApprovals(s.approvals).length);
  useEffect(() => { panel.current?.focus(); }, []);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div ref={panel} className="sheet needs-sheet" role="dialog" aria-modal="true" aria-label="Needs you" tabIndex={-1} onClick={e => e.stopPropagation()}
        onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
        <div className="sheet-handle" aria-hidden="true" />
        <div className="sheet-head">
          <h2 className="sheet-title">Needs you</h2>
          {count > 0 && <span className="pill-count">{count}</span>}
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="close" size={16} /></button>
        </div>
        {/* A pick replaces the /needs entry (route.ts historyMode), which closes the sheet. */}
        <div className="sheet-body"><NeedsYouList /></div>
      </div>
    </div>
  );
}
