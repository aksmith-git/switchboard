import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { codexRollout } from '../../coordinator/test/runners.ts';
import { codexMessage, codexOrigin, inFolder, parseCodexMeta, readCodexMessages } from '../src/codexSessions.ts';
import { createSessionStore } from '../src/sessions.ts';

// Made-up Codex sessions only (the shape of a real rollout file, none of its content).

const A = '0199a000-0000-7000-8000-00000000000a';
const B = '0199a000-0000-7000-8000-00000000000b';
const C = '0199a000-0000-7000-8000-00000000000c';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'sb-codex-'));
  const home = join(root, 'codex');
  const demo = join(root, 'demo');
  const other = join(root, 'other');
  mkdirSync(join(demo, 'sub'), { recursive: true });
  mkdirSync(other);
  const write = (id: string, cwd: string, messages: string[], day: number, originator?: string) => {
    const at = new Date(Date.UTC(2026, 11, day, 9));
    const dir = join(home, 'sessions', '2026', '12', String(day).padStart(2, '0'));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `rollout-2026-12-${String(day).padStart(2, '0')}T09-00-00-${id}.jsonl`);
    writeFileSync(file, codexRollout(cwd, id, messages, at, originator));
    utimesSync(file, at, at);
    return file;
  };
  const store = createSessionStore({ projectsDir: join(root, 'claude'), projects: { demo, other }, platform: process.platform, codexHome: home });
  return { root, home, demo, other, write, store };
}

describe('Codex session lines', () => {
  it('reads the meta line and tells where the session was made', () => {
    const meta = parseCodexMeta(codexRollout('/work/demo', A, []).split('\n')[0]);
    expect(meta).toEqual({ id: A, cwd: '/work/demo', origin: 'cli' });
    expect(parseCodexMeta('{"type":"response_item","payload":{}}')).toBeNull();
    expect(parseCodexMeta('garbage')).toBeNull();
    expect(codexOrigin('codex_vscode', 'vscode')).toBe('vscode');
    expect(codexOrigin('Codex Desktop', 'vscode')).toBe('app');
    expect(codexOrigin('codex_exec', 'exec')).toBe('sdk');
    expect(codexOrigin(undefined, undefined)).toBeNull();
  });

  it('keeps what the user typed and the replies, not Codex’s own context, tools or reasoning', () => {
    const text = [
      codexRollout('/work/demo', A, ['Add a dark mode', 'Done: added a toggle.']),
      JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions for /work/demo\n\nbe nice' }] } }),
      JSON.stringify({ type: 'response_item', payload: { type: 'reasoning', summary: [], encrypted_content: 'zzz' } }),
      JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'shell', input: 'ls' } }),
      '{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_te',
    ].join('\n');
    expect(readCodexMessages(text, 50).map(m => `${m.role}:${m.text}`)).toEqual(['user:Add a dark mode', 'assistant:Done: added a toggle.']);
  });

  it('falls back to the event messages of older versions', () => {
    const ev = (type: string, message: string) => JSON.stringify({ timestamp: '2026-01-01T00:00:00Z', type: 'event_msg', payload: { type, message } });
    const text = [ev('user_message', 'Old style question'), ev('agent_message', 'Old style answer')].join('\n');
    expect(readCodexMessages(text, 50).map(m => m.role)).toEqual(['user', 'assistant']);
    expect(codexMessage(ev('user_message', '<environment_context/>'))).toBeNull();
  });

  it('matches the project folder and folders inside it, not siblings', () => {
    expect(inFolder('/work/demo', ['/work/demo'], 'darwin')).toBe(true);
    expect(inFolder('/work/demo/sub/', ['/work/demo'], 'darwin')).toBe(true);
    expect(inFolder('/work/demo-2', ['/work/demo'], 'darwin')).toBe(false);
    expect(inFolder('/work', ['/work/demo'], 'darwin')).toBe(false);
    expect(inFolder('c:/Work/Demo/x', ['C:\\work\\demo'], 'win32')).toBe(true);
  });
});

describe('Codex sessions in the session store', () => {
  it('lists a project’s Codex sessions newest first, titled from the index, else the first prompt', async () => {
    const { home, demo, other, write, store } = setup();
    write(A, demo, ['Make the build faster', 'Cached the deps.', 'Thanks, now the tests', 'Fixed.'], 1);
    write(B, join(demo, 'sub'), ['Rename the module'], 3, 'codex_vscode');
    write(C, other, ['Something elsewhere'], 2);
    appendFileSync(join(home, 'session_index.jsonl'), [
      JSON.stringify({ id: B, thread_name: 'Old name', updated_at: '2026-12-03T09:00:00Z' }),
      JSON.stringify({ id: B, thread_name: 'Module rename', updated_at: '2026-12-03T10:00:00Z' }),
      'not json',
    ].join('\n') + '\n');
    const list = await store.list('demo', { agents: ['claude', 'codex'] });
    expect(list.map(s => [s.sessionId, s.title, s.agent, s.origin])).toEqual([
      [B, 'Module rename', 'codex', 'vscode'],
      [A, 'Make the build faster', 'codex', 'cli'],
    ]);
    expect(list[1].lastPrompt).toBe('Thanks, now the tests');
    // The router's plain list stays Claude only.
    expect(await store.list('demo')).toEqual([]);
  });

  it('reads one session’s messages, only from its own project, and never changes the file', async () => {
    const { demo, write, store } = setup();
    const file = write(A, demo, ['Make the build faster', 'Cached the deps.'], 1);
    const before = { bytes: readFileSync(file), mtime: statSync(file).mtimeMs };
    expect((await store.read('demo', A, 50, 'codex')).map(m => m.text)).toEqual(['Make the build faster', 'Cached the deps.']);
    await expect(store.read('other', A, 50, 'codex')).rejects.toMatchObject({ code: 'unknown_session' });
    await expect(store.read('demo', B, 50, 'codex')).rejects.toMatchObject({ code: 'unknown_session' });
    expect(readFileSync(file).equals(before.bytes)).toBe(true);
    expect(statSync(file).mtimeMs).toBe(before.mtime);
  });

  it('skips files that are not rollouts, are empty or start with garbage', async () => {
    const { home, demo, write, store } = setup();
    write(A, demo, ['Real one'], 1);
    const dir = join(home, 'sessions', '2026', '12', '05');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `rollout-2026-12-05T09-00-00-${B}.jsonl`), '');
    writeFileSync(join(dir, `rollout-2026-12-05T10-00-00-${C}.jsonl`), '\u0000\u0001garbage\n{"type":"session_meta"}\n');
    writeFileSync(join(dir, 'notes.txt'), 'hello');
    expect((await store.list('demo', { agents: ['codex'] })).map(s => s.sessionId)).toEqual([A]);
  });

  it('copes with no Codex folder at all', async () => {
    const { root } = setup();
    const store = createSessionStore({ projectsDir: join(root, 'claude'), projects: { demo: join(root, 'demo') }, platform: process.platform, codexHome: join(root, 'missing') });
    expect(await store.list('demo', { agents: ['claude', 'codex'] })).toEqual([]);
  });
});
