import { describe, expect, it } from 'vitest';
import { routerStep, shortPath, toolArg, toolView, workingStep, type ToolCall } from '../src/tools.ts';

const call = (name: string, input: unknown, result: ToolCall['result'] = null, waiting = false): ToolCall =>
  ({ name, summary: `${name}: x`, input, result, waiting });
const ok = (text: string) => ({ isError: false, text });

describe('tool arguments', () => {
  it('shows a path inside the project relative to it', () => {
    expect(shortPath('C:\\code\\_work\\switchboard\\packages\\web\\src\\x.ts', 'switchboard')).toBe('packages/web/src/x.ts');
    expect(shortPath('/Users/a/ios/App.swift', 'ios')).toBe('App.swift');
    expect(shortPath('/etc/hosts', 'ios')).toBe('/etc/hosts');
    expect(shortPath('/x/ios', 'ios')).toBe('/x/ios');
    expect(shortPath('/x/y.ts')).toBe('/x/y.ts');
  });

  it('picks the main argument per tool, once, without the tool name', () => {
    expect(toolArg('Bash', 'Bash: npm test', { command: 'npm test\necho done' })).toBe('npm test');
    expect(toolArg('Read', 'Read: /p/demo/a.ts', { file_path: '/p/demo/a.ts' }, 'demo')).toBe('a.ts');
    expect(toolArg('Grep', 'Grep: TODO', { pattern: 'TODO', path: '/p/demo/src' }, 'demo')).toBe('TODO in src');
    expect(toolArg('WebFetch', 'WebFetch: https://x.dev', { url: 'https://x.dev' })).toBe('https://x.dev');
    expect(toolArg('TodoWrite', 'TodoWrite', {})).toBe('');
  });
});

describe('tool rows', () => {
  it('counts the lines Read returned', () => {
    const v = toolView(call('Read', { file_path: 'package.json' }, ok('     1→{\n     2→  "name": "x"\n     3→}\n')), { live: false });
    expect(v).toMatchObject({ status: 'done', meta: { text: '3 lines', tone: 'faint' } });
    expect(toolView(call('Read', { file_path: 'a' }, ok('one line')), { live: false }).meta?.text).toBe('1 line');
  });

  it('does not count the empty numbered line real Claude adds after a final newline (tab form, as recorded)', () => {
    // Claude Code 2.1.339 read "one\ntwo\nthree\n" as this: tab-numbered, plus an empty line 4.
    expect(toolView(call('Read', { file_path: '/tmp/x.txt' }, ok('1\tone\n2\ttwo\n3\tthree\n4\t')), { live: false }).meta?.text).toBe('3 lines');
    // A blank line inside the file still counts.
    expect(toolView(call('Read', { file_path: '/tmp/y.txt' }, ok('1\tone\n2\t\n3\tthree')), { live: false }).meta?.text).toBe('3 lines');
  });

  it('shows +added −removed for file edits, with the diff', () => {
    const v = toolView(call('Edit', { file_path: 'a', old_string: 'x\ny', new_string: 'x\nz\nw' }, ok('ok')), { live: false });
    expect(v.meta?.text).toBe('+2 −1');
    expect(v.diff?.length).toBe(4);
    expect(toolView(call('Write', { file_path: 'a', content: 'a\nb\nc\nd' }, ok('ok')), { live: false }).meta?.text).toBe('+4');
  });

  it('counts matches and files for Grep and Glob', () => {
    expect(toolView(call('Grep', { pattern: 'x' }, ok('Found 3 files\na\nb\nc')), { live: false }).meta?.text).toBe('3 files');
    expect(toolView(call('Grep', { pattern: 'x', output_mode: 'content' }, ok('a:1:x\nb:2:x')), { live: false }).meta?.text).toBe('2 matches');
    expect(toolView(call('Grep', { pattern: 'x', output_mode: 'count' }, ok('Found 7 total occurrences across 2 files.')), { live: false }).meta?.text).toBe('7 matches');
    expect(toolView(call('Grep', { pattern: 'x' }, ok('No files found')), { live: false }).meta?.text).toBe('no matches');
    expect(toolView(call('Glob', { pattern: '*.ts' }, ok('a.ts\nb.ts')), { live: false }).meta?.text).toBe('2 files');
    expect(toolView(call('Glob', { pattern: '*.ts' }, ok('No files found')), { live: false }).meta?.text).toBe('0 files');
  });

  it('shows exit N or error on failure', () => {
    expect(toolView(call('Bash', { command: 'git push' }, { isError: true, text: 'Exit code 1\nrejected' }), { live: false }))
      .toMatchObject({ status: 'failed', meta: { text: 'exit 1' } });
    expect(toolView(call('Bash', { command: 'x' }, { isError: true, text: 'denied' }), { live: false }).meta?.text).toBe('error');
  });

  it('is waiting while an approval is open, running while the turn runs, stopped after', () => {
    expect(toolView(call('Bash', { command: 'npm test' }, null, true), { live: true })).toMatchObject({ status: 'waiting', meta: { text: 'waiting', tone: 'warn' } });
    expect(toolView(call('Bash', { command: 'npm test' }), { live: true })).toMatchObject({ status: 'running', meta: null });
    expect(toolView(call('Bash', { command: 'npm test' }), { live: false })).toMatchObject({ status: 'stopped', meta: null });
  });

  it('shows no meta for a finished Bash call', () => {
    expect(toolView(call('Bash', { command: 'ls' }, ok('a\nb')), { live: false })).toMatchObject({ status: 'done', meta: null, arg: 'ls' });
  });
});

describe('working line', () => {
  it('says what the current call does, in the present tense', () => {
    expect(workingStep({ state: 'working', current: { name: 'Bash', summary: 'Bash: npm test', input: { command: 'npm test' } } }))
      .toEqual({ verb: 'Running', arg: 'npm test' });
    expect(workingStep({ state: 'working', current: { name: 'Read', summary: '', input: { file_path: '/r/demo/a.md' } }, project: 'demo' }))
      .toEqual({ verb: 'Reading', arg: 'a.md' });
    expect(workingStep({ state: 'working', current: { name: 'mcp__x__y', summary: 'mcp__x__y: q', input: {} } })).toEqual({ verb: 'Using mcp__x__y', arg: 'q' });
  });

  it('thinks between calls, starts before them, and is gone otherwise', () => {
    expect(workingStep({ state: 'working', current: null })).toEqual({ verb: 'Thinking', arg: '' });
    expect(workingStep({ state: 'starting', current: null })).toEqual({ verb: 'Starting', arg: '' });
    expect(workingStep({ state: 'waiting', current: null })).toBeNull();
    expect(workingStep({ state: 'idle', current: null })).toBeNull();
  });
  it('shows the router thinking until its reply streams in, and starting before that', () => {
    expect(routerStep('starting', false)).toEqual({ verb: 'Starting the router', arg: '' });
    expect(routerStep('working', false)).toEqual({ verb: 'Thinking', arg: '' });
    expect(routerStep('working', true)).toBeNull();
    for (const s of ['none', 'idle', 'asleep', 'failed']) expect(routerStep(s, false)).toBeNull();
  });
});
