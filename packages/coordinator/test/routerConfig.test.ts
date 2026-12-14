import { describe, expect, it } from 'vitest';
import { mcpUrlFor, parseCoordinatorConfig } from '../src/config.ts';

const minimal = {
  allowedLogins: ['user@example.com'],
  machines: { mac: { url: 'ws://127.0.0.1:7710', token: 'm'.repeat(40) } },
};
const twoMachines = {
  ...minimal,
  machines: { ...minimal.machines, pc: { url: 'ws://100.64.0.2:7710', token: 'p'.repeat(40) } },
};

describe('coordinator config: router', () => {
  it('defaults to the first router-capable machine, the default model and the local MCP address', () => {
    const c = parseCoordinatorConfig(minimal);
    expect(c.router).toEqual({ machine: null, model: null, mcpUrl: null, projectIndexFile: null });
    expect(mcpUrlFor(c)('mac')).toBe('http://127.0.0.1:7700/mcp');
  });

  it('takes a machine, a model and an MCP address', () => {
    const c = parseCoordinatorConfig({ ...minimal, router: { machine: 'mac', model: 'sonnet', mcpUrl: 'http://100.64.0.1:7700/mcp' } });
    expect(c.router).toEqual({ machine: 'mac', model: 'sonnet', mcpUrl: 'http://100.64.0.1:7700/mcp', projectIndexFile: null });
    expect(mcpUrlFor(c)('mac')).toBe('http://100.64.0.1:7700/mcp');
  });

  it('gives a router on another machine the app address, as tailscale serve passes /mcp through', () => {
    const c = parseCoordinatorConfig({ ...twoMachines, publicUrl: 'https://hub.example.ts.net' });
    expect(mcpUrlFor(c)('mac')).toBe('http://127.0.0.1:7700/mcp');
    expect(mcpUrlFor(c)('pc')).toBe('https://hub.example.ts.net/mcp');
    expect(mcpUrlFor(parseCoordinatorConfig(twoMachines))('pc')).toBeNull();
  });

  it('rejects unknown router keys', () => {
    expect(() => parseCoordinatorConfig({ ...minimal, router: { tools: ['Bash'] } })).toThrow();
  });
});
