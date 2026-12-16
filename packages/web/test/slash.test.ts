import { describe, expect, it } from 'vitest';
import {
  commandsKey, completeSlash, enterSends, filterSlash, parseSwitchboard, slashItems, slashQuery, switchboardItems,
} from '../src/slash.ts';
import type { SlashCommand } from '@switchboard/protocol';

const cmd = (name: string, description = '', argumentHint = ''): SlashCommand => ({ name, description, argumentHint });

// A session's list as commands_changed sends it (in no order): built-ins, interactive ones, skills, a plugin command.
const claude = [
  cmd('superpowers:brainstorming', 'Explore intent and design before building'),
  cmd('compact', 'Clear the conversation history but keep a summary in context', '[instructions]'),
  cmd('config', 'Set a setting by key'),
  cmd('color', 'Set the prompt bar color for this session'),
  cmd('__remote-workflow', 'Run the workflow script'),
  cmd('workflow-launch-exec', 'Execute a server-launched workflow handoff'),
  cmd('agents', '(removed) Ask Claude to create/manage subagents'),
  cmd('extra-usage', 'Renamed to /usage-credits'),
  cmd('simplify', 'Review the changed code'),
  cmd('reverse-engineer-anything', 'A skill of the user\'s own'),
  cmd('context', 'Show how the context window is used'),
  cmd('model', 'Set the AI model'),
  cmd('write-changelog', 'Draft the changelog for a release'),
  cmd('init', 'Initialize a new CLAUDE.md file'),
  cmd('mcp', 'Manage MCP servers'),
  cmd('security-review', 'Complete a security review of the pending changes'),
  cmd('fix-issue', 'Fix a GitHub issue by number', '<number>'),
  cmd('help', 'Show help'),
];

const names = (items: { name: string }[]) => items.map(i => i.name);

describe('slashItems', () => {
  it("task tab: Switchboard's, then Claude's built-ins, then skills and commands, each by name; interactive ones hidden", () => {
    const items = slashItems('task', claude);
    expect(names(items.filter(i => i.group === 'switchboard'))).toEqual(['model', 'effort', 'mode', 'stop', 'new', 'rename', 'archive', 'help']);
    expect(names(items.filter(i => i.group === 'claude'))).toEqual(['compact', 'config', 'context', 'init', 'mcp', 'security-review', 'simplify']);
    expect(names(items.filter(i => i.group === 'skills'))).toEqual(['fix-issue', 'reverse-engineer-anything', 'superpowers:brainstorming', 'write-changelog']);
    const order = ['switchboard', 'claude', 'skills'];
    const groups = items.map(i => order.indexOf(i.group));
    expect(groups).toEqual(items.map(i => order.indexOf(i.group)).sort((a, b) => a - b));
  });

  it("Switchboard's /model and /help win over Claude's", () => {
    const items = slashItems('task', claude);
    expect(items.filter(i => i.name === 'model')).toHaveLength(1);
    expect(items.find(i => i.name === 'model')!.group).toBe('switchboard');
    expect(items.filter(i => i.name === 'help')).toHaveLength(1);
  });

  it('keeps the argument hint and drops duplicates and leading slashes', () => {
    const items = slashItems('task', [...claude, cmd('/fix-issue', 'again')]);
    expect(items.filter(i => i.name === 'fix-issue')).toEqual([{ name: 'fix-issue', description: 'Fix a GitHub issue by number', argumentHint: '<number>', group: 'skills' }]);
  });

  it('Router tab: Switchboard (with a command per machine, no /mode or /stop) and only compact, context and usage', () => {
    const items = slashItems('router', claude, ['mac', 'pc']);
    expect(names(items)).toEqual(['model', 'effort', 'new', 'rename', 'archive', 'mac', 'pc', 'help', 'compact', 'context', 'usage']);
    expect(items.filter(i => i.group === 'claude').map(i => i.name)).toEqual(['compact', 'context', 'usage']);
    expect(items.find(i => i.name === 'pc')!.description).toBe('Send straight to the pc: pick a project');
  });

  it('describes /model and /rename for the tab', () => {
    expect(switchboardItems('task').find(i => i.name === 'rename')!.description).toBe('Rename this task');
    expect(switchboardItems('router').find(i => i.name === 'rename')!.description).toBe('Rename this thread');
    expect(switchboardItems('router').find(i => i.name === 'model')!.argumentHint).toBe('<fable|opus|sonnet|haiku|default>');
  });
});

