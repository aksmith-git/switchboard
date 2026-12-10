import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FAKE_CLAUDE, userLine } from '../../runner/test/fake.ts';

type Line = Record<string, unknown>;
interface Rpc { method: string; params: Record<string, unknown>; headers: IncomingHttpHeaders }

const closers: Array<() => void> = [];
afterEach(() => { for (const c of closers.splice(0)) c(); });

/** A stub MCP server with one tool, "note", recording every JSON-RPC message. */
async function stubServer(): Promise<{ url: string; calls: Rpc[] }> {
  const calls: Rpc[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      const msg = JSON.parse(body) as { id?: number; method: string; params: Record<string, unknown> };
      calls.push({ method: msg.method, params: msg.params, headers: req.headers });
      if (msg.id === undefined) { res.writeHead(202).end(); return; }
      const result = msg.method === 'initialize' ? { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'stub', version: '0' } }
        : msg.method === 'tools/list' ? { tools: [{ name: 'note', description: 'd', inputSchema: { type: 'object' } }] }
          : { content: [{ type: 'text', text: `noted ${JSON.stringify(msg.params.arguments)}` }] };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  closers.push(() => server.close());
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, calls };
}

/** One turn of a fake router session; returns its output lines up to the result. */
function routerTurn(url: string, text: string): Promise<Line[]> {
  const dir = mkdtempSync(join(tmpdir(), 'sb-fake-router-'));
  const mcpFile = join(dir, 'mcp.json');
  writeFileSync(mcpFile, JSON.stringify({ mcpServers: { switchboard: { type: 'http', url, headers: { Authorization: 'Bearer secret-token' } } } }));
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [FAKE_CLAUDE, 'session', '--mcp-config', mcpFile, '--strict-mcp-config', '--tools', ''], { stdio: ['pipe', 'pipe', 'pipe'] });
    const lines: Line[] = [];
    let buf = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = JSON.parse(buf.slice(0, i)) as Line;
        buf = buf.slice(i + 1);
        lines.push(line);
        if (line.type === 'result') { child.stdin.end(); done(lines); }
      }
    });
    child.on('error', fail);
    child.stdin.write(userLine(text) + '\n');
  });
}

describe('fake claude as a router', () => {
  it('connects at startup, lists only the MCP tools and runs mcp lines as tool calls', async () => {
    const { url, calls } = await stubServer();
    const lines = await routerTurn(url, 'please\nmcp note {"text":"a"}\nmcp note {"text":"b"}');
    const init = lines.find(l => l.type === 'system' && l.subtype === 'init')!;
    expect(init.tools).toEqual(['mcp__switchboard__note']);
    expect(init.mcp_servers).toEqual([{ name: 'switchboard', status: 'connected' }]);
    expect(calls.map(c => c.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call', 'tools/call']);
    expect(calls.every(c => c.headers.authorization === 'Bearer secret-token')).toBe(true);
    const uses = lines.filter(l => l.type === 'assistant').map(l => ((l.message as Line).content as Line[])[0]).filter(b => b.type === 'tool_use');
    expect(uses.map(u => u.name)).toEqual(['mcp__switchboard__note', 'mcp__switchboard__note']);
    expect(lines.find(l => l.type === 'result')!.result).toBe('router: note: noted {"text":"a"}\nnote: noted {"text":"b"}');
  });

  it('answers a Switchboard notice without tool calls', async () => {
    const { url } = await stubServer();
    const lines = await routerTurn(url, '[Switchboard] Task "x" finished.\nResult: done');
    expect(lines.find(l => l.type === 'result')!.result).toBe('noted: [Switchboard] Task "x" finished.\nResult: done');
  });
});
