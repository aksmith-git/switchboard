import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildTitleArgs, TITLE_SYSTEM_PROMPT } from '../src/commandLine.ts';
import { suggestTitle, type TitleDeps } from '../src/titles.ts';
import { fakeLocator } from './fake.ts';

const valueAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

function deps(over: Partial<TitleDeps> = {}): TitleDeps {
  return {
    locator: fakeLocator(), env: process.env, platform: process.platform, cwd: join(mkdtempSync(join(tmpdir(), 'sb-titles-')), 'titles'),
    killTree: pid => { try { process.kill(pid); } catch { /* gone */ } }, ...over,
  };
}

describe('buildTitleArgs', () => {
  it('runs one turn of the given model with nothing of the machine loaded', () => {
    const args = buildTitleArgs('haiku');
    expect(args.slice(0, 6)).toEqual(['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']);
    expect(valueAfter(args, '--model')).toBe('haiku');
    expect(valueAfter(args, '--tools')).toBe('');
    expect(valueAfter(args, '--setting-sources')).toBe('');
    expect(valueAfter(args, '--permission-mode')).toBe('dontAsk');
    expect(valueAfter(args, '--system-prompt')).toBe(TITLE_SYSTEM_PROMPT);
    expect(args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence']));
    expect(args).not.toContain('--session-id');
    expect(args).not.toContain('--mcp-config');
  });
});

describe('suggestTitle', () => {
  it("answers Claude's reply to the message", async () => {
    expect(await suggestTitle(deps(), 'Sort out the flaky deploy on the mac')).toEqual({ title: '"Title: Sort out the flaky."' });
  });

  it('ends a Claude that takes too long', async () => {
    const start = Date.now();
    await expect(suggestTitle(deps({ timeoutMs: 300 }), 'title-slow 20000 words')).rejects.toThrow('Claude did not suggest a title in time');
    expect(Date.now() - start).toBeLessThan(5000);
  });

  it('fails when no Claude is installed', async () => {
    await expect(suggestTitle(deps({ locator: { get: async () => null } }), 'hi')).rejects.toMatchObject({ code: 'claude_not_found' });
  });
});