describe('slashQuery', () => {
  it('is the name being typed after a / at the very start, until a space', () => {
    expect(slashQuery('/')).toBe('');
    expect(slashQuery('/com')).toBe('com');
    expect(slashQuery('/superpowers:brain')).toBe('superpowers:brain');
    expect(slashQuery('/compact ')).toBeNull();
    expect(slashQuery(' /com')).toBeNull();
    expect(slashQuery('hi /com')).toBeNull();
    expect(slashQuery('/usr/bin')).toBeNull();
    expect(slashQuery('')).toBeNull();
  });
});

describe('filterSlash', () => {
  const items = slashItems('task', claude);

  it('an empty query lists everything in group order, the first row active', () => {
    const r = filterSlash(items, '');
    expect(r.sections.map(s => s.group)).toEqual(['switchboard', 'claude', 'skills']);
    expect(r.sections.flatMap(s => s.items)).toEqual(items);
    expect(r.active).toBe(0);
  });

  it('filters fuzzily on the name, groups kept in order, the best match active', () => {
    const r = filterSlash(items, 'comp');
    // compact by its name, then security-review by its description ("Complete a security review").
    expect(r.sections.map(s => [s.group, names(s.items)])[0]).toEqual(['claude', ['compact', 'security-review']]);
    expect(r.sections.flatMap(s => s.items)[r.active].name).toBe('compact');
    const brain = filterSlash(items, 'brain');
    expect(names(brain.sections.flatMap(s => s.items))).toEqual(['superpowers:brainstorming']);
  });

  it('matches descriptions too, below name matches', () => {
    const r = filterSlash(items, 'github');
    expect(names(r.sections.flatMap(s => s.items))).toEqual(['fix-issue']);
    const window = filterSlash(items, 'window');
    expect(names(window.sections.flatMap(s => s.items))).toContain('context');
    // "mod" is a name for /model and /mode, and nowhere a better match.
    const mod = filterSlash(items, 'mod');
    expect(names(mod.sections[0].items).slice(0, 2).sort()).toEqual(['mode', 'model']);
  });

  it('finds nothing for nonsense', () => {
    expect(filterSlash(items, 'zzzq').sections).toEqual([]);
  });

  it('puts the highlight on the best match even when a weaker one is in an earlier group', () => {
    const r = filterSlash(items, 'init');
    const flat = r.sections.flatMap(s => s.items);
    expect(flat[r.active].name).toBe('init');
  });
});

describe('completing and sending', () => {
  const items = slashItems('task', claude);

  it('completes /name with a space', () => {
    expect(completeSlash('compact')).toBe('/compact ');
  });

  it('Enter sends a whole command that takes no argument; otherwise it completes', () => {
    const by = (name: string) => items.find(i => i.name === name);
    expect(enterSends('/stop', by('stop'))).toBe(true);
    expect(enterSends('/context', by('context'))).toBe(true);
    expect(enterSends('/compact', by('compact'))).toBe(false);
    expect(enterSends('/sto', by('stop'))).toBe(false);
    expect(enterSends('/model', by('model'))).toBe(false);
    expect(enterSends('/stop', undefined)).toBe(false);
  });
});

