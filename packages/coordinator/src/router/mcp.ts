import { z } from 'zod';

// The Switchboard MCP server, over Streamable HTTP with plain JSON answers (no sessions, no SSE). The plan 3 probe
// showed Claude Code 2.1.337 using it this way: an unknown `server/discover` first (answered "method not found"),
// then initialize, notifications/initialized, a GET (answered 405), tools/list and tools/call.

/** Who is calling: a router (its thread), or a task (taskId, and its thread). */
export interface ToolContext { threadId: string; taskId?: string }

export interface McpTool<A = unknown> {
  name: string;
  description: string;
  input: z.ZodType<A>;
  run(args: A, ctx: ToolContext): Promise<unknown> | unknown;
}

/** Declares a tool with its argument type inferred from the zod schema. */
export function tool<S extends z.ZodType>(t: { name: string; description: string; input: S; run(args: z.infer<S>, ctx: ToolContext): Promise<unknown> | unknown }): McpTool {
  return t as unknown as McpTool;
}

const SUPPORTED = ['2025-11-25', '2025-06-18', '2025-03-26'];

type Id = string | number | null;
interface RpcRequest { jsonrpc?: string; id?: Id; method?: unknown; params?: unknown }

const ok = (id: Id, result: unknown) => ({ jsonrpc: '2.0', id, result });
const fail = (id: Id, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } });
const text = (t: string, isError = false) => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });

export class McpServer {
  readonly #tools = new Map<string, McpTool>();
  readonly #info: { name: string; version: string };
  readonly #instructions: string;

  constructor(tools: McpTool[], info: { name: string; version: string }, instructions: string) {
    for (const t of tools) this.#tools.set(t.name, t);
    this.#info = info;
    this.#instructions = instructions;
  }

  /** One JSON-RPC message in; the response, or null for a notification (HTTP 202). */
  async handle(body: unknown, ctx: ToolContext): Promise<object | null> {
    if (body === null || typeof body !== 'object' || Array.isArray(body)) return fail(null, -32600, 'expected one JSON-RPC message');
    const msg = body as RpcRequest;
    if (typeof msg.method !== 'string') return fail(msg.id ?? null, -32600, 'missing method');
    if (msg.id === undefined) return null;
    const id = msg.id;
    const params = (msg.params ?? {}) as Record<string, unknown>;
    switch (msg.method) {
      case 'initialize': {
        const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
        return ok(id, {
          protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: this.#info,
          instructions: this.#instructions,
        });
      }
      case 'ping':
        return ok(id, {});
      case 'tools/list':
        return ok(id, {
          tools: [...this.#tools.values()].map(t => {
            const { $schema: _schema, ...inputSchema } = z.toJSONSchema(t.input) as Record<string, unknown>;
            return { name: t.name, description: t.description, inputSchema };
          }),
        });
      case 'tools/call': {
        const t = typeof params.name === 'string' ? this.#tools.get(params.name) : undefined;
        if (!t) return fail(id, -32602, `unknown tool: ${String(params.name)}`);
        const parsed = t.input.safeParse(params.arguments ?? {});
        if (!parsed.success) {
          return ok(id, text(`Invalid arguments: ${parsed.error.issues.map(i => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; ')}`, true));
        }
        try {
          const result = await t.run(parsed.data, ctx);
          return ok(id, text(typeof result === 'string' ? result : JSON.stringify(result, null, 2)));
        } catch (e) {
          return ok(id, text(e instanceof Error ? e.message : String(e), true));
        }
      }
      default:
        return fail(id, -32601, `method not found: ${msg.method}`);
    }
  }
}
