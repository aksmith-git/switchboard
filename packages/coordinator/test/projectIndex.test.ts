import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCoordinatorConfig } from '../src/config.ts';
import { buildRouterPrompt } from '../src/router/prompt.ts';
import { MAX_PROJECT_INDEX_CHARS, readProjectIndex } from '../src/router/projectIndex.ts';
import { startCoordinator, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'sb-index-')); dirs.push(d); return d; };
const runners: TestRunner[] = [];
let coordinator: TestCoordinator | null = null;
afterEach(async () => {
  await coordinator?.close();
  for (const r of runners.splice(0)) await r.stop();
  coordinator = null;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const machines = [{
  name: 'hub', state: 'online' as const, detail: null, hostname: null, os: null, runnerVersion: null, claudeVersion: null, projects: ['app'],
  busy: 0, routerCapable: true, lastSeen: null, projectDetails: [{ name: 'app', path: '', root: null }], stats: null,
}];
const base = { machines, maxAutoHandoffs: 5, maxTasksPerMachine: 4 };

describe('config: router.projectIndexFile', () => {
  const minimal = { allowedLogins: ['a@example.com'], machines: { hub: { url: 'ws://127.0.0.1:7710', token: 'm'.repeat(40) } } };

  it('is absent by default', () => {
    expect(parseCoordinatorConfig(minimal).router.projectIndexFile).toBeNull();
  });

  it('takes an absolute path and rejects a relative one', () => {
    const abs = join(tmpdir(), 'index.md');
    expect(parseCoordinatorConfig({ ...minimal, router: { projectIndexFile: abs } }).router.projectIndexFile).toBe(abs);
    expect(() => parseCoordinatorConfig({ ...minimal, router: { projectIndexFile: 'index.md' } })).toThrow();
    expect(() => parseCoordinatorConfig({ ...minimal, router: { projectIndexFile: '' } })).toThrow();
  });
});

describe('readProjectIndex', () => {
  it('reads and trims the file', () => {
    const f = join(tmp(), 'i.md');
    writeFileSync(f, '\n# Apps\n- Foo: hub/foo\n\n');
    expect(readProjectIndex(f)).toEqual({ ok: true, index: { text: '# Apps\n- Foo: hub/foo', truncated: false, chars: 21 } });
  });

  it('cuts a file over the limit and reports it', () => {
    const f = join(tmp(), 'i.md');
    writeFileSync(f, 'x'.repeat(MAX_PROJECT_INDEX_CHARS + 500));
    const r = readProjectIndex(f);
    expect(r.ok && r.index.truncated).toBe(true);
    expect(r.ok && r.index.text.length).toBe(MAX_PROJECT_INDEX_CHARS);
    expect(r.ok && r.index.chars).toBe(MAX_PROJECT_INDEX_CHARS + 500);
  });

  it('gives a reason, not an exception, for a missing file, a folder and an empty file', () => {
    const d = tmp();
    mkdirSync(join(d, 'sub'));
    writeFileSync(join(d, 'empty.md'), '  \n');
    expect(readProjectIndex(join(d, 'nope.md'))).toEqual({ ok: false, reason: 'it does not exist' });
    expect(readProjectIndex(join(d, 'sub'))).toEqual({ ok: false, reason: 'it is not a file' });
    expect(readProjectIndex(join(d, 'empty.md'))).toEqual({ ok: false, reason: 'it is empty' });
  });
});

describe('router prompt: app index', () => {
  it('has no index section without an index', () => {
    expect(buildRouterPrompt(base)).not.toContain('App index');
    expect(buildRouterPrompt({ ...base, projectIndex: null })).not.toContain('<app-index>');
  });

  it('puts the index in, with the rules for using it', () => {
    const p = buildRouterPrompt({ ...base, projectIndex: { text: '- Foo (nickname "the foo"): hub, project app', truncated: false, chars: 40 } });
    expect(p).toContain('## App index');
    expect(p).toContain('<app-index>\n- Foo (nickname "the foo"): hub, project app\n</app-index>');
    expect(p).toContain('resolve the name or nickname to a machine and project');
    expect(p).toContain('Ask the user only when the index leaves it ambiguous');
    expect(p).toContain('propose the\n  exact line to add or change');
    expect(p).not.toContain('was cut off');
    expect(p.indexOf('## App index')).toBeLessThan(p.indexOf('## How to work'));
  });

  it('warns when the index was cut', () => {
    const p = buildRouterPrompt({ ...base, projectIndex: { text: 'abc', truncated: true, chars: 50_000 } });
    expect(p).toContain('longer than the limit (50000 characters) and was cut off');
  });
});

describe('router service: index file', () => {
  async function start(projectIndexFile: string | null, log: (m: string) => void = () => {}) {
    runners.push(await startTestRunner('mac', { projects: ['ios'], router: true }));
    coordinator = await startCoordinator(runners, { api: true, projectIndexFile, log });
    const link = coordinator.machines.link('mac');
    const spawn = vi.spyOn(link, 'request');
    const prompts = () => spawn.mock.calls.map(c => c[0] as { op: string; kind?: string; systemPrompt?: string })
      .filter(r => r.op === 'spawn' && r.kind === 'router').map(r => r.systemPrompt ?? '');
    const startRouter = async () => {
      const before = prompts().length;
      const thread = coordinator!.store.createThread('t');
      await coordinator!.threads.post(thread.id, 'hello', 'refuse');
      await waitUntil(() => prompts().length > before);
      return prompts().at(-1)!;
    };
    return { startRouter };
  }

  it('re-reads the file each time a router starts and never logs its text', async () => {
    const f = join(tmp(), 'i.md');
    writeFileSync(f, 'SECRET-ENTRY-ONE');
    const logs: string[] = [];
    const { startRouter } = await start(f, m => logs.push(m));
    expect(await startRouter()).toContain('SECRET-ENTRY-ONE');
    writeFileSync(f, 'SECRET-ENTRY-TWO');
    const second = await startRouter();
    expect(second).toContain('SECRET-ENTRY-TWO');
    expect(second).not.toContain('SECRET-ENTRY-ONE');
    expect(logs.join('\n')).not.toContain('SECRET-ENTRY');
  });

  it('starts the router without an index, and logs why, when the file is missing', async () => {
    const logs: string[] = [];
    const { startRouter } = await start(join(tmp(), 'gone.md'), m => logs.push(m));
    const prompt = await startRouter();
    expect(prompt).toContain('# Switchboard router');
    expect(prompt).not.toContain('<app-index>');
    expect(logs.some(l => l.includes('project index not used: it does not exist'))).toBe(true);
  });

  it('has no index section when no file is configured', async () => {
    const { startRouter } = await start(null);
    expect(await startRouter()).not.toContain('App index');
  });
});
