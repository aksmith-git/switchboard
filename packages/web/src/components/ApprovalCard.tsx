import { Fragment, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { ApprovalInfo, StartTaskRequest } from '@switchboard/protocol';
import { alwaysGrants } from '@switchboard/protocol/permissions';
import { useApp, useServices } from '../app.ts';
import {
  askedBy, buildAnswers, decisionText, inputPreview, isAnswerKey, isStartTask, onReturn, planOf, questionsOf, readPicks, startTaskAsker, startTaskDecision,
  startTaskName, startTaskOf, writePicks, type Pick,
} from '../approvals.ts';
import { orList } from '../composer.ts';
import { useDecide } from '../decisions.ts';
import { toolDiff } from '../diff.ts';
import type { DecisionBody } from '../offline.ts';
import { draftKey, questionDraftKey, withDraft } from '../store.ts';
import { composerId } from './Composer.tsx';
import { Icon } from './Icons.tsx';
import { Markdown } from './Markdown.tsx';
import { DiffBox } from './ToolRow.tsx';

// The approval cards in a task's transcript (HANDOFF-B §5 "Approval cards"): a permission (1 No · 2 Yes · 3 Always),
// a question, a plan, and a task asking to start another task (start_task: 1 No · 2 Yes, with where, how and the full
// prompt). No (and a plan's Ask for changes) sends what is typed in the task's message box as the note.
// A decision made offline waits (D11): the card says so, with its button pressed.

interface Props {
  approval: ApprovalInfo;
  /** Keys 1 / 2 / 3 answer even when the card does not have focus: it is the only open card in the tab. */
  only?: boolean;
}

export function ApprovalCard({ approval, only = false }: Props) {
  const subagents = useApp(s => s.tasks[approval.taskId]?.subagents);
  const from = askedBy(approval, subagents);
  const card = <OneCard approval={approval} only={only} />;
  if (!from) return card;
  // A subagent asked: say which, over the card (and on the closed card's line).
  return (
    <div className={`approval-from-wrap${approval.state === 'pending' ? ' open' : ''}`}>
      <div className="approval-from">{from}</div>
      {card}
    </div>
  );
}

function OneCard({ approval, only }: Required<Props>) {
  if (approval.state !== 'pending') return <ClosedCard approval={approval} />;
  if (approval.kind === 'question') return <QuestionCard approval={approval} />;
  if (approval.kind === 'plan') return <PlanCard approval={approval} />;
  const start = isStartTask(approval) ? startTaskOf(approval.input) : null;
  if (start) return <StartTaskCard approval={approval} request={start} only={only} />;
  return <PermissionCard approval={approval} only={only} />;
}

function ClosedCard({ approval: a }: { approval: ApprovalInfo }) {
  const start = isStartTask(a) ? startTaskOf(a.input) : null;
  if (start) {
    return (
      <div className={`card-closed state-${a.state}`}>
        <Icon name={a.state === 'allowed' ? 'check' : a.state === 'denied' ? 'x' : 'close'} size={13} />
        <span className="strong">Start task: {startTaskName(start)}</span>
        <span>{startTaskDecision(a)}</span>
      </div>
    );
  }
  const name = a.kind === 'question' ? 'Question' : a.kind === 'plan' ? 'Plan' : a.toolName;
  const text = a.kind === 'question' && a.state === 'allowed' ? 'Answered' : a.kind === 'question' && a.state === 'denied' ? 'Skipped' : decisionText(a);
  return (
    <div className={`card-closed state-${a.state}`}>
      <Icon name={a.state === 'allowed' ? 'check' : a.state === 'denied' ? 'x' : 'close'} size={13} />
      <span className="strong">{name}</span>
      <span>{text}</span>
    </div>
  );
}

/** The task's draft, which No and Ask for changes send as the note. */
function useTaskDraft(taskId: string) {
  const key = draftKey('task', taskId);
  const draft = useApp(s => s.drafts[key] ?? '');
  return { key, draft: draft.trim(), focus: () => document.getElementById(composerId(key))?.focus() };
}

/** "Will send when back online", while the decision waits for the connection. */
function Queued() {
  return <div className="card-queued" role="status"><Icon name="cloudOff" size={14} />Will send when back online</div>;
}

const isTextField = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
    || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit'].includes(el.type)));

const KEYS = { 1: 'deny', 2: 'allow', 3: 'always' } as const;
type Choice = (typeof KEYS)[keyof typeof KEYS];

/** The card's question: what the tool would do. */
function permissionTitle(toolName: string): string {
  if (toolName === 'Bash') return 'Allow Bash to run this?';
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(toolName)) return `Allow ${toolName} to change this file?`;
  if (toolName === 'WebFetch') return 'Allow WebFetch to open this?';
  return `Allow ${toolName}?`;
}

