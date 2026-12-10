import { describe, expect, it } from 'vitest';
import type { ProjectDetail } from '@switchboard/protocol';
import { chipText, machineProjects, parseRecents, rankProjects, shortPath, withRecent } from '../src/projects.ts';

const p = (name: string, path = `D:\\code\\${name}`, root: string | null = 'd'): ProjectDetail => ({ name, path, root });
const projects = [p('switchboard', 'C:\\code\\_work\\switchboard', 'work'), p('plum-line-app'), p('api-server'), p('demo', '/tmp/demo', null)];
const names = (r: { project: ProjectDetail }[]) => r.map(x => x.project.name);

describe('rankProjects', () => {
  it('with no query: the recent ones first (newest first), then the rest by name', () => {
    expect(names(rankProjects(projects, '', ['plum-line-app', 'gone', 'demo']))).toEqual(['plum-line-app', 'demo', 'api-server', 'switchboard']);
    expect(rankProjects(projects, '', ['demo'])[0]).toEqual({ project: projects[3], recent: true });
    expect(rankProjects(projects, '', ['demo'])[1].recent).toBe(false);
  });

  it('filters fuzzily by name, best first', () => {
    expect(names(rankProjects(projects, 'pla'))).toEqual(['plum-line-app']);
    expect(names(rankProjects(projects, 'sw'))[0]).toBe('switchboard');
    expect(rankProjects(projects, 'zzz')).toEqual([]);
  });

  it('also matches the folder, more weakly than the name, but only with the query in it as typed', () => {
    expect(names(rankProjects(projects, '_work'))).toEqual(['switchboard']);
    // "w" is in no name; scattered letters of a folder (D:\code\…) do not count.
    expect(names(rankProjects([p('ios', 'C:\\Temp\\sb-mac-whb6\\ios'), p('website')], 'w'))).toEqual(['website']);
  });

  it('a recent project wins a near tie', () => {
    const two = [p('api-one'), p('api-two')];
    expect(names(rankProjects(two, 'api'))).toEqual(['api-one', 'api-two']);
    expect(names(rankProjects(two, 'api', ['api-two']))).toEqual(['api-two', 'api-one']);
  });
});

describe('recent projects', () => {
  it('moves a project to the front of its machine, keeping at most the limit', () => {
    const r = withRecent({ pc: ['a', 'b'] }, 'pc', 'b');
    expect(r).toEqual({ pc: ['b', 'a'] });
    expect(withRecent(r, 'mac', 'ios')).toEqual({ pc: ['b', 'a'], mac: ['ios'] });
    expect(withRecent({ pc: ['a', 'b', 'c'] }, 'pc', 'd', 3)).toEqual({ pc: ['d', 'a', 'b'] });
  });

  it('is the same object when the project is already first', () => {
    const r = { pc: ['a'] };
    expect(withRecent(r, 'pc', 'a')).toBe(r);
  });

  it('reads only lists of names from storage', () => {
    expect(parseRecents({ pc: ['a', 3, 'b'], mac: 'x', win: [] })).toEqual({ pc: ['a', 'b'] });
    expect(parseRecents(null)).toEqual({});
    expect(parseRecents([1])).toEqual({});
  });
});

describe('the picker bits', () => {
  it("lists a machine's projects with their folders, or the bare names from an older runner", () => {
    expect(machineProjects({ projects: ['demo'], projectDetails: [p('demo')] })).toEqual([p('demo')]);
    expect(machineProjects({ projects: ['demo'], projectDetails: [] })).toEqual([{ name: 'demo', path: '', root: null }]);
    expect(machineProjects(undefined)).toEqual([]);
  });

  it('writes the chip as "@pc · project"', () => {
    expect(chipText('pc', 'plum-line-app')).toBe('@pc · plum-line-app');
    expect(chipText('mac', null)).toBe('@mac');
  });

  it('shortens long folders from the left', () => {
    expect(shortPath('/short')).toBe('/short');
    const long = 'C:\\code\\_work\\Some very long folder name\\and another one';
    expect(shortPath(long, 20)).toHaveLength(20);
    expect(shortPath(long, 20).startsWith('…')).toBe(true);
    expect(shortPath(long, 20).endsWith('another one')).toBe(true);
  });
});
