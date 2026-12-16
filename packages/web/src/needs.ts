import type { ApprovalInfo } from '@switchboard/protocol';
import { isStartTask, planOf, questionsOf, startTaskName, startTaskOf } from './approvals.ts';
import { plainText } from './format.ts';
import { toolArg } from './tools.ts';

// The Needs you rows (HANDOFF-B §5 "Needs you rows"): the kind's icon, a verb and its object ("Run npm test",
// "Review plan: Move task state…", "Answer: Which database…?"), never the tool name in front. Plain text only: no
// markdown markers. Pure (needs.test.ts); NeedsYou draws it.

export type NeedsKind = 'permission' | 'plan' | 'question';

export interface NeedsRow { kind: NeedsKind; verb: string; object: string }

const VERBS: Record<string, string> = {
  Bash: 'Run', Read: 'Read', Write: 'Write', Edit: 'Edit', MultiEdit: 'Edit', NotebookEdit: 'Edit', Grep: 'Search for',
  Glob: 'Find', WebFetch: 'Fetch', WebSearch: 'Search the web for',
};

/** A plan's title: its first heading, else its first line, as plain text. */
export function planTitle(plan: string): string {
  const lines = plan.split('\n').map(l => l.trim()).filter(Boolean);
  const heading = lines.find(l => /^#{1,6}\s/.test(l));
  return plainText(heading ?? lines[0] ?? '');
}

export function needsRow(a: ApprovalInfo, project?: string): NeedsRow {
  if (a.kind === 'plan') return { kind: 'plan', verb: 'Review plan', object: planTitle(planOf(a.input)) };
  if (a.kind === 'question') return { kind: 'question', verb: 'Answer', object: plainText(questionsOf(a.input)[0]?.question ?? '') };
  if (isStartTask(a)) {
    // A task asking to start another: "Start a task on pc/demo: Write the docs".
    const r = startTaskOf(a.input);
    if (r) {
      const name = startTaskName(r);
      const verb = `Start a task on ${r.machine}/${r.project}${r.mode === 'bypass' ? ' in Bypass' : ''}`;
      return { kind: 'permission', verb: name ? `${verb}:` : verb, object: name };
    }
    return { kind: 'permission', verb: 'Start a task', object: '' };
  }
  const object = toolArg(a.toolName, a.summary, a.input, project);
  const verb = VERBS[a.toolName];
  return verb ? { kind: 'permission', verb, object } : { kind: 'permission', verb: `Use ${a.toolName}`, object };
}

/** The row as one line: "Run npm test", "Review plan: Title". */
export function needsText(r: NeedsRow): string {
  if (!r.object) return r.verb;
  return r.kind === 'permission' ? `${r.verb} ${r.object}` : `${r.verb}: ${r.object}`;
}
