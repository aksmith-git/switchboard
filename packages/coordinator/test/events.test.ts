import { describe, expect, it } from 'vitest';
import { clipInput, looksLikeLoginError, oneLine, retryPrompt, summarizeTool, toTaskEvents } from '../src/claude/events.ts';

describe('summarizeTool', () => {
  it('names the tool and its main argument on one line', () => {
    expect(summarizeTool('Bash', { command: 'npm   test\n  --run' })).toBe('Bash: npm test --run');
    expect(summarizeTool('Write', { file_path: 'src/a.ts', content: '...' })).toBe('Write: src/a.ts');
    expect(summarizeTool('Grep', { pattern: 'TODO', path: '.' })).toBe('Grep: TODO');
    expect(summarizeTool('WebFetch', { url: 'https://example.com' })).toBe('WebFetch: https://example.com');
    expect(summarizeTool('TodoWrite', { todos: [] })).toBe('TodoWrite: update the todo list');
    expect(summarizeTool('AskUserQuestion', { questions: [{ question: 'Tea or coffee?' }] })).toBe('AskUserQuestion: Tea or coffee?');
    expect(summarizeTool('ExitPlanMode', { plan: '...' })).toBe('ExitPlanMode: plan ready for approval');
    expect(summarizeTool('mcp__zoho__search', { query: 'invoice 42' })).toBe('mcp__zoho__search: invoice 42');
    expect(summarizeTool('Mystery', { n: 1 })).toBe('Mystery');
  });

  it('cuts a long summary to 200 characters', () => {
    const s = summarizeTool('Bash', { command: 'x'.repeat(500) });
    expect(s).toHaveLength(200);
    expect(s.endsWith('…')).toBe(true);
  });
});

describe('toTaskEvents', () => {
  it('turns assistant blocks, tool results and interrupt lines into display events', () => {
    expect(toTaskEvents({ kind: 'assistant', blocks: [{ type: 'text', text: 'Running' }, { type: 'text', text: '  ' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] }))
      .toEqual([
        { type: 'assistant_text', text: 'Running' },
        { type: 'tool_use', toolUseId: 't1', name: 'Bash', summary: 'Bash: ls', input: { command: 'ls' } },
      ]);
    expect(toTaskEvents({ kind: 'tool_results', results: [{ toolUseId: 't1', isError: true, text: 'denied' }] }))
      .toEqual([{ type: 'tool_result', toolUseId: 't1', isError: true, text: 'denied' }]);
    expect(toTaskEvents({ kind: 'user_text', text: '[Request interrupted by user]' })).toEqual([{ type: 'notice', text: '[Request interrupted by user]' }]);
    // Claude echoes a local command's output. The model switch's echo is the notice the user sees; /compact's "Compacted"
    // echo is left out, because the coordinator's own Compacting… / Compacted notices already say it.
    expect(toTaskEvents({ kind: 'user_text', text: '<local-command-stdout>Set model to sonnet</local-command-stdout>' })).toEqual([{ type: 'notice', text: 'Set model to sonnet' }]);
    expect(toTaskEvents({ kind: 'user_text', text: '<local-command-stdout>Compacted </local-command-stdout>' })).toEqual([]);
    expect(toTaskEvents({ kind: 'user_text', text: '<local-command-stdout>Compacted (ctrl+o to see full summary)</local-command-stdout>' })).toEqual([]);
    expect(toTaskEvents({ kind: 'text_delta', text: 'x' })).toEqual([]);
  });

  it('keeps large tool inputs out of the event log', () => {
    expect(clipInput({ a: 1 })).toEqual({ a: 1 });
    const big = clipInput({ content: 'x'.repeat(20_000) }) as { truncated: boolean; preview: string };
    expect(big.truncated).toBe(true);
    expect(big.preview).toHaveLength(8000);
  });
});

describe('helpers', () => {
  it('spots sign-in errors', () => {
    expect(looksLikeLoginError('Not logged in · Please run /login')).toBe(true);
    expect(looksLikeLoginError('Invalid API key · Fix external API key')).toBe(true);
    expect(looksLikeLoginError('All tests passed')).toBe(false);
  });

  it('writes a retry message that names the blocked action', () => {
    expect(retryPrompt('Bash: git push --force')).toContain('Bash: git push --force');
    expect(oneLine('a\n\n b', 10)).toBe('a b');
  });
});