/**
 * A yes/no card's answering (the permission card and the start_task card): 1 No (with the typed note), 2 Yes, 3 Always
 * when `always`; the keys work on the focused card, and from anywhere when it is the only open card in the tab.
 */
function useYesNo(approval: ApprovalInfo, only: boolean, always: boolean) {
  const { busy, error, decide, queued } = useDecide(approval);
  const { key: draftId, draft } = useTaskDraft(approval.taskId);
  const card = useRef<HTMLElement>(null);

  const answer = async (choice: Choice) => {
    if (busy || (choice === 'always' && !always)) return;
    const body: DecisionBody = choice === 'deny' && draft ? { decision: 'deny', note: draft } : { decision: choice };
    // The note stays in the box until the decision is really sent (decisions.ts clears it then).
    await decide(body, draftId);
  };
  const fromKey = (e: KeyboardEvent | ReactKeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || isTextField(e.target)) return false;
    const choice = KEYS[e.key as unknown as keyof typeof KEYS];
    if (!choice || (choice === 'always' && !always)) return false;
    e.preventDefault();
    void answer(choice);
    return true;
  };
  const onKeyDown = (e: ReactKeyboardEvent) => { if (fromKey(e)) e.stopPropagation(); };

  // The only open card in the tab answers 1 / 2 / 3 from anywhere but a text field, a menu or a dialog.
  const keys = useRef(fromKey);
  keys.current = fromKey;
  useEffect(() => {
    if (!only) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !card.current?.isConnected) return;
      if (document.querySelector('[aria-modal="true"], [role="menu"]')) return;
      keys.current(e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [only]);

  const button = (choice: Choice, key: number, label: string, primary = false) => (
    <button type="button" className={`btn card-btn${primary ? ' btn-primary' : ''}${queued?.decision === choice ? ' pressed' : ''}`}
      aria-keyshortcuts={String(key)} aria-pressed={queued ? queued.decision === choice : undefined} disabled={busy}
      onClick={() => void answer(choice)}>
      <span className="card-key mono" aria-hidden="true">{key}</span>{label}
    </button>
  );
  return { card, error, queued, draft, onKeyDown, button };
}

const noteFoot = (draft: string) => (draft ? 'No sends what you typed in the box as a note.' : 'Type in the box first to say no with a note.');

function PermissionCard({ approval, only }: { approval: ApprovalInfo; only: boolean }) {
  const project = useApp(s => s.tasks[approval.taskId]?.project);
  // Always grants exactly what the footnote says (alwaysUpdates); with nothing it can grant there is no Always.
  const grants = alwaysGrants(approval.suggestions, project);
  const rule = grants.length > 0;
  const { card, error, queued, draft, onKeyDown, button } = useYesNo(approval, only, rule);
  const diff = toolDiff(approval.toolName, approval.input);
  const path = (approval.input as { file_path?: unknown } | null)?.file_path;

  const title = permissionTitle(approval.toolName);
  return (
    <section ref={card} className="card approval-card" aria-label={title} tabIndex={-1} onKeyDown={onKeyDown} data-approval={approval.id}>
      <div className="card-head"><Icon name="warning" size={16} className="text-warn" /><span>{title}</span></div>
      {approval.reason && <div className="card-reason">{approval.reason}</div>}
      {diff ? (
        <>
          {typeof path === 'string' && <pre className="card-input">{path}</pre>}
          <DiffBox lines={diff} />
        </>
      ) : <pre className="card-input">{inputPreview(approval.toolName, approval.input)}</pre>}
      {error && <div className="card-error" role="alert">{error}</div>}
      <div className="card-actions">
        {button('deny', 1, 'No')}
        {button('allow', 2, 'Yes', true)}
        {rule && button('always', 3, 'Always')}
      </div>
      {queued ? <Queued /> : (
        <p className="card-foot">
          {rule && <>Always = don’t ask again for {grants.map((g, i) => (
            <Fragment key={g.where}>
              {i > 0 && (i === grants.length - 1 ? ', and ' : ', ')}
              {orList(g.rules.map(r => <code key={r}>{r}</code>))} {g.where}
            </Fragment>
          ))}. </>}
          {noteFoot(draft)}
        </p>
      )}
    </section>
  );
}

