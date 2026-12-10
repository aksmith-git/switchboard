import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const FAKE = resolve(import.meta.dirname, '../../../testing/fake-claude.cjs');

function runFake(args: string[]): Promise<Record<string, unknown>> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [FAKE, 'session', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      out += d;
      const init = out.split('\n').find(l => l.includes('"subtype":"init"'));
      if (init) { child.stdin.end(); done(JSON.parse(init)); }
    });
    child.on('error', fail);
    child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } }) + '\n');
  });
}

describe('fake claude', () => {
  it('uses --session-id for a new session', async () => {
    const init = await runFake(['--session-id', '11111111-1111-4111-8111-111111111111']);
    expect(init.session_id).toBe('11111111-1111-4111-8111-111111111111');
  });

  it('keeps the resumed id when resuming in place', async () => {
    const init = await runFake(['--resume', '22222222-2222-4222-8222-222222222222']);
    expect(init.session_id).toBe('22222222-2222-4222-8222-222222222222');
  });

  it('uses the new --session-id when forking', async () => {
    const init = await runFake([
      '--resume', '22222222-2222-4222-8222-222222222222', '--fork-session', '--session-id', '33333333-3333-4333-8333-333333333333',
    ]);
    expect(init.session_id).toBe('33333333-3333-4333-8333-333333333333');
  });

  it('reports the permission mode it was given', async () => {
    const init = await runFake(['--permission-mode', 'auto']);
    expect(init.permissionMode).toBe('auto');
  });

  it('records --effort, or "default" without it', async () => {
    expect((await runFake(['--effort', 'xhigh'])).effort).toBe('xhigh');
    expect((await runFake([])).effort).toBe('default');
  });

  it('exits 1 with an --effort it does not know, as the real CLI refuses it', async () => {
    const child = spawn(process.execPath, [FAKE, 'session', '--effort', 'huge'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.setEncoding('utf8').on('data', (d: string) => { err += d; });
    const code = await new Promise<number | null>(r => child.on('close', r));
    expect(code).toBe(1);
    expect(err).toContain("'huge' is invalid");
  });
});
