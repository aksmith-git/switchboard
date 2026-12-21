import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { allowLine, controlRequestLine, denyLine, parseLine, userLine } from '../src/claude/lines.ts';

const FIXTURES = resolve(import.meta.dirname, '../../../testing/fixtures/claude');
const fixture = (name: string) => readFileSync(join(FIXTURES, `probe-${name}.jsonl`), 'utf8').split('\n').filter(Boolean).map(parseLine);
const line = (o: object) => JSON.stringify(o);

describe('parseLine: recorded sessions (Claude Code 2.1.337)', () => {
  it('reads init, text, the rate limit, the result and the initialize answer', () => {
    const parsed = fixture('auto-basic');
    expect(parsed.filter(p => p.kind === 'other' && p.type === 'invalid')).toEqual([]);
    expect(parsed.find(p => p.kind === 'init')).toEqual({
      kind: 'init', sessionId: '22ad1047-c6c8-46b4-8eaf-a874262c3bb4', model: 'claude-haiku-5-5', permissionMode: 'auto',
      // The fixtures' command lists were emptied.
      slashCommands: null,
    });
    expect(parsed.flatMap(p => (p.kind === 'text_delta' ? [p.text] : [])).join('')).toBe('pong');
    expect(parsed.flatMap(p => (p.kind === 'assistant' ? p.blocks : [])).flatMap(b => (b.type === 'text' ? [b.text] : [])).join('')).toBe('pong');
    expect(parsed.find(p => p.kind === 'rate_limit')).toMatchObject({
      info: {
        status: 'allowed',
        unifiedWindows: {
          five_hour: { utilization: 0.17, resetsAt: 1796695800, status: 'allowed' },
          seven_day: { utilization: 0.64, resetsAt: 1796806800, status: 'allowed' },
        },
      },
    });
    expect(parsed.find(p => p.kind === 'result')).toMatchObject({ subtype: 'success', isError: false, result: 'pong', denials: [] });
    expect(parsed.find(p => p.kind === 'control_response')).toMatchObject({ requestId: 'probe_init', ok: true });
  });

  it('reads the session id of a fork and the mode of a bypass session', () => {
    expect(fixture('auto-fork').find(p => p.kind === 'init')).toMatchObject({ sessionId: 'a5d6a5d9-58b6-41c9-a5ed-99f8034b3a09' });
    expect(fixture('bypass-write').find(p => p.kind === 'init')).toMatchObject({ permissionMode: 'bypassPermissions' });
  });
});

describe('parseLine: slash commands', () => {
  it('reads the recorded commands_changed: name, description and argumentHint of each, nothing else', () => {
    const changed = fixture('auto-blocked').find(p => p.kind === 'commands');
    if (changed?.kind !== 'commands') throw new Error('no commands_changed line');
    expect(changed.commands).toHaveLength(96);
    expect(changed.commands.every(c => Object.keys(c).join() === 'name,description,argumentHint')).toBe(true);
    const named = (name: string) => changed.commands.find(c => c.name === name);
    expect(named('superpowers:brainstorming')).toEqual({
      name: 'superpowers:brainstorming', argumentHint: '',
      description: '(superpowers) You MUST use this before any creative work - creating features, building components, adding functionality, or modifying behavior. Explores user intent, requirements and design before implementation.',
    });
    expect(named('compact')).toMatchObject({ argumentHint: '<optional custom summarization instructions>' });
    expect(named('context')).toMatchObject({ argumentHint: '' });
    expect(named('rea:trace_crash (MCP)')).toBeDefined();
  });

  it('reads init\'s slash_commands as names, or null when it lists none', () => {
    const init = (o: object) => parseLine(line({ type: 'system', subtype: 'init', session_id: 's', ...o }));
    expect(init({ slash_commands: ['compact', ' context ', 'compact', '', 7, 'review-pr'] })).toMatchObject({ slashCommands: ['compact', 'context', 'review-pr'] });
    for (const none of [{}, { slash_commands: [] }, { slash_commands: 'compact' }, { slash_commands: [null] }]) {
      expect(init(none), JSON.stringify(none)).toMatchObject({ kind: 'init', slashCommands: null });
    }
  });

  it('keeps commands with a name, once, with "" for missing texts and long texts cut', () => {
    const parsed = parseLine(line({
      type: 'system', subtype: 'commands_changed',
      commands: [{ name: 'a', description: 'x'.repeat(2000) }, { name: 'a', description: 'again' }, { description: 'no name' }, 'junk', { name: 'b', argumentHint: 5 }],
    }));
    if (parsed.kind !== 'commands') throw new Error(parsed.kind);
    expect(parsed.commands.map(c => [c.name, c.description.length, c.argumentHint])).toEqual([['a', 1000, ''], ['b', 0, '']]);
    expect(parseLine(line({ type: 'system', subtype: 'commands_changed', commands: Array.from({ length: 1200 }, (_, i) => ({ name: `c${i}` })) })))
      .toMatchObject({ kind: 'commands', commands: { length: 1000 } });
    expect(parseLine(line({ type: 'system', subtype: 'commands_changed' }))).toEqual({ kind: 'other', type: 'system/commands_changed' });
  });

  it('reads the status Claude reports (compacting while /compact runs)', () => {
    expect(parseLine(line({ type: 'system', subtype: 'status', status: 'compacting', permissionMode: 'auto' }))).toEqual({ kind: 'status', status: 'compacting', permissionMode: 'auto' });
    expect(parseLine(line({ type: 'system', subtype: 'status', status: null }))).toEqual({ kind: 'status', status: null, permissionMode: null });
  });
});

