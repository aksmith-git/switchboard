import { SharedFileCard } from './SharedFileCard.tsx';
import { useEffect, useMemo, useRef } from 'react';
import { useApp, useServices } from '../app.ts';
import { useAiChoice } from '../aiChoice.ts';
import { orList, routerPlaceholder, type AiChoice } from '../composer.ts';
import { draftKey, withTasks } from '../store.ts';
import { lastQuestion, threadEntries, threadRows, type ThreadRow } from '../transcript.ts';
import { Composer } from './Composer.tsx';
import { Markdown } from './Markdown.tsx';
import { MessageTime } from './MessageTime.tsx';
import { ModelPill } from './ModelPill.tsx';
import { WorkBanner } from './ParkNote.tsx';
import { PinnedQuestion } from './PinnedQuestion.tsx';
import { useSlashCommands } from './SlashCommands.tsx';
import { TaskList } from './TaskList.tsx';
import { UserMessage } from './UserMessage.tsx';
import { routerStep } from '../tools.ts';
import { stickToBottom, useAnchoredScroll } from './useAnchoredScroll.ts';
import { WorkingLine } from './WorkingLine.tsx';

/**
 * The Router tab (HANDOFF-B §5 "Thread"): your messages in an inset box, the router's replies as plain text, the tasks
 * it started as one bordered list, and the composer with the @ chips. Approval cards are not here: they belong to the
 * task's tab and to Needs you. The frame draws the header (the workspace top bar, or the Router tab). Your last message
 * stays pinned at the top once it scrolls out of view (PinnedQuestion).
 */
export function ThreadPane({ threadId, openTaskId }: { threadId: string; openTaskId: string | null }) {
  const { api, sync, store } = useServices();
  const log = useApp(s => s.threadLogs[threadId]);
  const machines = useApp(s => s.machines);
  const thread = useApp(s => s.threads.find(t => t.id === threadId));
  const scroller = useRef<HTMLDivElement>(null);
  const paneKey = `thread:${threadId}`;

  useEffect(() => { sync.openThread(threadId).catch(() => {}); }, [sync, threadId]);
  const step = thread ? routerStep(thread.routerState, !!log?.stream) : null;
  useAnchoredScroll(scroller, paneKey, `${log?.lastSeq ?? 0}:${log?.stream.length ?? 0}:${step ? 1 : 0}`);

  const rows = useMemo(() => threadRows(threadEntries(log?.events ?? [])), [log?.events]);
  const question = useMemo(() => lastQuestion(rows), [rows]);
  const names = useMemo(() => machines.map(m => m.name), [machines]);
  const slash = useSlashCommands({ kind: 'router', thread, machines: names });

  const ai = useAiChoice(threadId);
  const send = async (text: string, project: string | undefined, attachments: string[], agent?: AiChoice) => {
    stickToBottom(paneKey);
    const r = await api.postMessage(threadId, text, 'refuse', project, attachments, agent);
    if (r.target === 'task') store.set(s => withTasks(s, [r.task]));
  };

  return (
    <>
      {thread && <WorkBanner thread={thread} />}
      <PinnedQuestion key={threadId} scroller={scroller} row={question} />
      <div className="pane-body" ref={scroller}>
        <div className="conversation">
          {log?.loaded && rows.length === 0 && (
            <div className="empty-hint">
              <p>Ask for anything. The router picks the machine and project, starts tasks and reports back.</p>
              {names.length > 0 && (
                <p>Start with {orList(names.map(n => <code key={n}>@{n}</code>))} to send straight to a machine, and add <code>!</code> for Bypass.</p>
              )}
            </div>
          )}
          {rows.map(r => <Row key={r.seq} row={r} threadId={threadId} openTaskId={openTaskId} />)}
          {log?.stream && <div className="msg msg-router streaming" data-key="stream"><Markdown text={log.stream} /></div>}
          {step && <WorkingLine step={step} />}
        </div>
      </div>
      <Composer draft={draftKey('thread', threadId)} threadId={threadId} label="Message" machines={names} ai={ai}
        placeholder={routerPlaceholder(names)} onSend={send}
        pill={thread ? <ModelPill target={{ kind: 'thread', thread }} /> : null}
        commands={slash.commands} onCommandsWanted={slash.want} onSlash={slash.run} />
      {slash.dialog}
    </>
  );
}

function Row({ row, threadId, openTaskId }: { row: ThreadRow; threadId: string; openTaskId: string | null }) {
  switch (row.kind) {
    case 'user':
      return (
        <UserMessage paneKey={`thread:${threadId}`} seq={row.seq} at={row.at} text={row.text} attachments={row.attachments}
          chip={row.target
            ? <>{row.source === 'script' && <span className="msg-target msg-script">from a script</span>}<span className={`msg-target mono${row.bypass ? ' bypass' : ''}`}>@{row.target}{row.bypass ? '!' : ''}</span></>
            : row.source === 'script' ? <span className="msg-target msg-script">from a script</span> : undefined} />
      );
    case 'router':
      return <div className="msg msg-router" data-key={row.seq}><Markdown text={row.text} /><MessageTime at={row.at} /></div>;
    case 'file':
      return <div data-key={row.seq}><SharedFileCard file={row} /></div>;
    case 'tasks':
      return <div data-key={row.seq}><TaskList threadId={threadId} tasks={row.tasks} openTaskId={openTaskId} /></div>;
    case 'status':
      return <div className={`status-line tone-${row.tone}`} data-key={row.seq}>{row.text}</div>;
  }
}
