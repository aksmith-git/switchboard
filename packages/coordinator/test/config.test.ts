import { describe, expect, it } from 'vitest';
import { parseCoordinatorConfig, splitHostPort, taskMcpUrlFor } from '../src/config.ts';

const minimal = {
  allowedLogins: ['user@example.com'],
  machines: { pc: { url: 'ws://100.64.0.2:7710', token: 'p'.repeat(40) } },
};

describe('coordinator config', () => {
  it('fills in the defaults', () => {
    const c = parseCoordinatorConfig(minimal);
    expect(c.listen).toBe('127.0.0.1:7700');
    expect(c.limits).toEqual({ maxTasksPerMachine: 4, maxAutoHandoffs: 5, maxChildTasks: 5, maxTaskDepth: 2, idleStopMinutes: 30, heldTaskHours: 24 });
    expect(c.vapid).toBeNull();
    expect(c.dataDir).toBeNull();
    expect(c.defaultModel).toBeNull();
    expect(c.owner).toBeNull();
  });

  it('takes the owner\'s name, trimmed, and rejects an empty one', () => {
    expect(parseCoordinatorConfig({ ...minimal, owner: { name: ' Sam ' } }).owner).toEqual({ name: 'Sam' });
    expect(() => parseCoordinatorConfig({ ...minimal, owner: { name: ' ' } })).toThrow();
    expect(() => parseCoordinatorConfig({ ...minimal, owner: { name: 'Sam', email: 'x' } })).toThrow();
  });

  it('keeps limits that are given and defaults the rest', () => {
    expect(parseCoordinatorConfig({ ...minimal, limits: { maxTasksPerMachine: 2 } }).limits.maxTasksPerMachine).toBe(2);
  });

  it('rejects bad machines, short tokens, unknown keys and an empty login list', () => {
    expect(() => parseCoordinatorConfig({ ...minimal, machines: {} })).toThrow();
    expect(() => parseCoordinatorConfig({ ...minimal, machines: { pc: { url: 'ws://h:1/v1', token: 'p'.repeat(40) } } })).toThrow();
    expect(() => parseCoordinatorConfig({ ...minimal, machines: { pc: { url: 'ws://h:1', token: 'short' } } })).toThrow();
    expect(() => parseCoordinatorConfig({ ...minimal, machines: { PC: { url: 'ws://h:1', token: 'p'.repeat(40) } } })).toThrow();
    expect(() => parseCoordinatorConfig({ ...minimal, extra: true })).toThrow();
    expect(() => parseCoordinatorConfig({ ...minimal, allowedLogins: [] })).toThrow();
  });

  it('gives a task MCP address per machine: the coordinator itself for a local runner, the app address for the rest', () => {
    const machines = {
      mac: { url: 'ws://127.0.0.1:7710', token: 'm'.repeat(40) },
      pc: { url: 'ws://100.64.0.2:7710', token: 'p'.repeat(40) },
    };
    const vapid = { publicKey: 'k', privateKey: 'k', subject: 'https://mac.tail1234.ts.net' };
    const urls = taskMcpUrlFor(parseCoordinatorConfig({ ...minimal, machines, vapid }));
    expect(urls('mac')).toBe('http://127.0.0.1:7700/mcp/task');
    expect(urls('pc')).toBe('https://mac.tail1234.ts.net/mcp/task');
    expect(urls('nas')).toBeNull();
    // publicUrl wins over the vapid subject; a mailto subject is no address.
    expect(taskMcpUrlFor(parseCoordinatorConfig({ ...minimal, machines, vapid, publicUrl: 'https://other.example/' }))('pc')).toBe('https://other.example/mcp/task');
    const mailto = taskMcpUrlFor(parseCoordinatorConfig({ ...minimal, machines, vapid: { ...vapid, subject: 'mailto:a@example.com' } }));
    expect([mailto('mac'), mailto('pc')]).toEqual(['http://127.0.0.1:7700/mcp/task', null]);
  });

  it('splits host and port', () => {
    expect(splitHostPort('127.0.0.1:7700')).toEqual({ host: '127.0.0.1', port: 7700 });
    expect(splitHostPort('[::1]:7700')).toEqual({ host: '::1', port: 7700 });
  });
});
