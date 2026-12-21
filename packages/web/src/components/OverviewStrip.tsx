import { useMemo } from 'react';
import { useApp, useMonitor, useNow, useUsage } from '../app.ts';
import { statusUsage } from '../format.ts';
import { spendText, taskCounts } from '../metrics.ts';
import { currentLimits } from '../usageBars.ts';
import { pendingApprovals } from '../transcript.ts';
import { showApprovalLater } from '../approvalFocus.ts';
import { useOpenTask } from '../ui.ts';
import { RunningGlyph, StateGlyph } from './Glyphs.tsx';
import { Icon } from './Icons.tsx';

// The phone's overview strip (plan 7, P7): one line at the top of the Threads screen with what is running, what waits
// for the user, today's spend and the weekly %. A tap opens the most useful place: the oldest thing waiting for them, else
// Usage.

export function OverviewStrip({ onUsage }: { onUsage: () => void }) {
  const tasks = useApp(s => s.tasks);
  const approvals = useApp(s => s.approvals);
  const usage = useUsage();
  const stats = useMonitor(s => s.stats);
  const openTask = useOpenTask();
  const counts = useMemo(() => taskCounts(Object.values(tasks)), [tasks]);
  const waiting = useMemo(() => pendingApprovals(approvals), [approvals]);
  const now = useNow();
  const limits = currentLimits(usage?.limits ?? [], now);
  const weekly = limits.length ? statusUsage(limits) : null;
  const first = waiting[0];
  // The name starts with what the strip shows, word for word (WCAG 2.5.3).
  const shows = [
    `${counts.running} running`,
    `${waiting.length} waiting`,
    stats ? `${spendText(stats.costToday)} today` : null,
    weekly ? `${weekly.percent}%` : null,
  ].filter(Boolean).join(' ');
  return (
    <button type="button" className={`overview${first ? ' has-waiting' : ''}`}
      aria-label={`${shows}${weekly ? ' weekly' : ''}. ${first ? 'Open what is waiting' : 'Open Usage'}`}
      onClick={() => { if (!first) { onUsage(); return; } showApprovalLater(first.id); openTask(first.threadId, first.taskId); }}>
      <span className="ov-item"><RunningGlyph count={counts.running} labelled /><span className="mono">{counts.running}</span> running</span>{' '}
      <span className={`ov-item${waiting.length ? ' text-warn' : ''}`}><StateGlyph state="waiting" labelled /><span className="mono">{waiting.length}</span> waiting</span>{' '}
      {stats && <span className="ov-item"><span className="mono">{spendText(stats.costToday)}</span> today</span>}{' '}
      {weekly && <span className="ov-item"><Icon name="gauge" size={13} className="text-muted" /><span className="mono">{weekly.percent}%</span></span>}
      <Icon name="chevron" size={14} className="ov-go" />
    </button>
  );
}
