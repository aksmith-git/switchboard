import type { ApprovalInfo, SubagentInfo } from '@switchboard/protocol';
import { subagentMeta, subagentsSummary } from '../subagents.ts';
import { SubagentGlyph } from './Glyphs.tsx';
import { Icon } from './Icons.tsx';

interface Props {
  list: readonly SubagentInfo[];
  taskBusy: boolean;
  /** The open approval each subagent waits on, by its id (approvals.ts subagentAsks). */
  asks?: ReadonlyMap<string, ApprovalInfo>;
  /** Shows that approval's card in the transcript. */
  onShowAsk?: (approvalId: string) => void;
}

/**
 * The task's subagents, under its transcript: a heading with the counts (a polite live region), then one row each with
 * its status glyph, its description and agent type, and its latest step (its report's first line once it ends). A
 * subagent waiting for the user's approval says so, with a button that shows the card.
 */
export function SubagentList({ list, taskBusy, asks, onShowAsk }: Props) {
  if (list.length === 0) return null;
  return (
    <section className="subagents" aria-label="Subagents" data-key="subagents">
      <div className="subagents-head">
        <span className="subagents-title" aria-hidden="true">Subagents</span>
        <span className="subagents-summary" role="status">{subagentsSummary(list, taskBusy)}</span>
      </div>
      <ul className="subagent-list">
        {list.map(s => <SubagentRow key={s.id} s={s} ask={s.status === 'running' ? asks?.get(s.id) : undefined} onShowAsk={onShowAsk} />)}
      </ul>
    </section>
  );
}

function SubagentRow({ s, ask, onShowAsk }: { s: SubagentInfo; ask: ApprovalInfo | undefined; onShowAsk: Props['onShowAsk'] }) {
  const meta = subagentMeta(s);
  return (
    <li className="subagent" data-status={s.status} data-asking={ask ? 'true' : undefined}>
      <SubagentGlyph status={s.status} />
      <div className="subagent-body">
        <div className="subagent-line">
          <span className="subagent-name">{s.description}</span>
          {meta && <span className="subagent-meta">{meta}</span>}
        </div>
        {s.action && <div className="subagent-action mono">{s.action}</div>}
        {ask && (
          <button type="button" className="subagent-ask" onClick={() => onShowAsk?.(ask.id)}>
            <Icon name="warning" size={13} className="text-warn" />
            <span>Waiting for your approval</span>
            <span className="subagent-ask-go">Show</span>
          </button>
        )}
      </div>
    </li>
  );
}
