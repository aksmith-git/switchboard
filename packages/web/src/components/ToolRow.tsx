import { memo, useMemo, useState } from 'react';
import type { DiffLine } from '../diff.ts';
import { toolView, type ToolCall, type ToolStatus } from '../tools.ts';
import { useExpanded } from '../ui.ts';
import { Icon } from './Icons.tsx';

const LINES = 14;
const DIFF_LINES = 80;

/** Text cut to a few lines with "Show more". */
export function ClipText({ text, error }: { text: string; error?: boolean }) {
  const [all, setAll] = useState(false);
  const lines = text.split('\n');
  const more = lines.length > LINES;
  return (
    <div className="clip">
      <pre className={`tool-pre${error ? ' is-error' : ''}`}>{all || !more ? text : `${lines.slice(0, LINES).join('\n')}…`}</pre>
      {more && <button type="button" className="link-btn" onClick={() => setAll(a => !a)}>{all ? 'Show less' : `Show more (${lines.length} lines)`}</button>}
    </div>
  );
}

const GUTTER = { add: '+', del: '−', same: ' ' } as const;

/** The inline diff box (HANDOFF-B §5 "Edit and diff"): mono 12 px, 20 px lines, + / − gutters on the diff colours. */
export function DiffBox({ lines }: { lines: readonly DiffLine[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? lines : lines.slice(0, DIFF_LINES);
  return (
    <div className="diff">
      <div className="diff-lines mono">
        {shown.map((l, i) => {
          if (l.kind === 'skip') return <div key={i} className="diff-line diff-skip">⋯ {l.count} unchanged line{l.count === 1 ? '' : 's'}</div>;
          if (l.kind === 'gap') return <div key={i} className="diff-line diff-gap">⋯</div>;
          return (
            <div key={i} className={`diff-line diff-${l.kind}`}>
              <span className="diff-gutter" aria-hidden="true">{GUTTER[l.kind]}</span>
              {l.kind !== 'same' && <span className="visually-hidden">{l.kind === 'add' ? 'Added: ' : 'Removed: '}</span>}
              <span className="diff-text">{l.text || ' '}</span>
            </div>
          );
        })}
      </div>
      {lines.length > DIFF_LINES && (
        <button type="button" className="link-btn" onClick={() => setAll(a => !a)}>{all ? 'Show less' : `Show all ${lines.length} lines`}</button>
      )}
    </div>
  );
}

const STATUS: Record<ToolStatus, string> = { done: 'done', running: 'running', waiting: 'waiting for you', failed: 'failed', stopped: 'stopped' };

/** What the expanded row shows of the input: a shell command as it is, else the JSON. */
const inputText = (name: string, input: unknown): string => {
  const command = (input as { command?: unknown } | null)?.command;
  return name === 'Bash' && typeof command === 'string' ? command : JSON.stringify(input, null, 2);
};

interface Props {
  call: ToolCall;
  /** The turn is still running, so a call without a result is in progress. */
  live: boolean;
  /** The task's project, to show paths relative to it. */
  project?: string;
  /** Where its expanded state is kept (D5): expandedKey(pane key, seq). */
  stateKey: string;
}

/**
 * A tool call on one line (HANDOFF-B §5 "Tool row"): chevron, status dot, the name once, the main argument in mono,
 * and the meta on the right ("42 lines", "+4 −1", "exit 1", "waiting", or a spinner). Tapping it shows the input (or
 * the diff) and the output.
 */
export const ToolRow = memo(function ToolRow({ call, live, project, stateKey }: Props) {
  const [open, setOpen] = useExpanded(stateKey);
  // toolView runs the line diff of an Edit or Write, so it is worked out once per change to this call, not on every
  // render: the pane re-renders with each streamed delta. The input keeps its reference (it comes from the stored
  // event); the result is rebuilt with the entries, so its parts are the keys. memo skips the render altogether while
  // the props are the same.
  const { name, summary, input, waiting } = call;
  const resultText = call.result?.text;
  const resultError = call.result?.isError;
  const v = useMemo(
    () => toolView({ name, summary, input, waiting, result: resultText === undefined ? null : { text: resultText, isError: !!resultError } }, { live, project }),
    [name, summary, input, waiting, resultText, resultError, live, project],
  );
  const result = call.result;
  return (
    <div className={`tool-row${open ? ' open' : ''}`} data-status={v.status}>
      <button type="button" className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="tool-chev" aria-hidden="true"><Icon name="chevron" size={12} /></span>
        <span className={`tool-dot dot-${v.status}`} aria-hidden="true" />
        <span className="tool-name">{call.name}</span>
        <span className="tool-arg">{v.arg}</span>
        <span className="visually-hidden">, {STATUS[v.status]}</span>
        {v.meta && <span className={`tool-meta${v.meta.tone === 'warn' ? ' text-warn' : ''}`}>{v.meta.text}</span>}
        {v.status === 'running' && <span className="spinner tool-spin" aria-hidden="true" />}
      </button>
      {open && (
        <div className="tool-body">
          {v.diff ? <DiffBox lines={v.diff} /> : <ClipText text={inputText(call.name, call.input)} />}
          {result && (!v.diff || result.isError) && (
            <>
              <div className="tool-label">{result.isError ? 'Error' : 'Output'}</div>
              <ClipText text={result.text || '(no output)'} error={result.isError} />
            </>
          )}
        </div>
      )}
    </div>
  );
});
