import { describe, expect, it } from 'vitest';
import type { ApprovalInfo } from '@switchboard/protocol';
import { buildAnswers, decisionText, inputPreview, isStartTask, planOf, questionsOf, startTaskAsker, startTaskDecision, startTaskName, startTaskOf } from '../src/approvals.ts';

describe('approval cards', () => {
  it('reads the questions of an AskUserQuestion input and skips malformed ones', () => {
    const input = { questions: [
      { question: 'Tea or coffee?', header: 'Drink', options: [{ label: 'Tea', description: 'hot' }, { label: 'Coffee' }, { nope: 1 }], multiSelect: false },
      { header: 'no question' },
    ] };
    expect(questionsOf(input)).toEqual([{
      question: 'Tea or coffee?', header: 'Drink', multiSelect: false,
      options: [{ label: 'Tea', description: 'hot' }, { label: 'Coffee', description: null }],
    }]);
    expect(questionsOf(null)).toEqual([]);
  });

  it('builds one answer per question, typed text first, several choices joined', () => {
    const qs = [
      { question: 'A?', header: null, options: [], multiSelect: false },
      { question: 'B?', header: null, options: [], multiSelect: true },
      { question: 'C?', header: null, options: [], multiSelect: false },
    ];
    expect(buildAnswers(qs, {
      'A?': { selected: ['x'], other: ' typed ' },
      'B?': { selected: ['one', 'two'], other: 'three' },
      'C?': { selected: [], other: '' },
    })).toEqual({ 'A?': 'typed', 'B?': 'one, two, three' });
  });

  it('previews a command, a path, a write or the JSON', () => {
    expect(inputPreview('Bash', { command: 'npm test' })).toBe('npm test');
    expect(inputPreview('Read', { file_path: 'C:/x/a.ts' })).toBe('C:/x/a.ts');
    expect(inputPreview('Write', { file_path: 'a.txt', content: 'hi' })).toBe('a.txt\n\nhi');
    expect(inputPreview('WebFetch', { url: 'https://x' })).toBe('{\n  "url": "https://x"\n}');
    expect(planOf({ plan: '1. do it' })).toBe('1. do it');
  });

  it('says what happened to a decided approval', () => {
    const a = { state: 'denied', note: 'not now' } as ApprovalInfo;
    expect(decisionText(a)).toBe('Denied: not now');
    expect(decisionText({ ...a, state: 'allowed' })).toBe('Approved');
  });
});

describe('the start_task card', () => {
  const parent = { id: 'k1', title: 'Lead task', machine: 'mac', project: 'site', mode: 'auto' as const };
  const input = { machine: 'pc', project: 'demo', mode: 'bypass', prompt: 'Run the full test suite\nand report', model: 'haiku', effort: 'low', parent, depth: 1 };

  it('knows its tool and reads the request, dropping malformed optional fields', () => {
    expect(isStartTask({ toolName: 'mcp__switchboard__start_task' })).toBe(true);
    expect(isStartTask({ toolName: 'Bash' })).toBe(false);
    expect(startTaskOf(input)).toEqual({ ...input });
    expect(startTaskOf({ ...input, title: 7, model: null, effort: '' }))
      .toEqual({ machine: 'pc', project: 'demo', mode: 'bypass', prompt: 'Run the full test suite\nand report', parent, depth: 1 });
    expect(startTaskOf({ ...input, agent: 'codex' })).toEqual({ ...input, agent: 'codex' });
    expect(startTaskOf({ ...input, agent: 'gemini' })).toEqual({ ...input });
    expect(startTaskOf({ ...input, mode: 'plan' })).toBeNull();
    expect(startTaskOf({ prompt: 'x' })).toBeNull();
    expect(startTaskOf(null)).toBeNull();
    expect(startTaskOf({ machine: 'pc', project: 'demo', mode: 'auto', prompt: 'x' })?.parent).toEqual({ id: '', title: 'a task', machine: '', project: '', mode: 'auto' });
  });

  it('names the new task by its title or the start of its prompt, and the asking task', () => {
    expect(startTaskName({ prompt: 'Run the full test suite\nand report' })).toBe('Run the full test suite');
    expect(startTaskName({ title: ' Tests ', prompt: 'x' })).toBe('Tests');
    expect(startTaskName({ prompt: 'a'.repeat(80) }, 10)).toBe(`${'a'.repeat(9)}…`);
    expect(startTaskAsker({ parent })).toBe('Asked by Lead task on mac/site');
    expect(startTaskAsker({ parent: { ...parent, machine: '' } })).toBe('Asked by Lead task');
  });

  it('says what came of it', () => {
    const a = { state: 'allowed', note: null } as ApprovalInfo;
    expect(startTaskDecision(a)).toBe('Started');
    expect(startTaskDecision({ ...a, state: 'denied' })).toBe('Refused');
    expect(startTaskDecision({ ...a, state: 'denied', note: 'not now' })).toBe('Refused: not now');
    expect(startTaskDecision({ ...a, state: 'cancelled' })).toBe('No longer needed');
  });
});
