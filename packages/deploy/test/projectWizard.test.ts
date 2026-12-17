import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { encodeProjectDir } from '../../runner/src/sessions.ts';
import { breadth, parseNumbers, planChanges, runProjectWizard, saveRunnerConfig, within, type WizardOptions } from '../src/projectWizard.ts';

const folders: string[] = [];
afterEach(() => { for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true }); });

describe('breadth', () => {
  const mac = { home: '/Users/sam', platform: 'darwin' as const, dataDir: '/Users/sam/.switchboard' };
  const win = { home: 'C:\\Users\\sam', platform: 'win32' as const, dataDir: 'C:\\Users\\sam\\.switchboard' };
  it('flags disks, the home folder, what holds it, and settings, key and system folders', () => {
    expect(breadth('/', mac)).toBe('disk');
    expect(breadth('/Users/sam', mac)).toBe('home');
    expect(breadth('/Users/sam/', mac)).toBe('home');
    expect(breadth('/Users', mac)).toBe('holds-home');
    expect(breadth('/Users/sam/.ssh', mac)).toBe('sensitive');
    expect(breadth('/Users/sam/.claude/projects', mac)).toBe('sensitive');
    expect(breadth('/Users/sam/Library/Mobile Documents', mac)).toBe('sensitive');
    expect(breadth('/etc', mac)).toBe('sensitive');
    expect(breadth('/private/var/folders/x', mac)).toBe('sensitive');
    expect(breadth('/tmp/scratch', { ...mac, platform: 'linux' })).toBe('sensitive');
    expect(breadth('/Users/sam/code', mac)).toBeNull();
    expect(breadth('/Users/sam/code/.hidden-in-project', mac)).toBeNull();
    expect(breadth('/Volumes/Work/site', mac)).toBeNull();
  });
  it('reads Windows paths: drives, any case, AppData and system folders', () => {
    expect(breadth('C:\\', win)).toBe('disk');
    expect(breadth('D:\\', win)).toBe('disk');
    expect(breadth('\\\\server\\share\\', win)).toBe('disk');
    expect(breadth('c:\\users\\SAM', win)).toBe('home');
    expect(breadth('C:\\Users', win)).toBe('holds-home');
    expect(breadth('C:\\Users\\sam\\AppData\\Local\\Temp\\x', win)).toBe('sensitive');
    expect(breadth('C:\\Users\\sam\\.switchboard\\routers', win)).toBe('sensitive');
    expect(breadth('C:\\Windows\\System32', win)).toBe('sensitive');
    expect(breadth('D:\\Program Files\\x', win)).toBe('sensitive');
    expect(breadth('C:\\Users\\sam\\source\\repos\\app', win)).toBeNull();
    expect(breadth('D:\\work\\app', win)).toBeNull();
  });
  it('within compares Windows paths in any case, POSIX paths exactly', () => {
    expect(within('C:\\Code\\App', 'c:\\code', 'win32')).toBe(true);
    expect(within('/Code/App', '/code', 'linux')).toBe(false);
    expect(within('/code-old', '/code', 'linux')).toBe(false);
  });
});

describe('parseNumbers', () => {
  it('takes numbers, ranges, "all" and nothing', () => {
    expect(parseNumbers('', 3)).toEqual([]);
    expect(parseNumbers(' none ', 3)).toEqual([]);
    expect(parseNumbers('3 1,2', 3)).toEqual([0, 1, 2]);
    expect(parseNumbers('2-3 2', 4)).toEqual([1, 2]);
    expect(parseNumbers('ALL', 2)).toEqual([0, 1]);
  });
  it('refuses anything else', () => {
    for (const bad of ['0', '4', 'x', '3-1', '1-9', '-1']) expect(() => parseNumbers(bad, 3)).toThrow(/not a number from the list/);
  });
});