describe('parseLine: control protocol and tool lines', () => {
  it('reads a permission request', () => {
    const req = line({
      type: 'control_request', request_id: 'r-1',
      request: { subtype: 'can_use_tool', tool_name: 'Write', display_name: 'Write', input: { file_path: 'a.txt', content: 'x' },
        description: 'a.txt', tool_use_id: 'toolu_1', decision_reason: 'outside the project' },
    });
    expect(parseLine(req)).toEqual({
      kind: 'can_use_tool', requestId: 'r-1',
      request: { subtype: 'can_use_tool', toolName: 'Write', input: { file_path: 'a.txt', content: 'x' }, toolUseId: 'toolu_1',
        decisionReason: 'outside the project', description: 'a.txt', suggestions: null, agentId: null },
    });
    // A subagent's request carries its agent_id (real Claude Code, seen in a runner log): the task_id of its task_started.
    expect(parseLine(line({
      type: 'control_request', request_id: 'r-3',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', display_name: 'Bash', input: { command: 'ls' }, tool_use_id: 'toolu_3', agent_id: 'a0000000000000007' },
    }))).toMatchObject({ kind: 'can_use_tool', request: { toolName: 'Bash', agentId: 'a0000000000000007' } });
    // Real Claude Code 2.1.337, probed: the suggestions are kept exactly as sent.
    const suggestions = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm --version' }], behavior: 'allow', destination: 'localSettings' }];
    const bash = (permission_suggestions: unknown) => parseLine(line({
      type: 'control_request', request_id: 'r-2',
      request: { subtype: 'can_use_tool', tool_name: 'Bash', display_name: 'Bash', input: { command: 'npm --version' }, permission_suggestions,
        decision_reason: 'requires approval', decision_reason_type: 'other', tool_use_id: 'toolu_2' },
    }));
    expect(bash(suggestions)).toMatchObject({ kind: 'can_use_tool', request: { toolName: 'Bash', suggestions } });
    for (const odd of [[], 'addRules', [suggestions[0], 'x'], [null], [[1]], { type: 'addRules' }]) {
      expect(bash(odd)).toMatchObject({ request: { suggestions: null } });
    }
    expect(parseLine(line({ type: 'control_request', request_id: 'h-1', request: { subtype: 'hook_callback' } })))
      .toEqual({ kind: 'control_request', requestId: 'h-1', subtype: 'hook_callback' });
    expect(parseLine(line({ type: 'control_cancel_request', request_id: 'r-1' }))).toEqual({ kind: 'control_cancel', requestId: 'r-1' });
    expect(parseLine(line({ type: 'control_response', response: { subtype: 'error', request_id: 'sb-1', error: 'unsupported' } })))
      .toEqual({ kind: 'control_response', requestId: 'sb-1', ok: false, response: null, error: 'unsupported' });
  });

  it('reads tool calls, tool results, interrupts and denials, and skips subagent lines', () => {
    expect(parseLine(line({ type: 'assistant', parent_tool_use_id: null, message: { content: [
      { type: 'thinking', thinking: '' }, { type: 'text', text: 'Running it' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
    ] } }))).toEqual({ kind: 'assistant', blocks: [{ type: 'text', text: 'Running it' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] });
    expect(parseLine(line({ type: 'user', parent_tool_use_id: null, message: { content: [
      { type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'a\nb' }], is_error: false },
    ] } }))).toEqual({ kind: 'tool_results', results: [{ toolUseId: 't1', isError: false, text: 'a\nb' }] });
    expect(parseLine(line({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } })))
      .toEqual({ kind: 'user_text', text: '[Request interrupted by user]' });
    // After /compact, real Claude 2.1.339 sends its summary of the conversation as a synthetic user line: context for
    // Claude, not something to show the user (recorded shape, text shortened).
    expect(parseLine(line({ type: 'user', isReplay: false, isSynthetic: true, message: { content: 'This session is being continued from a previous conversation…' } })))
      .toEqual({ kind: 'other', type: 'user/synthetic' });
    expect(parseLine(line({ type: 'assistant', parent_tool_use_id: 'toolu_9', message: { content: [{ type: 'text', text: 'sub' }] } })).kind).toBe('other');
    expect(parseLine(line({ type: 'result', subtype: 'success', is_error: false, result: 'no', total_cost_usd: 0.02, duration_ms: 9,
      permission_denials: [{ tool_name: 'Bash', tool_use_id: 't2', tool_input: { command: 'x' } }] })))
      .toEqual({ kind: 'result', subtype: 'success', isError: false, result: 'no', totalCostUsd: 0.02, durationMs: 9,
        denials: [{ toolName: 'Bash', toolUseId: 't2', input: { command: 'x' } }] });
    expect(parseLine('not json')).toEqual({ kind: 'other', type: 'invalid' });
  });

  it('clips long tool output', () => {
    const r = parseLine(line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'x'.repeat(10_000) }] } }));
    expect(r.kind === 'tool_results' && r.results[0].text.length).toBe(4000);
  });
});

