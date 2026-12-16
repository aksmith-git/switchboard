import { describe, expect, it } from 'vitest';
import { commandItems, flatItems, paletteSections, parsePaletteQuery, type PaletteItem } from '../src/palette.ts';

const thread = (label: string): PaletteItem => ({ id: `thread:${label}`, group: 'thread', label });
const task = (label: string, detail = 'Some thread'): PaletteItem => ({ id: `task:${label}`, group: 'task', label, detail });
const project = (machine: string, name: string): PaletteItem =>
  ({ id: `project:${machine}/${name}`, group: 'project', label: `New task on ${machine} in ${name}…`, keywords: `${name} ${machine}` });

const commands = commandItems({ thread: true, tab: 'router' });
const items = [thread('Release checklist'), thread('Deploy check'), thread('Settings polish'), task('Run the test suite'),
  task('Fix the settings page'), project('pc', 'demo'), project('pc', 'plum-line-app'), project('mac', 'ios'), ...commands];
const shape = (raw: string) => paletteSections(items, raw).map(s => [s.group, s.items.map(i => i.label)]);

describe('parsePaletteQuery', () => {
  it('a leading ">" means commands only', () => {
    expect(parsePaletteQuery('> theme')).toEqual({ commandsOnly: true, text: 'theme' });
    expect(parsePaletteQuery('  >')).toEqual({ commandsOnly: true, text: '' });
    expect(parsePaletteQuery(' release ')).toEqual({ commandsOnly: false, text: 'release' });
    expect(parsePaletteQuery('a > b').commandsOnly).toBe(false);
  });
});

describe('paletteSections', () => {
  it('with an empty query shows the threads in their order, then every command; no tasks or projects', () => {
    const s = paletteSections(items, '');
    expect(s.map(x => x.group)).toEqual(['thread', 'command']);
    expect(s[0].items.map(i => i.label)).toEqual(['Release checklist', 'Deploy check', 'Settings polish']);
    expect(s[1].items).toEqual(commands);
  });

  it('">" keeps only the commands, filtered by what follows', () => {
    expect(shape('>')).toEqual([['command', commands.map(c => c.label)]]);
    expect(shape('>theme')[0][1][0]).toBe('Toggle theme');
    expect(shape('>theme').map(s => s[0])).toEqual(['command']);
    expect(shape('> settings')).toEqual([['command', ['Open settings']]]);
  });

  it('matches every group, the group with the best match first', () => {
    const s = shape('settings');
    // A title that starts with the query beats one with it later on.
    expect(s[0]).toEqual(['thread', ['Settings polish']]);
    expect(s.find(x => x[0] === 'command')![1]).toEqual(['Open settings']);
    expect(s.find(x => x[0] === 'task')![1]).toEqual(['Fix the settings page']);
    expect(shape('open set')[0]).toEqual(['command', ['Open settings']]);
  });

  it("finds projects by their name and machine, and commands by their keywords", () => {
    expect(shape('plum')).toEqual([['project', ['New task on pc in plum-line-app…']]]);
    expect(shape('ios')[0]).toEqual(['project', ['New task on mac in ios…']]);
    expect(shape('dark')).toEqual([['command', ['Toggle theme']]]);
  });

  it('ranks within a group best first, ties in the given order', () => {
    expect(shape('check')).toEqual([['thread', ['Deploy check', 'Release checklist']]]);
  });

  it('keeps each group to its limit', () => {
    const many = Array.from({ length: 20 }, (_, i) => thread(`Thread ${i}`));
    expect(paletteSections(many, 'thread')[0].items).toHaveLength(8);
    expect(paletteSections(many, '', { thread: 3, task: 1, project: 1, command: 1 })[0].items).toHaveLength(3);
  });

  it("a project's own item beats a task in it, as the palette words their keywords", () => {
    // CommandPalette: a task's keywords are "<machine> <project>", a project's "<project> <machine>".
    const inProject: PaletteItem = { id: 'task:x', group: 'task', label: 'hello project', keywords: 'mac website' };
    expect(paletteSections([inProject, project('mac', 'website')], 'website').map(s => s.group)).toEqual(['project', 'task']);
  });

  it('nothing matches: no sections', () => {
    expect(paletteSections(items, 'qqqqq')).toEqual([]);
  });

  it('flattens the sections for the arrow keys', () => {
    const s = paletteSections(items, '>');
    expect(flatItems(s)).toEqual(commands);
  });
});

describe('commandItems', () => {
  it('offers the thread commands only with a thread open, and Model / Effort for the open tab', () => {
    const bulk = ['Archive all finished threads', 'Archive all threads…', 'Unarchive all threads', 'Delete all archived threads…', 'Delete all threads…'];
    const home = commandItems({ thread: false, tab: null }).map(c => c.label);
    expect(home).toEqual(['New thread', 'Go home', 'Open settings', 'Toggle theme', 'Open usage', 'Open sessions', 'Import chats', ...bulk]);
    const inThread = commandItems({ thread: true, tab: 'task' });
    expect(inThread.map(c => c.label)).toEqual(['New thread', 'Go home', 'Open settings', 'Toggle theme', 'Archive this thread',
      'Rename this thread', 'Export this thread as markdown', 'Model ▸', 'Effort ▸', 'Open usage', 'Open sessions', 'Import chats', ...bulk]);
    expect(inThread.find(c => c.label === 'Model ▸')!.detail).toBe('this task');
    expect(commands.find(c => c.label === 'Effort ▸')!.detail).toBe('new tasks in this thread');
  });

  it('gives each command a unique id', () => {
    const ids = commandItems({ thread: true, tab: 'task' }).map(c => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
