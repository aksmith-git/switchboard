import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProjectName } from '@switchboard/protocol';
import { RunnerError } from '../src/errors.ts';
import { nameProjects, ProjectCatalog, resolveProject, scanRoots, slugify } from '../src/projects.ts';

function tempRoot(name: string, folders: string[]): string {
  const root = mkdtempSync(join(tmpdir(), `sb-root-${name}-`));
  for (const f of folders) mkdirSync(join(root, f));
  return root;
}

describe('slugify', () => {
  it('lower-cases and turns runs of other characters into one dash, with none at the ends', () => {
    expect(slugify('My.App - Web')).toBe('my-app-web');
    expect(slugify('Acme - Billing Integration')).toBe('acme-billing-integration');
    expect(slugify('  Odd__Name!! ')).toBe('odd-name');
    expect(slugify('Side Project')).toBe('side-project');
    expect(slugify('café')).toBe('caf');
    expect(slugify('日本')).toBe('');
  });

  it('keeps at most 64 characters, never ending in a dash, and always makes a valid project name', () => {
    const long = slugify(`${'a'.repeat(63)} b`);
    expect(long).toBe('a'.repeat(63));
    expect(slugify('x'.repeat(100))).toHaveLength(64);
    for (const f of ['My.App - Web', '1-SP', `${'a'.repeat(63)} b`, 'x'.repeat(100), '-lead']) {
      expect(ProjectName.safeParse(slugify(f)).success, f).toBe(true);
    }
  });
});

describe('nameProjects', () => {
  const found = (folder: string, tag: string) => ({ folder, path: `/${tag}/${folder}`, tag });

  it('keeps explicit names first and gives found folders their slugs', () => {
    expect(nameProjects({ switchboard: '/c/_side/Switchboard' }, [found('My.App - Web', 'd'), found('Api.Server', 'd')])).toEqual([
      { name: 'switchboard', path: '/c/_side/Switchboard', root: null },
      { name: 'my-app-web', path: '/d/My.App - Web', root: 'd' },
      { name: 'api-server', path: '/d/Api.Server', root: 'd' },
    ]);
  });

  it('resolves a clash as <slug>-<tag>, then with a number', () => {
    const names = nameProjects({}, [found('Demo', 'd'), found('demo', 'c'), found('DEMO', 'local'), found('Demo!', 'local')]).map(p => p.name);
    expect(names).toEqual(['demo', 'demo-c', 'demo-local', 'demo-local-2']);
  });

  it('lets explicit names win a clash, and skips a found folder that is an explicit project', () => {
    const list = nameProjects({ demo: '/x/other', 'my-app': '/c/My.App - Web' }, [found('Demo', 'd'), found('My.App - Web', 'c')]);
    expect(list.map(p => [p.name, p.root])).toEqual([['demo', null], ['my-app', null], ['demo-d', 'd']]);
  });

  it('compares paths with the given rule (case-insensitive on Windows)', () => {
    const insensitive = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    expect(nameProjects({ x: '/C/APP' }, [found('app', 'c')], new Map(), insensitive).map(p => p.name)).toEqual(['x']);
    expect(nameProjects({ x: '/C/APP' }, [found('app', 'c')]).map(p => p.name)).toEqual(['x', 'app']);
  });

  it('keeps clashing names within 64 characters', () => {
    const long = 'a'.repeat(70);
    const list = nameProjects({}, [found(long, 'd'), found(long.toUpperCase(), 'local'), found(`${long}!`, 'local')]);
    expect(list.map(p => p.name)).toEqual(['a'.repeat(64), `${'a'.repeat(58)}-local`, `${'a'.repeat(56)}-local-2`]);
    for (const p of list) expect(ProjectName.safeParse(p.name).success).toBe(true);
  });

  it('skips folders whose names make no slug', () => {
    expect(nameProjects({}, [found('日本', 'd')])).toEqual([]);
  });

  it('keeps a name a folder had in the previous scan', () => {
    const local = found('Demo', 'local');
    const before = nameProjects({}, [local]);
    expect(before.map(p => p.name)).toEqual(['demo']);
    // A folder in an earlier root appears later: without the previous names it would take "demo".
    const fresh = [found('demo', 'd'), local];
    expect(nameProjects({}, fresh).map(p => p.name)).toEqual(['demo', 'demo-local']);
    const previous = new Map(before.map(p => [p.path, p.name]));
    expect(nameProjects({}, fresh, previous).map(p => [p.name, p.path])).toEqual([['demo-d', '/d/demo'], ['demo', '/local/Demo']]);
  });

  it('never gives a stored name to another folder, even while its own folder is gone', () => {
    const previous = new Map([['/local/Demo', 'demo'], ['/local/Old', 'demo-d']]);
    // Neither stored folder is there now: "demo" and "demo-d" still belong to them.
    expect(nameProjects({}, [found('demo', 'd')], previous).map(p => p.name)).toEqual(['demo-d-2']);
    // An explicit project still wins a stored name; the folder that had it gets a new one.
    expect(nameProjects({ demo: '/x/explicit' }, [found('Demo', 'local')], previous).map(p => p.name)).toEqual(['demo', 'demo-local']);
  });

  it('matches stored paths with the same rule as everything else (case-insensitive on Windows)', () => {
    const previous = new Map([['C:/Local/Demo', 'demo-local']]);
    const caseless = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    expect(nameProjects({}, [{ folder: 'Demo', path: 'c:/local/demo', tag: 'local' }], previous, caseless).map(p => p.name)).toEqual(['demo-local']);
  });
});