/**
 * A task asking to start another task (its start_task tool): where (machine, project), how (mode, model, effort), which
 * task asks, and the whole prompt. Bypass is spelled out in words, in the danger tone. 1 No · 2 Yes; no Always.
 */
function StartTaskCard({ approval, request: r, only }: { approval: ApprovalInfo; request: StartTaskRequest; only: boolean }) {
  const { card, error, queued, draft, onKeyDown, button } = useYesNo(approval, only, false);
  const title = 'Start a new task?';
  return (
    <section ref={card} className="card approval-card start-task-card" aria-label={title} tabIndex={-1} onKeyDown={onKeyDown} data-approval={approval.id}>
      <div className="card-head"><Icon name="warning" size={16} className="text-warn" /><span>{title}</span></div>
      <div className="card-reason">{startTaskAsker(r)}</div>
      <dl className="start-task-facts">
        {r.title && <><dt>Title</dt><dd>{r.title}</dd></>}
        <dt>AI</dt><dd>{r.agent === 'codex' ? 'GPT (Codex)' : 'Claude'}</dd>
        <dt>Machine</dt><dd className="mono">{r.machine}</dd>
        <dt>Project</dt><dd className="mono">{r.project}</dd>
        <dt>Mode</dt><dd>{r.mode === 'bypass' ? 'Bypass' : 'Auto'}</dd>
        {r.model && <><dt>Model</dt><dd className="mono">{r.model}</dd></>}
        {r.effort && <><dt>Effort</dt><dd>{r.effort}</dd></>}
      </dl>
      {r.mode === 'bypass' && (
        <div className="start-task-bypass" role="note">
          <Icon name="bolt" size={14} />
          <span>Bypass: this task will run every command without asking you.</span>
        </div>
      )}
      <div className="start-task-prompt-label">Prompt</div>
      <pre className="card-input start-task-prompt" tabIndex={0} aria-label="The new task's prompt">{r.prompt}</pre>
      {error && <div className="card-error" role="alert">{error}</div>}
      <div className="card-actions">
        {button('deny', 1, 'No')}
        {button('allow', 2, 'Yes, start it', true)}
      </div>
      {queued ? <Queued /> : <p className="card-foot">{noteFoot(draft)}</p>}
    </section>
  );
}

/**
 * A question: its options and own-answer boxes. What is picked and typed is a draft in the store (questionDraftKey), so
 * it survives going to another thread or tab and a reload; it goes once the question is decided (store.ts
 * withApproval, withPendingApprovals). Return in an own-answer box answers, or moves on to a question still unanswered.
 */
