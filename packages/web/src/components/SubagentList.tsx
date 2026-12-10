import type { SubagentInfo } from '@switchboard/protocol';
import { subagentMeta, subagentsSummary } from '../subagents.ts';
import { SubagentGlyph } from './Glyphs.tsx';

/**
 * The task's subagents, under its transcript: a heading with the counts (a polite live region), then one row each with
 * its status glyph, its description and agent type, and its latest step (its report's first line once it ends).
 */
export function SubagentList({ list, taskBusy }: { list: readonly SubagentInfo[]; taskBusy: boolean }) {
  if (list.length === 0) return null;
  return (
    <section className="subagents" aria-label="Subagents" data-key="subagents">
      <div className="subagents-head">
        <span className="subagents-title" aria-hidden="true">Subagents</span>
        <span className="subagents-summary" role="status">{subagentsSummary(list, taskBusy)}</span>
      </div>
      <ul className="subagent-list">
        {list.map(s => <SubagentRow key={s.id} s={s} />)}
      </ul>
    </section>
  );
}

function SubagentRow({ s }: { s: SubagentInfo }) {
  const meta = subagentMeta(s);
  return (
    <li className="subagent" data-status={s.status}>
      <SubagentGlyph status={s.status} />
      <div className="subagent-body">
        <div className="subagent-line">
          <span className="subagent-name">{s.description}</span>
          {meta && <span className="subagent-meta">{meta}</span>}
        </div>
        {s.action && <div className="subagent-action mono">{s.action}</div>}
      </div>
    </li>
  );
}
