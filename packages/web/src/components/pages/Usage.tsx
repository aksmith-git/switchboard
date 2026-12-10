import type { UsageLimit } from '@switchboard/protocol';
import { useApp, useNow } from '../../app.ts';
import { resetText } from '../../format.ts';
import { asOfText, barTone, barValue, splitLimits } from '../../usageBars.ts';
import { SideView } from '../SideView.tsx';

// The usage bar (HANDOFF-B §5 "Usage bar"): the label and a mono % on one line, a 4 px track, the reset time below in
// 11.5 px faint. The fill is muted, warn from 80 % and err from 95 % (usageBars.ts). One component for the sidebar's
// USAGE view and the full Usage page (§9). The status bar keeps its gauge and weekly %, as png/05 draws it.

export function UsageBar({ limit, now }: { limit: UsageLimit; now: number }) {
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

const NO_READING = 'No reading yet. It arrives with the next Claude turn on either machine.';

/** The sidebar's USAGE view: every limit. */
export function UsagePanel() {
  const usage = useApp(s => s.usage);
  const now = useNow();
  if (!usage || usage.limits.length === 0) return <p className="usage-none">{NO_READING}</p>;
  const { plan, models } = splitLimits(usage.limits);
  return (
    <div className="usage-view">
      {[...plan, ...models].map(l => <UsageBar key={l.limit} limit={l} now={now} />)}
    </div>
  );
}

/** The Usage page: the plan's limits, then the per-model ones, at the page's width, and when they were read. */
export function UsagePage() {
  const usage = useApp(s => s.usage);
  const now = useNow();
  const { plan, models } = splitLimits(usage?.limits ?? []);
  return (
    <div className="page page-usage">
      <SideView id="usage-plan" title="Plan limits">
        <div className="page-section-body usage-page-bars">
          {plan.length === 0 && models.length === 0
            ? <p className="usage-none">{NO_READING}</p>
            : plan.map(l => <UsageBar key={l.limit} limit={l} now={now} />)}
          {plan.length === 0 && models.length > 0 && <p className="usage-none">No 5-hour or weekly reading yet.</p>}
        </div>
      </SideView>
      {models.length > 0 && (
        <SideView id="usage-models" title="Per model">
          <div className="page-section-body usage-page-bars">
            {models.map(l => <UsageBar key={l.limit} limit={l} now={now} />)}
          </div>
        </SideView>
      )}
      <div className="page-foot">
        {usage?.readAt && <p className="usage-asof">{asOfText(usage.readAt, now)}</p>}
        <p>The account's plan usage, read from the latest Claude turn on either machine.</p>
      </div>
    </div>
  );
}
