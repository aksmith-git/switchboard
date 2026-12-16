import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The recorded Codex app-server lines (scripts/probe-codex.ts, docs/notes/codex-cli.md): the shapes the runner's
// Codex adapter relies on, checked against what the real CLI sent.
const DIR = join(import.meta.dirname, '../../../testing/fixtures/codex');
type Line = { from: 'client' | 'server'; msg: Record<string, any> };
const read = (name: string): Line[] => readFileSync(join(DIR, `probe-${name}.jsonl`), 'utf8').trim().split('\n').map(l => JSON.parse(l) as Line);
const server = (name: string, method: string) => read(name).filter(l => l.from === 'server' && l.msg.method === method).map(l => l.msg.params);

describe('Codex fixtures', () => {
  it('every line parses and keeps nothing private', () => {
    for (const f of readdirSync(DIR)) {
      const text = readFileSync(join(DIR, f), 'utf8');
      if (f.endsWith('.jsonl')) for (const l of text.trim().split('\n')) expect(() => JSON.parse(l)).not.toThrow();
      expect(text).not.toMatch(/\/Users\/|\/var\/folders|cf-ray: [0-9a-f]+-(?!XXX)[A-Z]{3}/);
      expect(text.match(/[\w.+-]+@[\w-]+\.[\w.]+/g)?.filter(e => e !== 'user@example.com') ?? []).toEqual([]);
    }
  });

  it('thread ids are UUIDs, so the resume schema holds', () => {
    const id = server('basic', 'thread/started')[0].thread.id as string;
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(read('resume').find(l => l.msg.method === 'thread/resume')!.msg.params.threadId).toBe(id);
  });

  it('a turn streams deltas and ends with its status; the final text is the agent message item', () => {
    expect(server('basic', 'item/agentMessage/delta').map(p => p.delta).join('')).toMatch(/pong/i);
    const items = server('basic', 'item/completed').map(p => p.item);
    expect(items.find(i => i.type === 'agentMessage').text).toMatch(/pong/i);
    expect(server('basic', 'turn/completed')[0].turn.status).toBe('completed');
  });

  it('a command approval names the command, offers a lasting rule (never taken) and is answered by id', () => {
    const lines = read('escalate');
    const req = lines.find(l => l.msg.method === 'item/commandExecution/requestApproval')!.msg;
    expect(req.params.command).toContain('touch');
    expect(req.params.proposedExecpolicyAmendment).toBeTruthy();
    const answer = lines.find(l => l.from === 'client' && l.msg.id === req.id && 'result' in l.msg)!.msg;
    expect(answer.result).toEqual({ decision: 'decline' });
  });

  it('an interrupt ends the turn as interrupted, without completing the running command', () => {
    expect(server('interrupt', 'turn/completed')[0].turn.status).toBe('interrupted');
    expect(server('interrupt', 'item/completed').some(p => p.item.type === 'commandExecution')).toBe(false);
  });

  it('a refused model fails the turn with modelNotFound', () => {
    expect(server('bad-model', 'turn/completed')[0].turn.error.codexErrorInfo).toBe('modelNotFound');
  });

  it('signed out, the turn fails with HTTP 401', () => {
    expect(server('signed-out', 'turn/completed')[0].turn.error.codexErrorInfo).toEqual({ httpConnectionFailed: { httpStatusCode: 401 } });
  });

  it('rate limits come as primary and secondary windows', () => {
    const rl = server('basic', 'account/rateLimits/updated')[0].rateLimits;
    expect(rl.primary).toEqual(expect.objectContaining({ usedPercent: expect.any(Number), windowDurationMins: expect.any(Number) }));
  });

  it('explicit thread params win over a hostile user config', () => {
    const lines = read('hostile-config');
    const first = lines.find(l => l.from === 'server' && l.msg.id === lines.find(x => x.msg.method === 'thread/start')!.msg.id)!.msg.result;
    expect(first.approvalPolicy).toBe('on-request');
    expect(first.sandbox).toMatchObject({ type: 'workspaceWrite', networkAccess: false });
  });
});