describe('scanRoots', () => {
  it('lists direct subfolders sorted by name, skipping _ and . folders, files and missing roots', () => {
    const d = tempRoot('d', ['Zeta', 'alpha', '_private', '.git', 'Beta']);
    mkdirSync(join(d, 'alpha', 'nested'));
    writeFileSync(join(d, 'notes.txt'), 'x');
    const found = scanRoots([{ path: d, tag: 'd' }, { path: join(d, 'missing'), tag: 'm' }]);
    expect(found.map(f => [f.folder, f.tag])).toEqual([['alpha', 'd'], ['Beta', 'd'], ['Zeta', 'd']]);
    expect(found[0].path).toBe(join(d, 'alpha'));
  });

  it('follows a link to a folder (a junction on Windows)', () => {
    const d = tempRoot('links', []);
    const target = tempRoot('target', []);
    try { symlinkSync(target, join(d, 'Linked'), 'junction'); } catch { return; }
    expect(scanRoots([{ path: d, tag: 'd' }]).map(f => f.folder)).toEqual(['Linked']);
  });
});

describe('ProjectCatalog', () => {
  it('names the explicit projects and every folder under the roots, with each root tag', () => {
    const d = tempRoot('cd', ['My.App - Web', 'Shared', '_private']);
    const local = tempRoot('cl', ['Switchboard', 'Shared']);
    const explicit = tempRoot('ce', ['sb']);
    const c = new ProjectCatalog({
      projects: { switchboard: join(explicit, 'sb') },
      roots: [{ path: d, tag: 'd' }, { path: local, tag: 'local' }], platform: process.platform,
    });
    expect(c.list()).toEqual([
      { name: 'switchboard', path: join(explicit, 'sb'), root: null },
      { name: 'my-app-web', path: join(d, 'My.App - Web'), root: 'd' },
      { name: 'shared', path: join(d, 'Shared'), root: 'd' },
      { name: 'shared-local', path: join(local, 'Shared'), root: 'local' },
      { name: 'switchboard-local', path: join(local, 'Switchboard'), root: 'local' },
    ]);
    expect(c.resolve('shared-local')).toBe(realpathSync.native(join(local, 'Shared')));
  });

  it('rescans at most every 30 s', () => {
    const d = tempRoot('rescan', ['one']);
    let now = 1_000_000;
    const c = new ProjectCatalog({ projects: {}, roots: [{ path: d, tag: 'd' }], platform: process.platform, now: () => now });
    expect(c.list().map(p => p.name)).toEqual(['one']);
    mkdirSync(join(d, 'two'));
    now += 29_999;
    expect(c.list().map(p => p.name)).toEqual(['one']);
    expect(() => c.resolve('two')).toThrow(RunnerError);
    now += 1;
    expect(c.list().map(p => p.name)).toEqual(['one', 'two']);
    expect(c.resolve('two')).toBe(realpathSync.native(join(d, 'two')));
    rmSync(join(d, 'one'), { recursive: true });
    c.rescan();
    expect(Object.keys(c.paths())).toEqual(['two']);
  });

  it('keeps every folder\'s name across a runner restart, in its data folder', () => {
    const d = tempRoot('restart-d', []);
    const local = tempRoot('restart-local', ['foo']);
    const namesFile = join(mkdtempSync(join(tmpdir(), 'sb-data-')), 'project-names.json');
    const roots = [{ path: d, tag: 'd' }, { path: local, tag: 'local' }];
    const start = () => new ProjectCatalog({ projects: {}, roots, platform: process.platform, namesFile });
    const names = (c: ProjectCatalog) => c.list().map(p => [p.name, p.path]);

    const first = start();
    expect(names(first)).toEqual([['foo', join(local, 'foo')]]);
    mkdirSync(join(d, 'Foo'));
    first.rescan();
    expect(names(first)).toEqual([['foo-d', join(d, 'Foo')], ['foo', join(local, 'foo')]]);
    // A restart reads the names back: D:\Foo sorts first, but "foo" stays with the local root's foo.
    expect(names(start())).toEqual([['foo-d', join(d, 'Foo')], ['foo', join(local, 'foo')]]);
    // The local root's foo gone for a while: its name waits for it, and comes back with it.
    rmSync(join(local, 'foo'), { recursive: true });
    expect(names(start())).toEqual([['foo-d', join(d, 'Foo')]]);
    mkdirSync(join(local, 'foo'));
    expect(names(start())).toEqual([['foo-d', join(d, 'Foo')], ['foo', join(local, 'foo')]]);
  });

  it('starts afresh when the names file is missing or unreadable', () => {
    const d = tempRoot('bad-names', ['one']);
    const namesFile = join(mkdtempSync(join(tmpdir(), 'sb-data-')), 'project-names.json');
    writeFileSync(namesFile, '{ not json');
    const c = new ProjectCatalog({ projects: {}, roots: [{ path: d, tag: 'd' }], platform: process.platform, namesFile });
    expect(c.list().map(p => p.name)).toEqual(['one']);
    expect(JSON.parse(readFileSync(namesFile, 'utf8'))).toEqual({ [join(d, 'one')]: 'one' });
  });

  it('keeps the strict allowlist: only names it lists, and only folders that still exist', () => {
    const d = tempRoot('strict', ['gone']);
    let now = 0;
    const c = new ProjectCatalog({ projects: {}, roots: [{ path: d, tag: 'd' }], platform: process.platform, now: () => now });
    for (const name of ['other', '__proto__', 'constructor', '../gone', 'gone/..']) expect(() => c.resolve(name), name).toThrow(RunnerError);
    c.list();
    rmSync(join(d, 'gone'), { recursive: true });
    now += 1;
    try { c.resolve('gone'); expect.unreachable(); }
    catch (e) { expect((e as RunnerError).code).toBe('unknown_project'); }
  });
});

describe('resolveProject', () => {
  const root = mkdtempSync(join(tmpdir(), 'sb-projects-'));
  const demo = join(root, 'demo');
  mkdirSync(demo);
  const projects = { demo, missing: join(root, 'not-there') };

  it('returns the real folder of an allowed project', () => {
    expect(resolveProject(projects, 'demo')).toBe(realpathSync.native(demo));
  });

  it('refuses a name that is not configured, including object keys', () => {
    for (const name of ['other', '__proto__', 'constructor', 'toString']) {
      expect(() => resolveProject(projects, name), name).toThrow(RunnerError);
    }
  });

  it('refuses a configured folder that does not exist', () => {
    try { resolveProject(projects, 'missing'); expect.unreachable(); }
    catch (e) { expect((e as RunnerError).code).toBe('unknown_project'); }
  });
});
