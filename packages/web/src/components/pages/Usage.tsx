import type { UsageInfo, UsageLimit } from '@switchboard/protocol';
import { useApp, useNow, useUsage } from '../../app.ts';
import { resetText } from '../../format.ts';
import { asOfText, barTone, barValue, limitReset, resetNote, splitLimits } from '../../usageBars.ts';
import { SideView } from '../SideView.tsx';

// The usage bar (HANDOFF-B §5 "Usage bar"): the label and a mono % on one line, a 4 px track, the reset time below in
// 11.5 px faint. The fill is muted, warn from 80 % and err from 95 % (usageBars.ts). One component for the sidebar's
// USAGE view and the full Usage page (§9). The status bar keeps its gauge and weekly %, as png/05 draws it.

export function UsageBar({ limit, now }: { limit: UsageLimit; now: number }) {
  // Its window has reset since the reading: the old percentage is not shown as current.
  if (limitReset(limit, now)) {
    const note = resetNote(limit);
    return (
      <div className="ubar ubar-muted ubar-stale" data-limit={limit.limit}>
        <div className="ubar-top">
          <span className="ubar-label">{limit.label}</span>
          <span className="ubar-pct mono">Reset</span>
        </div>
        <div className="ubar-track" role="progressbar" aria-label={`${limit.label} usage`} aria-valuemin={0} aria-valuemax={100}
          aria-valuetext={note}>
          <span style={{ width: '0%' }} />
        </div>
        <div className="ubar-reset">{note}</div>
      </div>
    );
  }
  const value = barValue(limit.percent);
  const reset = resetText(limit.resetsAt, now);
  return (
    <div className={`ubar ubar-${barTone(limit.percent)}`} data-limit={limit.limit}>
      <div className="ubar-top">
        <span className="ubar-label">{limit.label}</span>
        <span className="ubar-pct mono">{limit.percent}%</span>
      </div>
      <div className="ubar-track" role="progressbar" aria-label={`${limit.label} usage`} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={value} aria-valuetext={reset ? `${limit.percent}%, ${reset}` : `${limit.percent}%`}>
        <span style={{ width: `${value}%` }} />
      </div>
      {reset && <div className="ubar-reset">{reset}</div>}
    </div>
  );
}

const NO_READING = 'No reading yet. It arrives with the next Claude turn.';

/** Which machine's account a reading is for; a reading saved before they were kept per machine has none. */
export const machineLabel = (u: UsageInfo): string => u.machine ?? 'Earlier reading (machine unknown)';

/**
 * The sidebar's USAGE view: every limit of the machine you are working on (the focused pane's task, or the thread's
 * router), the most recently read one when nothing open says.
 */
export function UsagePanel() {
  const usage = useUsage();
  const now = useNow();
  if (!usage) return <p className="usage-none">{NO_READING}</p>;
  // The machine being worked on has no reading of its own yet: say so, rather than show another machine's.
  if (usage.limits.length === 0) {
    return (
      <div className="usage-view" data-machine={usage.machine ?? undefined}>
        {usage.machine && <p className="usage-machine">{usage.machine}</p>}
        <p className="usage-none">{usage.machine ? `No reading for the ${usage.machine} yet. It arrives with its next Claude turn.` : NO_READING}</p>
      </div>
    );
  }
  const { plan, models } = splitLimits(usage.limits);
  return (
    <div className="usage-view" data-machine={usage.machine ?? undefined}>
      <p className="usage-machine">{machineLabel(usage)}</p>
      {[...plan, ...models].map(l => <UsageBar key={l.limit} limit={l} now={now} />)}
    </div>
  );
}

/** The Usage page: each machine's plan limits, then its per-model ones, at the page's width, and when they were read. */
export function UsagePage() {
  const all = useApp(s => s.usage);
  const now = useNow();
  const readings = all.filter(u => u.limits.length > 0);
  return (
    <div className="page page-usage">
      {readings.length === 0 && (
        <SideView id="usage-plan" title="Plan limits"><div className="page-section-body usage-page-bars"><p className="usage-none">{NO_READING}</p></div></SideView>
      )}
      {readings.map(u => {
        const { plan, models } = splitLimits(u.limits);
        const label = machineLabel(u);
        return (
          <SideView key={u.machine ?? 'unknown'} id={`usage-${u.machine ?? 'unknown'}`} title={label}>
            <div className="page-section-body usage-page-bars" data-machine={u.machine ?? undefined}>
              {plan.map(l => <UsageBar key={l.limit} limit={l} now={now} />)}
              {plan.length === 0 && <p className="usage-none">No 5-hour or weekly reading yet.</p>}
              {models.map(l => <UsageBar key={l.limit} limit={l} now={now} />)}
              {u.readAt && <p className="usage-asof">{asOfText(u.readAt, now)}</p>}
            </div>
          </SideView>
        );
      })}
      <div className="page-foot">
        <p>Each machine's plan usage, read from the latest Claude turn on that machine. The machines can be signed in to different Claude accounts.</p>
      </div>
    </div>
  );
}