describe('planChanges', () => {
  const raw = {
    machine: 'box', listen: ['127.0.0.1:7710'], token: 'x'.repeat(40), allowedCaller: 'hub',
    projects: { shop: 'C:\\Work\\shop' }, projectRoots: [{ path: 'C:\\Code', tag: 'code' }], lockPort: 7720,
  };
  const scan = (roots: Array<{ path: string; tag: string }>) => roots.flatMap(r => (({
    'C:\\Code': ['blog', 'shop'], 'D:\\Clients': ['acme', 'blog'],
  } as Record<string, string[]>)[r.path] ?? []).map(folder => ({ folder, path: `${r.path}\\${folder}`, tag: r.tag })));
  const o = { platform: 'win32' as const, scan };

  it('adds new projects and roots, keeps everything else, and names them so nothing clashes or is renamed', () => {
    const plan = planChanges(raw, [
      { kind: 'project', path: 'C:\\Other\\Shop' },
      { kind: 'root', path: 'D:\\Clients' },
      { kind: 'project', path: 'D:\\Clients\\acme' },
      { kind: 'project', path: 'c:\\work\\SHOP' },
      { kind: 'root', path: 'c:\\code' },
      { kind: 'project', path: 'C:\\code\\blog' },
    ], o);
    expect(plan.projects).toEqual([{ name: 'shop-2', path: 'C:\\Other\\Shop' }]);
    expect(plan.roots).toEqual([{ path: 'D:\\Clients', tag: 'clients' }]);
    expect(plan.skipped.map(s => s.why)).toEqual([
      'already a project root', 'in the new project root D:\\Clients', 'already the project shop', 'already the project blog',
    ]);
    expect(plan.added.map(x => x.name)).toEqual(['shop-2', 'acme', 'blog-clients']);
    expect(plan.renamed).toEqual([]);
    expect(plan.config).toMatchObject({ lockPort: 7720, allowedCaller: 'hub', token: 'x'.repeat(40) });
    expect(plan.config.projects).toEqual({ shop: 'C:\\Work\\shop', 'shop-2': 'C:\\Other\\Shop' });
    expect(plan.config.projectRoots).toEqual([{ path: 'C:\\Code', tag: 'code' }, { path: 'D:\\Clients', tag: 'clients' }]);
  });

  it('gives a new root a free tag and a new project a name the runner kept for another folder', () => {
    const plan = planChanges(raw, [{ kind: 'root', path: 'E:\\code' }, { kind: 'project', path: 'E:\\x\\old' }],
      { ...o, previous: new Map([['C:\\Gone\\old', 'old']]) });
    expect(plan.roots).toEqual([{ path: 'E:\\code', tag: 'code-2' }]);
    expect(plan.projects).toEqual([{ name: 'old-2', path: 'E:\\x\\old' }]);
  });

  it('adds nothing for nothing', () => {
    const plan = planChanges(raw, [], o);
    expect(plan.projects).toEqual([]);
    expect(plan.roots).toEqual([]);
    expect(plan.added).toEqual([]);
  });
});

