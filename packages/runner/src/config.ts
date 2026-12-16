import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ProjectName } from '@switchboard/protocol';

const ListenAddress = z.string().regex(/^(\[[0-9a-fA-F:]+\]|[^\s:[\]]+):\d{1,5}$/);

const RunnerConfigSchema = z.strictObject({
  machine: z.string().regex(/^[a-z0-9-]{1,32}$/),
  listen: z.array(ListenAddress).min(1),
  token: z.string().min(32),
  allowedCaller: z.string().min(1),
  allowLocalhost: z.boolean().default(false),
  projects: z.record(ProjectName, z.string().min(1)).default({}),
  /**
   * Folders whose direct subfolders are all projects (names: slugs of the folder names; see projects.ts). The tag
   * tells clashing names apart (`<slug>-<tag>`) and shows which root a project came from.
   */
  projectRoots: z.array(z.strictObject({
    path: z.string().min(1),
    tag: z.string().regex(/^[a-z0-9][a-z0-9-]{0,15}$/),
  })).default([]).refine(roots => new Set(roots.map(r => r.tag)).size === roots.length, 'each project root needs its own tag'),
  routerDir: z.string().min(1).nullable().default(null),
  claudePath: z.string().min(1).nullable().default(null),
  /** The Codex CLI for GPT tasks; null: search for it (codexLocator.ts). */
  codexPath: z.string().min(1).nullable().default(null),
  tailscalePath: z.string().min(1).nullable().default(null),
  dataDir: z.string().min(1).nullable().default(null),
  /** macOS: the Keychain generic password holding a `claude setup-token` token for unattended Claude (claudeToken.ts). */
  claudeTokenKeychainItem: z.string().min(1).nullable().default(null),
  /**
   * Folders besides a task's project and the temp folder that a task may share files from (the user approves each
   * share). null: the user's Downloads folder; [] : none.
   */
  shareRoots: z.array(z.string().min(1)).nullable().default(null),
  /** Loopback port held as the one-runner-per-machine lock (instanceLock.ts). */
  lockPort: z.number().int().min(1).max(65535).default(7719),
  /** Also append the runner's own log lines to this file (the PC starts it with no console). */
  logFile: z.string().min(1).nullable().default(null),
});

export type RunnerConfig = z.infer<typeof RunnerConfigSchema>;

export function parseRunnerConfig(json: unknown): RunnerConfig {
  return RunnerConfigSchema.parse(json);
}

export function loadRunnerConfig(path: string): RunnerConfig {
  return parseRunnerConfig(JSON.parse(readFileSync(path, 'utf8')));
}

export function defaultConfigPath(home: string): string {
  return join(home, '.switchboard', 'runner.json');
}

/** "host:port" or "[v6]:port" → parts for server.listen. */
export function splitHostPort(address: string): { host: string; port: number } {
  const i = address.lastIndexOf(':');
  return { host: address.slice(0, i).replace(/^\[|\]$/g, ''), port: Number(address.slice(i + 1)) };
}
