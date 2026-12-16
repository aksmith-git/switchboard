import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { MachineName, ModelAlias } from '@switchboard/protocol';

const ListenAddress = z.string().regex(/^(\[[0-9a-fA-F:]+\]|[^\s:[\]]+):\d{1,5}$/);
const RunnerUrl = z.string().regex(/^wss?:\/\/[^\s/]+$/, 'use ws://host:port with no path');

const Limits = z.strictObject({
  maxTasksPerMachine: z.number().int().min(1).max(32).default(4),
  maxAutoHandoffs: z.number().int().min(0).max(50).default(5),
  /** How many tasks one task may start with its start_task tool (each needs the user's OK); 0 turns the tool off. */
  maxChildTasks: z.number().int().min(0).max(50).default(5),
  /** How deep tasks started by tasks may nest: 1 lets a task start tasks that cannot start any themselves. */
  maxTaskDepth: z.number().int().min(1).max(5).default(2),
  idleStopMinutes: z.number().min(1).max(24 * 60).default(30),
  heldTaskHours: z.number().min(1).max(24 * 7).default(24),
});

const CoordinatorConfigSchema = z.strictObject({
  /** The person using Switchboard, as Claude is told about them (owner.ts); left out, "the user". */
  owner: z.strictObject({ name: z.string().trim().min(1).max(60) }).nullable().default(null),
  listen: ListenAddress.default('127.0.0.1:7700'),
  /**
   * Who may use the app. "tailnet" (the default): only the Tailscale logins in allowedLogins, through tailscale serve.
   * "local": only a browser on this computer, at http://127.0.0.1:<port> (api/auth.ts checkLocal); the coordinator and
   * every runner must then be on this computer (loopback addresses only). For trying Switchboard on one machine.
   */
  access: z.enum(['tailnet', 'local']).default('tailnet'),
  allowedLogins: z.array(z.string().min(1)).default([]),
  machines: z.record(MachineName, z.strictObject({ url: RunnerUrl, token: z.string().min(32) }))
    .refine(m => Object.keys(m).length > 0, 'list at least one machine'),
  limits: Limits.prefault({}),
  vapid: z.strictObject({
    publicKey: z.string().min(1),
    privateKey: z.string().min(1),
    subject: z.string().regex(/^(mailto:|https:\/\/)/),
  }).nullable().default(null),
  dataDir: z.string().min(1).nullable().default(null),
  defaultModel: ModelAlias.nullable().default(null),
  /** The model that names a thread after its first message (a runner asks it); null = keep the first-message title. */
  titleModel: ModelAlias.nullable().default('haiku'),
  /**
   * The app's address (tailscale serve), where tasks on other machines reach the task MCP server; null = the vapid
   * subject when it is an https address.
   */
  publicUrl: z.url().nullable().default(null),
  /** The web app's build; null = packages/web/dist when it has been built. */
  webDir: z.string().min(1).nullable().default(null),
  router: z.strictObject({
    /** The machine whose runner hosts router sessions; null = the first machine whose /health says routerCapable. */
    machine: MachineName.nullable().default(null),
    /** The model for router sessions; null = the account's default. */
    model: ModelAlias.nullable().default(null),
    /** Where router sessions reach the MCP server; null = http://<listen>/mcp (right when the router runs on the Mac). */
    mcpUrl: z.url().nullable().default(null),
    /**
     * An absolute path to a text or Markdown file (kept outside this repo) that tells the router which app each name or
     * nickname means and where it lives. Its text goes into the router's prompt each time a router starts. null = none.
     */
    projectIndexFile: z.string().min(1).refine(p => isAbsolute(p), 'use an absolute path').nullable().default(null),
  }).prefault({}),
});

export type CoordinatorConfig = z.infer<typeof CoordinatorConfigSchema>;

/** Loopback host names and addresses (as in a listen address or a runner URL; IPv6 with or without brackets). */
export const isLoopbackHost = (host: string): boolean => ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host.toLowerCase());

/** The rules that tie fields together: who is let in, and in local mode that nothing is reachable off this computer. */
function accessProblems(c: CoordinatorConfig): string[] {
  if (c.access === 'tailnet') {
    return c.allowedLogins.length ? [] : ['allowedLogins: list at least one Tailscale login (or use "access": "local" on one machine)'];
  }
  const problems: string[] = [];
  if (!isLoopbackHost(splitHostPort(c.listen).host)) problems.push('listen: with "access": "local" the coordinator must listen on 127.0.0.1');
  for (const [name, m] of Object.entries(c.machines)) {
    if (!isLoopbackHost(new URL(m.url).hostname)) {
      problems.push(`machines.${name}: with "access": "local" every runner must be on this computer (ws://127.0.0.1:<port>)`);
    }
  }
  return problems;
}

export function parseCoordinatorConfig(json: unknown): CoordinatorConfig {
  const config = CoordinatorConfigSchema.parse(json);
  const problems = accessProblems(config);
  if (problems.length) throw new Error(`coordinator config: ${problems.join('; ')}`);
  return config;
}

export function loadCoordinatorConfig(path: string): CoordinatorConfig {
  return parseCoordinatorConfig(JSON.parse(readFileSync(path, 'utf8')));
}

export function defaultConfigPath(home: string): string {
  return join(home, '.switchboard', 'coordinator.json');
}

/** "host:port" or "[v6]:port" → parts for listen(). */
export function splitHostPort(address: string): { host: string; port: number } {
  const i = address.lastIndexOf(':');
  return { host: address.slice(0, i).replace(/^\[|\]$/g, ''), port: Number(address.slice(i + 1)) };
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * The MCP address a router session on each machine is given: router.mcpUrl when set, else the coordinator's own address
 * for a machine on this host, else the app's address (publicUrl, else an https vapid subject), as tailscale serve passes
 * /mcp through. null: no address for that machine (the router cannot start there).
 */
export function mcpUrlFor(config: CoordinatorConfig): (machine: string) => string | null {
  const subject = config.vapid?.subject;
  const publicUrl = config.publicUrl ?? (subject?.startsWith('https://') ? subject : null);
  return machine => {
    if (config.router.mcpUrl) return config.router.mcpUrl;
    const runner = config.machines[machine];
    if (!runner) return null;
    if (LOCAL_HOSTS.has(new URL(runner.url).hostname)) return `http://${config.listen}/mcp`;
    return publicUrl ? new URL('/mcp', publicUrl).toString() : null;
  };
}

/**
 * Where a task on each machine reaches the task MCP server: a machine whose runner the coordinator reaches on this
 * host uses the coordinator's own address, any other machine the app's address (publicUrl, else an https vapid
 * subject), as tailscale serve passes /mcp/task through. null: no address for that machine (its tasks get no tools).
 */
export function taskMcpUrlFor(config: CoordinatorConfig): (machine: string) => string | null {
  const subject = config.vapid?.subject;
  const publicUrl = config.publicUrl ?? (subject?.startsWith('https://') ? subject : null);
  return machine => {
    const runner = config.machines[machine];
    if (!runner) return null;
    if (LOCAL_HOSTS.has(new URL(runner.url).hostname)) return `http://${config.listen}/mcp/task`;
    return publicUrl ? new URL('/mcp/task', publicUrl).toString() : null;
  };
}

/** The folder the web app is served from: the configured one, else the built web package if there is one, else none. */
export function webDirFor(config: CoordinatorConfig, builtDir: string): string | null {
  if (config.webDir) return config.webDir;
  return existsSync(join(builtDir, 'index.html')) ? builtDir : null;
}
