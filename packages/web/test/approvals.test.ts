import { describe, expect, it } from 'vitest';
import type { ApprovalInfo } from '@switchboard/protocol';
import { buildAnswers, decisionText, inputPreview, planOf, questionsOf } from '../src/approvals.ts';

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
