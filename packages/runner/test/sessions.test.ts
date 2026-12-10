import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createSessionStore, encodeProjectDir, findSessionDirs, readSessionMessages, summarizeSession,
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
    expect(summarizeSession({ head: text, tail: '' })).toEqual({ title: 'Fix invoice test', lastPrompt: 'now run it' });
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
  it('lists the project’s sessions newest first and reads one', () => {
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
    const list = store.list('demo');
    expect(list.map(s => s.title)).toEqual(['newer one', 'Older']);
    expect(list[0].sessionId).toBe('22222222-2222-4222-8222-222222222222');
    expect(store.read('demo', '22222222-2222-4222-8222-222222222222', 10).map(m => m.text)).toEqual(['newer one', 'hi']);
    expect(() => store.read('demo', '33333333-3333-4333-8333-333333333333', 10)).toThrow(expect.objectContaining({ code: 'unknown_session' }));
    expect(() => store.list('other')).toThrow(expect.objectContaining({ code: 'unknown_project' }));
  });
});
