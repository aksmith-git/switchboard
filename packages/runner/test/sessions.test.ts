import { mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createSessionStore, encodeProjectDir, findSessionDirs, readSessionMessages, sessionFolders, summarizeSession,
} from '../src/sessions.ts';

const line = (o: object) => JSON.stringify(o);
const user = (text: string, extra: object = {}) =>
  line({ type: 'user', isSidechain: false, message: { role: 'user', content: [{ type: 'text', text }] }, timestamp: '2026-12-08T01:00:00Z', ...extra });
const assistant = (text: string) =>
  line({ type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text }] }, timestamp: '2026-12-08T01:00:05Z' });

describe('encodeProjectDir', () => {
  it('replaces every character that is not a letter or digit with a dash', () => {
    expect(encodeProjectDir('C:\\code\\_side\\Scratch')).toBe('C--code--side-Scratch');
    expect(encodeProjectDir('/Users/user/code/ios-app')).toBe('-Users-user-code-ios-app');
  });
});

describe('findSessionDirs', () => {
  it('matches case-insensitively on Windows only', () => {
    const projects = mkdtempSync(join(tmpdir(), 'sb-cp-'));
    mkdirSync(join(projects, 'c--Work-demo'));
    expect(findSessionDirs(projects, ['C:\\Work\\demo'], 'win32')).toEqual([join(projects, 'c--Work-demo')]);
    expect(findSessionDirs(projects, ['C:\\Work\\demo'], 'darwin')).toEqual([]);
    expect(findSessionDirs(join(projects, 'missing'), ['C:\\Work\\demo'], 'win32')).toEqual([]);
  });
});

describe('summarizeSession', () => {
  it('prefers the newest AI title, else the first real prompt', () => {
    const text = [
      user('<command-name>/clear</command-name>'),
      user('ignored meta', { isMeta: true }),
      user('Fix the failing invoice test please'),
      line({ type: 'ai-title', aiTitle: 'Old title' }),
      line({ type: 'ai-title', aiTitle: 'Fix invoice test' }),
      line({ type: 'last-prompt', lastPrompt: 'now run it' }),
    ].join('\n');
    expect(summarizeSession({ head: text, tail: '' })).toEqual({ title: 'Fix invoice test', lastPrompt: 'now run it', origin: null });
    expect(summarizeSession({ head: user('Fix the failing invoice test please'), tail: '' }).title).toBe('Fix the failing invoice test please');
    expect(summarizeSession({ head: '', tail: '' }).title).toBe('(untitled)');
  });

  it('skips lines cut in half at the edge of a chunk', () => {
    expect(summarizeSession({ head: user('Real prompt') + '\n{"type":"ai-ti', tail: 'tle":"x"}' }).title).toBe('Real prompt');
  });
});

describe('readSessionMessages', () => {
  it('returns user and assistant text, skipping meta, sidechains and tool results, newest last', () => {
    const text = [
      user('first'),
      assistant('answer one'),
      line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'x' }] } }),
      user('side', { isSidechain: true }),
      user('second'),
      assistant('answer two'),
    ].join('\n');
    expect(readSessionMessages(text, 50).map(m => `${m.role}:${m.text}`)).toEqual(['user:first', 'assistant:answer one', 'user:second', 'assistant:answer two']);
    expect(readSessionMessages(text, 2).map(m => m.text)).toEqual(['second', 'answer two']);
  });
});