describe('parseSwitchboard', () => {
  const machines = ['mac', 'pc'];
  const run = (text: string, tab: 'task' | 'router' = 'task') => parseSwitchboard(text, tab, machines);

  it("leaves anything that isn't Switchboard's to be sent as typed", () => {
    expect(run('hello')).toEqual({ kind: 'none' });
    expect(run('/compact')).toEqual({ kind: 'none' });
    expect(run('/superpowers:brainstorming idea')).toEqual({ kind: 'none' });
    expect(run('/compact', 'router')).toEqual({ kind: 'none' });
  });

  it('/model: an alias, a full name or default, case ignored', () => {
    expect(run('/model opus')).toEqual({ kind: 'run', command: { name: 'model', model: 'opus' } });
    expect(run('/MODEL Haiku')).toEqual({ kind: 'run', command: { name: 'model', model: 'haiku' } });
    expect(run('/model claude-opus-4-5')).toEqual({ kind: 'run', command: { name: 'model', model: 'claude-opus-4-5' } });
    expect(run('/model default', 'router')).toEqual({ kind: 'run', command: { name: 'model', model: null } });
    expect(run('/model gpt')).toEqual({ kind: 'error', message: 'Unknown model “gpt”. Use fable, opus, sonnet, haiku or default.' });
    expect(run('/model')).toEqual({ kind: 'error', message: 'Name a model: fable, opus, sonnet, haiku or default.' });
  });

  it('/effort: a level or default', () => {
    expect(run('/effort high')).toEqual({ kind: 'run', command: { name: 'effort', effort: 'high' } });
    expect(run('/effort default')).toEqual({ kind: 'run', command: { name: 'effort', effort: null } });
    expect(run('/effort huge').kind).toBe('error');
    expect(run('/effort').kind).toBe('error');
  });

  it('/mode and /stop: task only', () => {
    expect(run('/mode bypass')).toEqual({ kind: 'run', command: { name: 'mode', mode: 'bypass' } });
    expect(run('/mode AUTO')).toEqual({ kind: 'run', command: { name: 'mode', mode: 'auto' } });
    expect(run('/mode yolo')).toEqual({ kind: 'error', message: 'Unknown mode “yolo”. Use auto or bypass.' });
    expect(run('/mode bypass', 'router')).toEqual({ kind: 'error', message: '/mode works in a task tab.' });
    expect(run('/stop')).toEqual({ kind: 'run', command: { name: 'stop' } });
    expect(run('/stop now')).toEqual({ kind: 'error', message: '/stop takes no argument.' });
    expect(run('/stop', 'router')).toEqual({ kind: 'error', message: '/stop works in a task tab.' });
  });

  it('/new [title] and /rename <title>', () => {
    expect(run('/new')).toEqual({ kind: 'run', command: { name: 'new', title: null } });
    expect(run('/new  Release  prep ', 'router')).toEqual({ kind: 'run', command: { name: 'new', title: 'Release  prep' } });
    expect(run('/rename Fix the build')).toEqual({ kind: 'run', command: { name: 'rename', title: 'Fix the build' } });
    expect(run('/rename')).toEqual({ kind: 'error', message: 'Give the new title: /rename <title>.' });
    expect(run(`/rename ${'x'.repeat(201)}`).kind).toBe('error');
    expect(run(`/new ${'x'.repeat(201)}`).kind).toBe('error');
  });

  it('/archive and /help take no argument', () => {
    expect(run('/archive')).toEqual({ kind: 'run', command: { name: 'archive' } });
    expect(run('/help', 'router')).toEqual({ kind: 'run', command: { name: 'help' } });
    expect(run('/archive it').kind).toBe('error');
  });

  it('/pc and /mac: Router only, with an optional project', () => {
    expect(run('/pc', 'router')).toEqual({ kind: 'run', command: { name: 'machine', machine: 'pc', project: null } });
    expect(run('/mac Website', 'router')).toEqual({ kind: 'run', command: { name: 'machine', machine: 'mac', project: 'website' } });
    expect(run('/mac a b', 'router').kind).toBe('error');
    expect(run('/pc')).toEqual({ kind: 'error', message: '/pc works in the Router tab.' });
    // Without machines it is not Switchboard's.
    expect(parseSwitchboard('/pc', 'router')).toEqual({ kind: 'none' });
  });
});

describe('commandsKey', () => {
  const task = { id: 't1', machine: 'pc', project: 'demo', sessionId: null as string | null };
  it("uses the project's list before a session, then the task's with its version", () => {
    expect(commandsKey(task, 0)).toBe('project:pc/demo');
    expect(commandsKey({ ...task, sessionId: 's' }, 3)).toBe('task:t1:3');
  });
});
