import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp, useServices } from '../app.ts';
import { errorText } from '../api.ts';
import { expandedKey } from '../expanded.ts';
import { duration, money, plainText, showsDetailBanner, taskBusy, taskStateTone, toolDetail } from '../format.ts';
import { draftKey, withTasks } from '../store.ts';
import { jobsKey, jobsOf } from '../backgroundJobs.ts';
import { subagentsKey, subagentsOf } from '../subagents.ts';
import { WaitingLine } from './BackgroundJobs.tsx';
import { workingStep } from '../tools.ts';
import { subagentAsks } from '../approvals.ts';
import { takeApprovalToShow } from '../approvalFocus.ts';
import { currentCall, lastQuestion, openCards, taskEntries, type TaskEntry } from '../transcript.ts';
import { ApprovalCard } from './ApprovalCard.tsx';
import { Breadcrumb } from './Breadcrumb.tsx';
import { Composer, useTaskComposerControls } from './Composer.tsx';
import { Icon } from './Icons.tsx';
import { Markdown } from './Markdown.tsx';
import { MessageTime } from './MessageTime.tsx';
import { ModelPill } from './ModelPill.tsx';
import { PinnedQuestion } from './PinnedQuestion.tsx';
import { useSlashCommands } from './SlashCommands.tsx';
import { SharedFileCard } from './SharedFileCard.tsx';
import { ToolRow } from './ToolRow.tsx';
import { UserMessage } from './UserMessage.tsx';
import { SubagentList } from './SubagentList.tsx';
import { TaskOriginLine } from './TaskOrigin.tsx';
import { messageChip } from '../taskOrigin.ts';
import { anchorTo, stickToBottom, useAnchoredScroll } from './useAnchoredScroll.ts';
import { WorkingLine } from './WorkingLine.tsx';

/**
 * A task tab (HANDOFF-B §5 "Task tab"): the breadcrumb, the transcript (your messages, Claude's text, tool rows,
 * approval cards inline), the working line, and the composer with the mode button, Stop and Send. Stop and the mode
 * are also in the ⋯ menu (actions.tsx).
 */
export function TaskPane({ taskId }: { taskId: string }) {
  const { api, sync, store } = useServices();
  const task = useApp(s => s.tasks[taskId]);
  const log = useApp(s => s.taskLogs[taskId]);
  const approvals = useApp(s => s.approvals);
  const scroller = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const paneKey = `task:${taskId}`;
  const controls = useTaskComposerControls(task);
  const slash = useSlashCommands({ kind: 'task', task });

  useEffect(() => { sync.openTask(taskId).catch(e => setError(errorText(e))); }, [sync, taskId]);

  const entries = useMemo(() => taskEntries(log?.events ?? [], approvals), [log?.events, approvals]);
  const busy = task ? taskBusy(task.state) : false;
  const cards = useMemo(() => openCards(entries), [entries]);
  const question = useMemo(() => lastQuestion(entries), [entries]);
  const only = cards.length === 1 ? cards[0].id : null;
  const current = currentCall(entries);
  // While Claude's text streams in, the text itself shows the progress. (A /compact's "Compacting…" and "Compacted" are
  // the coordinator's notices, drawn as status lines.)
  const step = task && !log?.stream ? workingStep({ state: task.state, current, project: task.project }) : null;
  const subagents = subagentsOf(task);
  const jobs = jobsOf(task);
  useAnchoredScroll(scroller, paneKey, `${log?.lastSeq ?? 0}:${log?.stream.length ?? 0}:${step ? 1 : 0}:${subagentsKey(subagents)}:${jobsKey(jobs)}`);
  // The open approval each subagent waits on: its row in the Subagents list says so and shows the card.
  const asks = useMemo(() => subagentAsks(cards), [cards]);

  /** Scrolls an open card into view and gives it the focus (Needs you, or a subagent's "Needs your approval"). */
  const showCard = useCallback((approvalId: string) => {
    const el = scroller.current;
    const entry = el?.querySelector<HTMLElement>(`.conversation > [data-approval-entry="${approvalId}"]`);
    if (!el || !entry?.dataset.key) return;
    anchorTo(el, paneKey, entry.dataset.key);
    entry.querySelector<HTMLElement>('.approval-card')?.focus({ preventScroll: true });
  }, [paneKey]);
  // Opened from Needs you: once the card is in the tab, show it (after this render's scroll restore).
  useEffect(() => {
    const id = takeApprovalToShow(cards);
    if (id) requestAnimationFrame(() => showCard(id));
  }, [cards, showCard]);

  const retry = async (seq: number) => {
    setError(null);
    try {
      const t = await api.retryBlocked(taskId, seq);
      store.set(s => withTasks(s, [t]));
    } catch (e) {
      setError(errorText(e));
    }
  };
  const send = async (text: string, _project: string | undefined, attachments: string[]) => {
    stickToBottom(paneKey);
    const t = await api.messageTask(taskId, text, attachments);
    store.set(s => withTasks(s, [t]));
  };

  return (
    <>
      <Breadcrumb task={task} />
      {task?.detail && showsDetailBanner(task.state) && <div className={`pane-banner tone-${taskStateTone(task.state)}`}>{plainText(task.detail)}</div>}
      {error && <div className="pane-banner tone-danger" role="alert">{error}</div>}
      <PinnedQuestion key={taskId} scroller={scroller} row={question} />
      <div className="pane-body" ref={scroller}>
        <div className="conversation task-conversation">
          <TaskOriginLine task={task} />
          {entries.map(e => (
            <TaskRow key={e.seq} entry={e} paneKey={paneKey} live={busy} project={task?.project} only={only} onRetry={seq => void retry(seq)} />
          ))}
          {log?.stream && <div className="msg msg-assistant streaming" data-key="stream"><Markdown text={log.stream} /></div>}
          {step && <WorkingLine step={step} />}
          <SubagentList list={subagents} taskBusy={busy} asks={asks} onShowAsk={showCard} />
          {jobs.length > 0 && <WaitingLine jobs={jobs} />}
        </div>
      </div>
      <Composer draft={draftKey('task', taskId)} threadId={task?.threadId ?? ''} label="Message to this task" onSend={send} lead={controls.lead} trail={controls.trail}
        // A GPT task runs on the account's default GPT model: the Claude model and effort choices do not apply.
        pill={task ? (task.agent === 'codex'
          ? <span className="model-pill gpt-pill" title="GPT through the Codex CLI, on the account's default model"><span className="pill-face"><span className="pill-text">GPT</span></span></span>
          : <ModelPill target={{ kind: 'task', task }} />) : null}
        commands={slash.commands} onCommandsWanted={slash.want} onSlash={slash.run}
        placeholder={busy ? 'Queue a message for this task' : 'Message this task'} disabled={!task} />
      {slash.dialog}
    </>
  );
}

