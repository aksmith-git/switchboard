import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION, RunnerRequest } from '@switchboard/protocol';

const uuid = '0b6a3c1e-8f5d-4c2a-9e7b-1d2f3a4b5c6d';

describe('RunnerRequest', () => {
  it('has a protocol version', () => {
    expect(PROTOCOL_VERSION).toBe(2);
  });

  it('accepts a task spawn', () => {
    const r = RunnerRequest.safeParse({ id: 'r1', op: 'spawn', kind: 'task', project: 'my-app', mode: 'auto' });
    expect(r.success).toBe(true);
  });

  it('accepts a fork of an existing session', () => {
    const r = RunnerRequest.safeParse({
      id: 'r1', op: 'spawn', kind: 'task', project: 'demo', mode: 'bypass', resumeSessionId: uuid, fork: true, model: 'haiku',
    });
    expect(r.success).toBe(true);
  });

  it('rejects unknown fields, so raw arguments cannot be smuggled in', () => {
    const r = RunnerRequest.safeParse({
      id: 'r1', op: 'spawn', kind: 'task', project: 'demo', mode: 'auto', args: ['--dangerously-skip-permissions'],
    });
    expect(r.success).toBe(false);
  });

  it('rejects project names that look like paths', () => {
    for (const project of ['../demo', 'C:\\x', 'Demo', '', 'a/b']) {
      const r = RunnerRequest.safeParse({ id: 'r1', op: 'spawn', kind: 'task', project, mode: 'auto' });
      expect(r.success, project).toBe(false);
    }
  });

  it('rejects a resume id that is not a UUID', () => {
    const r = RunnerRequest.safeParse({ id: 'r1', op: 'spawn', kind: 'task', project: 'demo', mode: 'auto', resumeSessionId: '../x' });
    expect(r.success).toBe(false);
  });

  it('accepts the effort levels on task and router spawns, and nothing else', () => {
    const mcp = { url: 'http://127.0.0.1:7700/mcp', token: 'x'.repeat(32) };
    for (const effort of ['low', 'medium', 'high', 'xhigh', 'max']) {
      expect(RunnerRequest.safeParse({ id: 'r1', op: 'spawn', kind: 'task', project: 'demo', mode: 'auto', effort }).success, effort).toBe(true);
      expect(RunnerRequest.safeParse({ id: 'r1', op: 'spawn', kind: 'router', routerId: 't', systemPrompt: 'x', mcp, effort }).success).toBe(true);
    }
    for (const effort of ['', 'HIGH', 'ultra', '--x', 3, null]) {
      expect(RunnerRequest.safeParse({ id: 'r1', op: 'spawn', kind: 'task', project: 'demo', mode: 'auto', effort }).success, String(effort)).toBe(false);
    }
  });

  it('accepts a task spawn with its own MCP access, and rejects a bad one', () => {
    const base = { id: 'r1', op: 'spawn', kind: 'task', project: 'demo', mode: 'auto' };
    expect(RunnerRequest.safeParse({ ...base, mcp: { url: 'https://mac.example.ts.net/mcp/task', token: 'x'.repeat(64) } }).success).toBe(true);
    for (const mcp of [{ url: 'https://x/mcp/task', token: 'short' }, { url: 'not a url', token: 'x'.repeat(64) }, { url: 'https://x', token: 'x'.repeat(64), args: [] }]) {
      expect(RunnerRequest.safeParse({ ...base, mcp }).success, JSON.stringify(mcp)).toBe(false);
    }
  });

  it('rejects a mode other than auto or bypass', () => {
    const r = RunnerRequest.safeParse({ id: 'r1', op: 'spawn', kind: 'task', project: 'demo', mode: 'dontAsk' });
    expect(r.success).toBe(false);
  });

  it('accepts a router spawn and rejects a short MCP token', () => {
    const base = { id: 'r1', op: 'spawn', kind: 'router', routerId: 'thread-1', systemPrompt: 'You route work.' };
    expect(RunnerRequest.safeParse({ ...base, mcp: { url: 'http://127.0.0.1:7700/mcp', token: 'x'.repeat(32) } }).success).toBe(true);
    expect(RunnerRequest.safeParse({ ...base, mcp: { url: 'http://127.0.0.1:7700/mcp', token: 'short' } }).success).toBe(false);
  });

  it('accepts the other operations', () => {
    const ok = [
      { id: 'a', op: 'hello', protocolVersion: 1 },
      { id: 'b', op: 'send', procId: uuid, line: '{"type":"user"}' },
      { id: 'c', op: 'attach', procId: uuid, fromSeq: 1 },
      { id: 'd', op: 'kill', procId: uuid, graceMs: 5000 },
      { id: 'e', op: 'list' },
      { id: 'f', op: 'listSessions', project: 'demo' },
      { id: 'g', op: 'readSession', project: 'demo', sessionId: uuid, limit: 20 },
    ];
    for (const m of ok) expect(RunnerRequest.safeParse(m).success, m.op).toBe(true);
  });

  it('rejects attach from sequence 0', () => {
    expect(RunnerRequest.safeParse({ id: 'c', op: 'attach', procId: uuid, fromSeq: 0 }).success).toBe(false);
  });
});