describe('createSessionStore', () => {
  it('lists the project’s sessions newest first and reads one', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sb-ss-'));
    const projectDir = join(root, 'demo');
    mkdirSync(projectDir);
    const projectsDir = join(root, 'projects');
    const dir = join(projectsDir, encodeProjectDir(projectDir));
    mkdirSync(join(dir, '11111111-1111-4111-8111-111111111111'), { recursive: true }); // a session's sub-folder: ignored
    writeFileSync(join(dir, '11111111-1111-4111-8111-111111111111.jsonl'), [user('older one'), line({ type: 'ai-title', aiTitle: 'Older' })].join('\n'));
    writeFileSync(join(dir, '22222222-2222-4222-8222-222222222222.jsonl'), [user('newer one'), assistant('hi')].join('\n'));
    utimesSync(join(dir, '11111111-1111-4111-8111-111111111111.jsonl'), new Date('2026-12-01'), new Date('2026-12-01'));

    const store = createSessionStore({ projectsDir, projects: { demo: projectDir }, platform: process.platform });
    const list = await store.list('demo');
    expect(list.map(s => s.title)).toEqual(['newer one', 'Older']);
    expect(list[0].sessionId).toBe('22222222-2222-4222-8222-222222222222');
    expect(list[0].agent).toBe('claude');
    expect((await store.read('demo', '22222222-2222-4222-8222-222222222222', 10)).map(m => m.text)).toEqual(['newer one', 'hi']);
    await expect(store.read('demo', '33333333-3333-4333-8333-333333333333', 10)).rejects.toMatchObject({ code: 'unknown_session' });
    await expect(store.list('other')).rejects.toMatchObject({ code: 'unknown_project' });
    // No Codex folder given: asking for Codex sessions finds none, and reading one is unknown.
    expect(await store.list('demo', { agents: ['codex'] })).toEqual([]);
    await expect(store.read('demo', '22222222-2222-4222-8222-222222222222', 10, 'codex')).rejects.toMatchObject({ code: 'unknown_session' });
  });

  it('tells VS Code, the CLI and the SDK apart by the entrypoint, and honours the limit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sb-ss-'));
    const projectDir = join(root, 'demo');
    mkdirSync(projectDir);
    const projectsDir = join(root, 'projects');
    const dir = join(projectsDir, encodeProjectDir(projectDir));
    mkdirSync(dir, { recursive: true });
    const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'];
    ['claude-vscode', 'cli', 'sdk-cli', 'something-new'].forEach((entrypoint, i) => {
      writeFileSync(join(dir, `${ids[i]}.jsonl`), user(`prompt ${i}`, { entrypoint }));
      utimesSync(join(dir, `${ids[i]}.jsonl`), new Date(Date.UTC(2026, 11, 1 + i)), new Date(Date.UTC(2026, 11, 1 + i)));
    });
    const store = createSessionStore({ projectsDir, projects: { demo: projectDir }, platform: process.platform });
    const list = await store.list('demo', { limit: 3 });
    expect(list.map(s => [s.title, s.origin])).toEqual([['prompt 3', null], ['prompt 2', 'sdk'], ['prompt 1', 'cli']]);
    expect((await store.list('demo')).at(-1)?.origin).toBe('vscode');
  });

  it('reads a large session with malformed and oversized lines, keeping only the last messages', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sb-ss-'));
    const projectDir = join(root, 'demo');
    mkdirSync(projectDir);
    const projectsDir = join(root, 'projects');
    const dir = join(projectsDir, encodeProjectDir(projectDir));
    mkdirSync(dir, { recursive: true });
    const lines: string[] = ['not json at all', 'null', '42', '{"type":"user","message":'];
    for (let i = 0; i < 3000; i++) lines.push(user(`question ${i}`), assistant(`answer ${i} ` + 'x'.repeat(500)));
    lines.push(user('y'.repeat(30_000)));
    const file = join(dir, '11111111-1111-4111-8111-111111111111.jsonl');
    writeFileSync(file, lines.join('\n'));
    const before = readFileSync(file);
    const store = createSessionStore({ projectsDir, projects: { demo: projectDir }, platform: process.platform });
    const msgs = await store.read('demo', '11111111-1111-4111-8111-111111111111', 3);
    expect(msgs.map(m => m.text.slice(0, 12))).toEqual(['question 299', 'answer 2999 ', 'yyyyyyyyyyyy']);
    expect(msgs[2].text).toContain('more characters not shown');
    expect(msgs[2].text.length).toBeLessThan(21_000);
    expect(readFileSync(file).equals(before)).toBe(true);
  });
});

describe('sessionFolders', () => {
  it('finds each folder from the cwd its newest sessions record, newest first, leaving out missing folders and mismatches', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sb-sf-'));
    const projects = join(root, 'projects');
    const app = join(root, 'my app');
    const lib = join(root, 'lib');
    mkdirSync(app);
    mkdirSync(lib);
    const put = (folder: string, dirName: string, id: string, cwd: string | null, daysAgo: number) => {
      mkdirSync(join(projects, dirName), { recursive: true });
      const file = join(projects, dirName, `${id}.jsonl`);
      writeFileSync(file, (cwd === null ? '' : line({ type: 'user', cwd, message: { content: 'hi' } })) + '\n');
      const t = new Date(Date.now() - daysAgo * 86_400_000);
      utimesSync(file, t, t);
    };
    put(app, encodeProjectDir(app), 'a', app, 3);
    put(app, encodeProjectDir(app), 'b', null, 1);
    put(lib, encodeProjectDir(lib), 'c', lib, 2);
    put(lib, 'some-other-name', 'd', lib, 0);
    put(join(root, 'gone'), encodeProjectDir(join(root, 'gone')), 'e', join(root, 'gone'), 0);
    mkdirSync(join(projects, 'empty'));
    const found = await sessionFolders(projects, process.platform);
    expect(found.map(f => [f.folder, f.sessions])).toEqual([[app, 2], [lib, 1]]);
    expect(Date.parse(found[0].lastActivity)).toBeGreaterThan(Date.now() - 2 * 86_400_000);
    expect(await sessionFolders(join(root, 'missing'), process.platform)).toEqual([]);
  });

  it('matches the folder name in any case on Windows only', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sb-sfw-'));
    const projects = join(root, 'projects');
    mkdirSync(join(projects, 'c--work-demo'), { recursive: true });
    writeFileSync(join(projects, 'c--work-demo', 'a.jsonl'), line({ type: 'user', cwd: root }) + '\n');
    // The recorded cwd must encode to the folder's name: on Windows in any case.
    const name = encodeProjectDir(root);
    mkdirSync(join(projects, name.toUpperCase() === name ? name.toLowerCase() : name.toUpperCase()));
    writeFileSync(join(projects, name.toUpperCase() === name ? name.toLowerCase() : name.toUpperCase(), 'b.jsonl'), line({ type: 'user', cwd: root }) + '\n');
    expect((await sessionFolders(projects, 'win32')).map(f => f.folder)).toEqual([root]);
    expect((await sessionFolders(projects, 'linux')).map(f => f.folder)).toEqual([]);
  });
});
