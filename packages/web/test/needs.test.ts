import { describe, expect, it } from 'vitest';
import type { ApprovalInfo } from '@switchboard/protocol';
import { needsRow, needsText, planTitle } from '../src/needs.ts';

const at = '2026-12-08T00:00:00.000Z';
const approval = (extra: Partial<ApprovalInfo>): ApprovalInfo => ({
  id: 'a', taskId: 'k', threadId: 't', requestId: 'r', kind: 'permission', toolName: 'Bash', input: {}, summary: '',
  reason: null, state: 'pending', note: null, createdAt: at, decidedAt: null, ...extra,
});

describe('Needs you rows', () => {
  it('says what a permission would do, without the tool name in front', () => {
    expect(needsText(needsRow(approval({ toolName: 'Bash', summary: 'Bash: npm test -- --coverage', input: { command: 'npm test -- --coverage' } }))))
      .toBe('Run npm test -- --coverage');
    expect(needsText(needsRow(approval({ toolName: 'Write', summary: 'Write: /r/demo/CHANGELOG.md', input: { file_path: '/r/demo/CHANGELOG.md' } }), 'demo')))
      .toBe('Write CHANGELOG.md');
    expect(needsText(needsRow(approval({ toolName: 'mcp__gh__issue', summary: 'mcp__gh__issue: fix it', input: { title: 'fix it' } }))))
      .toBe('Use mcp__gh__issue fix it');
  });

  it('names a plan by its title and a question by its text, as plain text', () => {
    const plan = approval({ kind: 'plan', toolName: 'ExitPlanMode', input: { plan: '## Move **task state** into `state`\n\n1. Add it' } });
    expect(needsRow(plan)).toEqual({ kind: 'plan', verb: 'Review plan', object: 'Move task state into state' });
    expect(needsText(needsRow(plan))).toBe('Review plan: Move task state into state');
    const q = approval({ kind: 'question', toolName: 'AskUserQuestion', input: { questions: [{ question: 'Which *database*?', options: [] }] } });
    expect(needsText(needsRow(q))).toBe('Answer: Which database?');
  });

  it('says which task a start_task card would start, and where', () => {
    const input = { machine: 'pc', project: 'demo', mode: 'auto', prompt: 'Write the docs\nfor the API', parent: { id: 'k', title: 'Lead', machine: 'pc', project: 'demo', mode: 'auto' }, depth: 1 };
    const a = approval({ toolName: 'mcp__switchboard__start_task', summary: 'start_task: pc/demo', input });
    expect(needsText(needsRow(a))).toBe('Start a task on pc/demo: Write the docs');
    expect(needsText(needsRow(approval({ toolName: 'mcp__switchboard__start_task', input: { ...input, mode: 'bypass', title: 'Docs' } }))))
      .toBe('Start a task on pc/demo in Bypass: Docs');
    expect(needsText(needsRow(approval({ toolName: 'mcp__switchboard__start_task', input: { ...input, prompt: '  ' } })))).toBe('Start a task on pc/demo');
    expect(needsText(needsRow(approval({ toolName: 'mcp__switchboard__start_task', input: {} })))).toBe('Start a task');
  });

  it('takes a plan without a heading by its first line', () => {
    expect(planTitle('\n  - Add a column\n- Backfill')).toBe('Add a column');
    expect(planTitle('')).toBe('');
    expect(needsText(needsRow(approval({ kind: 'plan', toolName: 'ExitPlanMode', input: {} })))).toBe('Review plan');
  });
});