function QuestionCard({ approval }: { approval: ApprovalInfo }) {
  const { store } = useServices();
  const { busy, error, decide, queued } = useDecide(approval);
  const questions = questionsOf(approval.input);
  const draftId = questionDraftKey(approval.taskId, approval.id);
  const raw = useApp(s => s.drafts[draftId]);
  const picks = readPicks(raw);
  const [missing, setMissing] = useState(false);
  // Set at once on Answer, so a second press (a double Return) before busy shows sends nothing more.
  const sending = useRef(false);
  const setPicks = (fn: (p: Record<string, Pick>) => Record<string, Pick>) =>
    store.set(s => withDraft(s, draftId, writePicks(fn(readPicks(s.drafts[draftId])))));
  const pick = (q: string): Pick => picks[q] ?? { selected: [], other: '' };
  const toggle = (q: string, label: string, multi: boolean) => setPicks(p => {
    const cur = p[q] ?? { selected: [], other: '' };
    const selected = multi ? (cur.selected.includes(label) ? cur.selected.filter(l => l !== label) : [...cur.selected, label]) : [label];
    return { ...p, [q]: { ...cur, selected } };
  });
  const answer = () => {
    if (busy || sending.current) return;
    const answers = buildAnswers(questions, picks);
    if (Object.keys(answers).length < questions.length) { setMissing(true); return; }
    setMissing(false);
    sending.current = true;
    void decide({ decision: 'allow', answers }).then(ok => { if (!ok) sending.current = false; });
  };
  const card = useRef<HTMLElement>(null);
  const onOtherKey = (q: string, e: ReactKeyboardEvent<HTMLInputElement>) => {
    // Return that ends an input method's composition is the input method's; Shift/Ctrl/Alt+Return are left alone.
    const { key, keyCode, repeat, shiftKey, ctrlKey, metaKey, altKey } = e;
    if (!isAnswerKey({ key, keyCode, repeat, shiftKey, ctrlKey, metaKey, altKey, isComposing: e.nativeEvent.isComposing })) return;
    e.preventDefault();
    const next = onReturn(questions, picks, q);
    if (next.kind === 'answer') answer();
    else if (next.kind === 'next') {
      const i = questions.findIndex(x => x.question === next.question);
      card.current?.querySelectorAll('fieldset.question')[i]?.querySelector<HTMLInputElement>('input')?.focus();
    }
  };
  return (
    <section ref={card} className="card approval-card question-card" aria-label="Claude has a question">
      <div className="card-kicker">
        <Icon name="question" size={14} className="text-warn" /><span>Claude has a question</span>
        <span className="card-spacer" />
        {questions[0]?.header && <span className="card-tag mono">{questions[0].header}</span>}
      </div>
      {questions.map((q, i) => (
        <fieldset key={q.question} className="question" disabled={busy}>
          <legend className="question-text">{i > 0 && q.header && <span className="card-tag mono">{q.header}</span>}{q.question}</legend>
          {q.options.map(o => {
            const on = pick(q.question).selected.includes(o.label);
            return (
              <label key={o.label} className={`option${on ? ' on' : ''}`}>
                <input type={q.multiSelect ? 'checkbox' : 'radio'} name={`${approval.id}:${q.question}`} checked={on}
                  onChange={() => toggle(q.question, o.label, q.multiSelect)} />
                <span className="option-text">
                  <strong>{o.label}</strong>
                  {o.description && <span className="option-desc">{o.description}</span>}
                </span>
              </label>
            );
          })}
          <input className="input option-other" placeholder={q.options.length ? 'Or type another answer' : 'Your answer'}
            aria-label={`Your own answer to: ${q.question}`} value={pick(q.question).other} enterKeyHint={i === questions.length - 1 ? 'send' : 'next'}
            onKeyDown={e => onOtherKey(q.question, e)}
            onChange={e => { const other = e.target.value; setPicks(p => ({ ...p, [q.question]: { ...(p[q.question] ?? { selected: [] }), other } })); }} />
        </fieldset>
      ))}
      {(missing || error) && <div className="card-error" role="alert">{missing ? 'Answer every question first.' : error}</div>}
      <div className="card-actions">
        <button type="button" className={`btn card-btn${queued?.decision === 'deny' ? ' pressed' : ''}`} disabled={busy}
          aria-pressed={queued ? queued.decision === 'deny' : undefined} onClick={() => void decide({ decision: 'deny' })}>Skip</button>
        <button type="button" className={`btn btn-primary card-btn${queued?.decision === 'allow' ? ' pressed' : ''}`} disabled={busy}
          aria-pressed={queued ? queued.decision === 'allow' : undefined} onClick={answer}>Answer</button>
      </div>
      {queued && <Queued />}
    </section>
  );
}

function PlanCard({ approval }: { approval: ApprovalInfo }) {
  const { busy, error, decide, queued } = useDecide(approval);
  const mode = useApp(s => s.tasks[approval.taskId]?.mode ?? 'auto');
  const { key: draftId, draft, focus } = useTaskDraft(approval.taskId);
  const [hint, setHint] = useState(false);
  const askChanges = async () => {
    if (!draft) { setHint(true); focus(); return; }
    setHint(false);
    await decide({ decision: 'deny', note: draft }, draftId);
  };
  return (
    <section className="card approval-card plan-card" aria-label="Plan ready for review">
      <div className="card-kicker"><Icon name="plan" size={14} className="text-warn" /><span>Plan ready for review</span></div>
      <div className="plan-body"><Markdown text={planOf(approval.input)} /></div>
      <div className="plan-then">
        <Icon name={mode === 'bypass' ? 'bolt' : 'shield'} size={14} />
        <span>Then carries on in {mode === 'bypass' ? 'Bypass' : 'Auto'}</span>
      </div>
      {error && <div className="card-error" role="alert">{error}</div>}
      {hint && !draft && <div className="card-hint" role="status">Say what should change in the message box, then press Ask for changes.</div>}
      <div className="card-actions">
        <button type="button" className={`btn card-btn${queued?.decision === 'deny' ? ' pressed' : ''}`} disabled={busy}
          aria-pressed={queued ? queued.decision === 'deny' : undefined} onClick={() => void askChanges()}>Ask for changes</button>
        <button type="button" className={`btn btn-primary card-btn${queued?.decision === 'allow' ? ' pressed' : ''}`} disabled={busy}
          aria-pressed={queued ? queued.decision === 'allow' : undefined} onClick={() => void decide({ decision: 'allow' })}>Approve plan</button>
      </div>
      {queued && <Queued />}
    </section>
  );
}
