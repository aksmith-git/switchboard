import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiError } from '../src/errors.ts';
import { McpServer, tool } from '../src/router/mcp.ts';

const seen: Array<{ args: unknown; threadId: string }> = [];
const server = new McpServer([
  tool({
    name: 'add', description: 'Adds two numbers.', input: z.strictObject({ a: z.number(), b: z.number() }),
    run: (args, ctx) => { seen.push({ args, threadId: ctx.threadId }); return { sum: args.a + args.b }; },
  }),
  tool({ name: 'hello', description: 'Says hello.', input: z.strictObject({}), run: () => 'hello' }),
  tool({ name: 'broken', description: 'Fails.', input: z.strictObject({}), run: () => { throw new ApiError(409, 'offline', 'the pc is offline'); } }),
], { name: 'switchboard', version: '0.1.0' }, 'Use these tools.');
const ctx = { threadId: 't1' };
const call = (method: string, params?: unknown, id: number | undefined = 1) => server.handle({ jsonrpc: '2.0', id, method, params }, ctx);

describe('McpServer', () => {
  it('answers initialize with the asked version when it knows it, else its newest', async () => {
    expect(await call('initialize', { protocolVersion: '2025-06-18' })).toEqual({
      jsonrpc: '2.0', id: 1,
      result: { protocolVersion: '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'switchboard', version: '0.1.0' }, instructions: 'Use these tools.' },
    });
    expect(await call('initialize', { protocolVersion: '2099-01-01' })).toMatchObject({ result: { protocolVersion: '2025-11-25' } });
  });

  it('returns null for notifications and "method not found" for unknown methods such as server/discover', async () => {
    expect(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx)).toBeNull();
    expect(await call('server/discover')).toEqual({ jsonrpc: '2.0', id: 1, error: { code: -32601, message: 'method not found: server/discover' } });
    expect(await server.handle([1, 2], ctx)).toMatchObject({ error: { code: -32600 } });
  });

  it('lists the tools with JSON schemas', async () => {
    const res = (await call('tools/list')) as { result: { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> } };
    expect(res.result.tools.map(t => t.name)).toEqual(['add', 'hello', 'broken']);
    expect(res.result.tools[0].inputSchema).toMatchObject({ type: 'object', required: ['a', 'b'], additionalProperties: false });
    expect(res.result.tools[0].inputSchema.$schema).toBeUndefined();
  });

  it('runs a tool with the caller context and returns JSON text', async () => {
    expect(await call('tools/call', { name: 'add', arguments: { a: 2, b: 3 } })).toEqual({
      jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: '{\n  "sum": 5\n}' }] },
    });
    expect(seen.at(-1)).toEqual({ args: { a: 2, b: 3 }, threadId: 't1' });
    expect(await call('tools/call', { name: 'hello' })).toMatchObject({ result: { content: [{ text: 'hello' }] } });
  });

  it('reports bad arguments and tool failures as tool errors, an unknown tool as a protocol error', async () => {
    expect(await call('tools/call', { name: 'add', arguments: { a: 'x' } })).toMatchObject({ result: { isError: true } });
    expect(await call('tools/call', { name: 'broken', arguments: {} })).toEqual({
      jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'the pc is offline' }], isError: true },
    });
    expect(await call('tools/call', { name: 'nope' })).toMatchObject({ error: { code: -32602 } });
  });
});