// The conversation, in temporary folders: a made-up home with Claude Code sessions and folders of code.
function setUp() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'sb-wizard-')));
  folders.push(root);
  const home = join(root, 'home');
  const make = (...parts: string[]) => { const p = join(home, ...parts); mkdirSync(p, { recursive: true }); return p; };
  const claude = make('.claude', 'projects');
  const session = (folder: string, id: string, daysAgo: number) => {
    const dir = join(claude, encodeProjectDir(folder));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${id}.jsonl`);
    writeFileSync(file, JSON.stringify({ type: 'user', cwd: folder, message: { content: 'hello' } }) + '\n');
    const t = new Date(Date.now() - daysAgo * 86_400_000);
    utimesSync(file, t, t);
  };
  const shop = make('code', 'shop');
  const blog = make('code', 'blog');
  make('code', 'notes');
  const side = make('side', 'game');
  make('Development', 'tool');
  const keys = make('.ssh');
  session(shop, 'a', 1);
  session(shop, 'b', 3);
  session(blog, 'c', 20);
  session(side, 'd', 2);
  session(home, 'e', 5);
  session(keys, 'f', 6);
  session(join(home, 'deleted'), 'g', 1);
  const data = make('.switchboard');
  const configFile = join(data, 'runner.json');
  const first = make('switchboard-projects', 'demo');
  writeFileSync(configFile, JSON.stringify({
    machine: 'box', listen: ['127.0.0.1:7710'], token: 'x'.repeat(40), allowedCaller: 'local', allowLocalhost: true,
    projects: {}, projectRoots: [{ path: join(home, 'switchboard-projects'), tag: 'switchboard-proj' }], dataDir: data, lockPort: 7799,
  }, null, 2) + '\n', { mode: 0o600 });
  return { root, home, configFile, data, shop, blog, side, keys, first };
}

function wizard(s: ReturnType<typeof setUp>, answers: Array<string | null>, running = false) {
  const out: string[] = [];
  const asked: string[] = [];
  const o: WizardOptions = {
    configFile: s.configFile, home: s.home, platform: process.platform, claudeProjectsDir: join(s.home, '.claude', 'projects'),
    dataDir: s.data, cwd: s.home, runnerRunning: async () => running,
    print: line => out.push(line),
    ask: async q => {
      asked.push(q);
      if (answers.length === 0) throw new Error(`no answer for: ${q}\n${out.join('\n')}`);
      return answers.shift()!;
    },
  };
  return { run: () => runProjectWizard(o), out, asked, text: () => out.join('\n') };
}

const hash = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');
const backups = (dir: string) => readdirSync(dir).filter(f => f.startsWith('runner.json.'));

describe('the project wizard', () => {
  it('lists session folders and places for code, shows the changes and saves only after a yes', async () => {
    const s = setUp();
    const w = wizard(s, ['1 2', '', '', 'y']);
    const result = await w.run();
    const text = w.text();
    expect(result, text).toBe('saved');
    // Newest first, with counts; the home folder carries a warning, settings and missing folders are not offered.
    const list = w.out.filter(l => /^ {3}\s?\d+\. /.test(l));
    expect(list[0]).toMatch(/1\. ~.code.shop {2}\(2 sessions, last yesterday\)/);
    expect(list[1]).toMatch(/2\. ~.side.game {2}\(1 session, last 2 days ago\)/);
    expect(list[2]).toMatch(/3\. .*home {2}\(1 session, last 5 days ago\) {2}WARNING: your home folder/);
    expect(list[3]).toMatch(/4\. ~.code.blog/);
    expect(text).not.toMatch(/\.ssh/);
    expect(text).not.toMatch(/deleted/);
    expect(text).toMatch(/1 settings, system or temporary folder not offered/);
    // Places for code: ~/code (2 of its 3 folders have sessions) and ~/Development; never the existing root.
    expect(text).toMatch(/1\. ~.code {2}\(3 folders, 2 with Claude Code sessions\)/);
    expect(text).toMatch(/2\. ~.Development {2}\(1 folder\)/);
    expect(text).toMatch(/\+ project shop: .*shop/);
    expect(text).toMatch(/\+ project game: .*game/);
    expect(text).toMatch(/Projects after: 3 \(now 1\)/);
    expect(text).toMatch(/not running here/);
    const saved = JSON.parse(readFileSync(s.configFile, 'utf8')) as Record<string, unknown>;
    expect(saved.projects).toEqual({ shop: s.shop, game: s.side });
    expect(saved).toMatchObject({ token: 'x'.repeat(40), lockPort: 7799, allowLocalhost: true, dataDir: s.data });
    expect(backups(s.data)).toEqual(['runner.json.bak']);
    if (process.platform !== 'win32') expect(statSync(s.configFile).mode & 0o777).toBe(0o600);
  });

  it('run again offers only what is new, adds no duplicates, and with nothing new changes nothing', async () => {
    const s = setUp();
    expect(await wizard(s, ['1', '', '', 'y']).run()).toBe('saved');
    const before = hash(s.configFile);
    const again = wizard(s, ['', '', s.shop, 'p', '']);
    expect(await again.run()).toBe('unchanged');
    const text = again.text();
    expect(text).toMatch(/Now: 2 projects/);
    expect(text).toMatch(/\(1 more is a project already\)/);
    expect(text).not.toMatch(/\d\. ~.code.shop/);
    expect(text).toMatch(/Left out .*shop: already the project shop/);
    expect(text).toMatch(/runner.json is unchanged/);
    expect(hash(s.configFile)).toBe(before);
    expect(backups(s.data)).toEqual(['runner.json.bak']);
  });

  it('cancelling at any question, or answering no, changes nothing', async () => {
    for (const answers of [[null], ['1', null], ['1', '1', '', null], ['1', '1', '', 'n'], ['1', '1', '', '']]) {
      const s = setUp();
      const before = hash(s.configFile);
      const w = wizard(s, answers);
      expect(await w.run()).toBe('cancelled');
      expect(w.text()).toMatch(/nothing was changed/);
      expect(hash(s.configFile)).toBe(before);
      expect(backups(s.data)).toEqual([]);
    }
  });

  it('asks for a typed "yes" before adding the home folder, and refuses settings folders', async () => {
    const s = setUp();
    const w = wizard(s, ['3', '', '', s.keys, '~/side', 'r', '']);
    expect(await w.run()).toBe('unchanged');
    expect(w.text()).toMatch(/WARNING: .* is your whole home folder/);
    expect(w.text()).toMatch(/Not added: .*\.ssh is a folder for settings, keys/);
    expect(w.text()).toMatch(/Left out .*side: already a project root|Nothing to add/);
  });

  it('adds a typed folder as a root, warns about a broad one, and says to restart a running runner', async () => {
    const s = setUp();
    const w = wizard(s, ['3', 'yes', '', '~/side', 'x', 'r', '', 'y'], true);
    expect(await w.run(), w.text()).toBe('saved');
    const saved = JSON.parse(readFileSync(s.configFile, 'utf8')) as { projects: Record<string, string>; projectRoots: unknown[] };
    expect(saved.projects).toEqual({ home: s.home });
    expect(saved.projectRoots).toEqual([{ path: join(s.home, 'switchboard-projects'), tag: 'switchboard-proj' }, { path: join(s.home, 'side'), tag: 'side' }]);
    expect(w.text()).toMatch(/\+ project root .*side \(tag side\): 1 project now: game/);
    expect(w.text()).toMatch(/is running .* restart it/);
  });

  it('saves nothing when runner.json changed meanwhile', () => {
    const s = setUp();
    const text = readFileSync(s.configFile, 'utf8');
    writeFileSync(s.configFile, text.replace('7799', '7798'));
    expect(() => saveRunnerConfig(s.configFile, text, JSON.parse(text) as Record<string, unknown>, process.platform)).toThrow(/changed while the wizard ran/);
    expect(backups(s.data)).toEqual([]);
    expect(readFileSync(s.configFile, 'utf8')).toContain('7798');
  });
});