interface RowProps {
  entry: TaskEntry;
  paneKey: string;
  live: boolean;
  project: string | undefined;
  /** The only open card's approval id: it answers 1 / 2 / 3 without focus. */
  only: string | null;
  onRetry: (seq: number) => void;
}

/** "from the router", "from another task", "from a script": a message the user did not send. */
function chipOf(source: Extract<TaskEntry, { kind: 'user' }>['source']) {
  const text = messageChip(source);
  return text ? <span className={`msg-target${source === 'script' ? ' msg-script' : ''}`}>{text}</span> : undefined;
}

function TaskRow({ entry, paneKey, live, project, only, onRetry }: RowProps) {
  switch (entry.kind) {
    case 'user':
      return (
        <UserMessage paneKey={paneKey} seq={entry.seq} at={entry.at} text={entry.text} attachments={entry.attachments}
          chip={entry.imported ? <span className="msg-target">earlier</span> : chipOf(entry.source)} />
      );
    case 'assistant':
      return <div className={`msg msg-assistant${entry.imported ? ' msg-imported' : ''}`} data-key={entry.seq}><Markdown text={entry.text} /><MessageTime at={entry.at} /></div>;
    case 'tool':
      return (
        <div data-key={entry.seq}>
          <ToolRow call={entry} live={live} project={project} stateKey={expandedKey(paneKey, entry.seq)} />
        </div>
      );
    case 'approval':
      return <div data-key={entry.seq} data-approval-entry={entry.approval.id}><ApprovalCard approval={entry.approval} only={only === entry.approval.id} /></div>;
    case 'blocked':
      return (
        <div className="blocked-row" data-key={entry.seq}>
          <Icon name="warning" size={14} />
          <span className="blocked-text">Auto mode blocked <span className="strong">{entry.toolName}</span> <span className="mono">{toolDetail(entry.toolName, entry.summary)}</span></span>
          <button type="button" className="btn btn-sm" onClick={() => onRetry(entry.seq)}>Allow and retry</button>
        </div>
      );
    case 'turn':
      return (
        <div className={`turn-line${entry.isError ? ' tone-danger' : ''}`} data-key={entry.seq}>
          <Icon name={entry.isError ? 'x' : 'check'} size={13} />
          <span>{entry.isError ? plainText(entry.result) || 'The turn ended with an error' : 'Turn done'}</span>
          <span className="turn-meta mono">· {money(entry.costUsd)}{entry.durationMs !== null ? ` · ${duration(entry.durationMs)}` : ''}</span>
        </div>
      );
    case 'file':
      return <div data-key={entry.seq}><SharedFileCard file={entry} /></div>;
    case 'status':
      return <div className={`status-line tone-${entry.tone}`} data-key={entry.seq}>{entry.text}</div>;
  }
}