describe('lines the coordinator writes', () => {
  it('builds user, control request, allow and deny lines', () => {
    expect(JSON.parse(userLine('hi'))).toEqual({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] }, parent_tool_use_id: null, session_id: '' });
    expect(JSON.parse(controlRequestLine('sb-1', { subtype: 'interrupt' }))).toEqual({ type: 'control_request', request_id: 'sb-1', request: { subtype: 'interrupt' } });
    expect(parseLine(allowLine('r-1', { a: 1 }))).toEqual({ kind: 'control_response', requestId: 'r-1', ok: true, response: { behavior: 'allow', updatedInput: { a: 1 } }, error: null });
    const rules = [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm --version' }], behavior: 'allow', destination: 'localSettings' }];
    expect(JSON.parse(allowLine('r-2', { command: 'npm --version' }, rules))).toEqual({
      type: 'control_response',
      response: { subtype: 'success', request_id: 'r-2', response: { behavior: 'allow', updatedInput: { command: 'npm --version' }, updatedPermissions: rules } },
    });
    expect(JSON.parse(denyLine('r-1', 'not now')).response.response).toEqual({ behavior: 'deny', message: 'not now', interrupt: false });
  });

  it('puts content blocks before the text in a user line', () => {
    const block = { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'AAAA' } };
    expect(JSON.parse(userLine('look', [block])).message.content).toEqual([block, { type: 'text', text: 'look' }]);
    expect(JSON.parse(userLine('plain')).message.content).toEqual([{ type: 'text', text: 'plain' }]);
  });
});

describe('parseLine: subagents (recorded with Claude Code 2.1.339)', () => {
  const events = (name: string) => fixture(name).flatMap(p => (p.kind === 'background' ? [p.event] : []));

  it('reads background subagents: started, progress, ended, and the running list', () => {
    const e = events('subagents-background');
    expect(e.filter(x => x.type === 'started')).toEqual([
      { type: 'started', id: 'a00fe0aa86c2d6ef0', taskType: 'local_agent', description: 'Read a.txt contents', agentType: 'general-purpose', background: true },
      { type: 'started', id: 'a1d8553de853af455', taskType: 'local_agent', description: 'Run echo hello command', agentType: 'general-purpose', background: true },
    ]);
    expect(e.filter(x => x.type === 'progress')).toEqual([
      { type: 'progress', id: 'a00fe0aa86c2d6ef0', description: 'Reading a.txt', agentType: 'general-purpose', toolUses: 1 },
      { type: 'progress', id: 'a1d8553de853af455', description: 'Running Run echo hello', agentType: 'general-purpose', toolUses: 1 },
    ]);
    // task_updated (no summary), then task_notification (the report), for each.
    expect(e.filter(x => x.type === 'ended').map(x => x.type === 'ended' && [x.id, x.status, x.summary !== null])).toEqual([
      ['a1d8553de853af455', 'completed', false], ['a1d8553de853af455', 'completed', true],
      ['a00fe0aa86c2d6ef0', 'completed', false], ['a00fe0aa86c2d6ef0', 'completed', true],
    ]);
    expect(e.filter(x => x.type === 'running').map(x => x.type === 'running' && x.tasks.length)).toEqual([1, 2, 1, 0]);
  });

  it('reads a foreground subagent, and still skips the lines from inside it', () => {
    const parsed = fixture('subagents-foreground');
    expect(events('subagents-foreground').map(x => x.type)).toEqual(['started', 'progress', 'progress', 'ended', 'ended']);
    expect(events('subagents-foreground')[0]).toMatchObject({ background: false, description: 'Count text files' });
    // The Agent call and its hand-back are the task's own lines; the subagent's Glob and Read are not.
    const tools = parsed.flatMap(p => (p.kind === 'assistant' ? p.blocks : [])).flatMap(b => (b.type === 'tool_use' ? [b.name] : []));
    expect(tools).toEqual(['Agent']);
  });

  it('reads task_updated only when it ends the task, and needs a task id', () => {
    expect(parseLine(line({ type: 'system', subtype: 'task_updated', task_id: 't1', patch: { status: 'running' } }))).toEqual({ kind: 'other', type: 'system/task_updated' });
    expect(parseLine(line({ type: 'system', subtype: 'task_updated', task_id: 't1', patch: { status: 'failed' } })))
      .toEqual({ kind: 'background', event: { type: 'ended', id: 't1', status: 'failed', summary: null } });
    expect(parseLine(line({ type: 'system', subtype: 'task_started', description: 'x' }))).toEqual({ kind: 'other', type: 'system/task_started' });
  });
});
