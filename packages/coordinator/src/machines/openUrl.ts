// POST /api/open-url: open an address in the default browser of the machine the user is browsing from.
//
// The web app installed from Chrome on a Windows PC opens every link in Chrome, whatever the PC's default browser is.
// So there it sends its external links here, and the runner on that same PC opens them (the runner's 'openUrl' op).
//
// Which machine: `tailscale serve` passes the browser's tailnet address in X-Forwarded-For (the coordinator listens on
// 127.0.0.1, so nothing else can set it). `tailscale whois` turns that address into the node's addresses and names, and
// the machine whose runner URL points at that node is the one. A runner reached on 127.0.0.1 is the hub's own: it is
// the browser's machine when the browser's address is one of the hub's own. No match, an offline runner, or one too old
// for 'open-url': an error, and the web app opens the link the usual way.

import { execFile } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import { ApiError } from '../errors.ts';
import type { Machines } from './registry.ts';

const execFileAsync = promisify(execFile);

/** A tailnet node as `tailscale whois` describes it. */
export interface TailnetNode {
  /** Its tailnet addresses (100.x and fd7a:…), without the /32 or /128. */
  addresses: string[];
  /** Its names, lower case: the MagicDNS name (host.tailnet.ts.net) and the short one (host). */
  names: string[];
}

export interface OpenUrlDeps {
  /** The tailnet node at an address, or null when Tailscale does not know it. */
  whois: (ip: string) => Promise<TailnetNode | null>;
  /** A host name's addresses ([] when it does not resolve). */
  resolve: (host: string) => Promise<string[]>;
  /** This machine's own addresses (for a runner on 127.0.0.1). */
  ownAddresses: () => string[];
}

const LOCAL = new Set(['127.0.0.1', 'localhost', '::1']);

/** "::ffff:100.64.0.1" → "100.64.0.1"; zone ids and brackets go; lower case. */
export function normalizeIp(ip: string): string {
  let s = ip.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (s.startsWith('::ffff:') && isIP(s.slice(7)) === 4) s = s.slice(7);
  const zone = s.indexOf('%');
  return zone < 0 ? s : s.slice(0, zone);
}

/**
 * The browser's address: the last X-Forwarded-For entry (the one `tailscale serve` added), else the socket's own
 * address (a process on the hub itself). null when neither is an IP address.
 */
export function clientIp(forwardedFor: string | string[] | undefined, socketAddress: string | undefined): string | null {
  const header = Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor;
  const last = header?.split(',').map(s => s.trim()).filter(Boolean).at(-1);
  const ip = normalizeIp(last ?? socketAddress ?? '');
  return isIP(ip) ? ip : null;
}

/** The parts of `tailscale whois --json` used here. */
export function parseWhoisNode(json: string): TailnetNode | null {
  try {
    const node = (JSON.parse(json) as { Node?: { Addresses?: unknown; Name?: unknown; ComputedName?: unknown } }).Node;
    if (!node) return null;
    const addresses = Array.isArray(node.Addresses)
      ? node.Addresses.filter((a): a is string => typeof a === 'string').map(a => normalizeIp(a.replace(/\/\d+$/, '')))
      : [];
    const names = [node.Name, node.ComputedName]
      .filter((n): n is string => typeof n === 'string' && n.length > 0)
      .map(n => n.toLowerCase().replace(/\.$/, ''));
    return { addresses, names };
  } catch {
    return null;
  }
}

/** The name of the machine whose runner is on the browser's node; null when none is. */
export async function machineForClient(
  ip: string, machines: Record<string, { url: string }>, deps: OpenUrlDeps,
): Promise<string | null> {
  const client = normalizeIp(ip);
  const loopback = client === '127.0.0.1' || client === '::1';
  const node = loopback ? null : await deps.whois(client);
  const ips = new Set([client, ...(node?.addresses ?? [])]);
  const names = new Set(node?.names ?? []);
  const own = () => new Set(deps.ownAddresses().map(normalizeIp));
  for (const [name, m] of Object.entries(machines)) {
    let host: string;
    try { host = normalizeIp(new URL(m.url).hostname); } catch { continue; }
    if (LOCAL.has(host)) {
      if (loopback) return name;
      const mine = own();
      if ([...ips].some(a => mine.has(a))) return name;
      continue;
    }
    if (isIP(host)) {
      if (ips.has(host)) return name;
      continue;
    }
    // A host name: the node's MagicDNS name or short name, or whatever it resolves to.
    if (names.has(host) || names.has(host.replace(/\.$/, ''))) return name;
    if ((await deps.resolve(host)).some(a => ips.has(normalizeIp(a)))) return name;
  }
  return null;
}

function tailscalePath(): string {
  if (process.platform === 'win32') return 'C:\\Program Files\\Tailscale\\tailscale.exe';
  const app = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
  return process.platform === 'darwin' && existsSync(app) ? app : 'tailscale';
}

/** The real lookups: `tailscale whois`, DNS, and this machine's interfaces. */
export function systemOpenUrlDeps(path = tailscalePath()): OpenUrlDeps {
  return {
    whois: async ip => {
      try {
        const { stdout } = await execFileAsync(path, ['whois', '--json', ip], { timeout: 5_000, windowsHide: true });
        return parseWhoisNode(stdout);
      } catch {
        return null;
      }
    },
    resolve: async host => {
      try { return (await lookup(host, { all: true })).map(a => a.address); } catch { return []; }
    },
    ownAddresses: () => Object.values(networkInterfaces()).flatMap(list => (list ?? []).map(i => i.address)),
  };
}

/** How long the runner has to open the address (the web app gives up sooner and opens it itself). */
export const OPEN_URL_TIMEOUT_MS = 5_000;

/** Opens an address on the browser's machine: answers which machine, or throws an ApiError the web app falls back on. */
export class UrlOpener {
  readonly #machines: Machines;
  readonly #urls: Record<string, { url: string }>;
  readonly #deps: OpenUrlDeps;

  constructor(machines: Machines, urls: Record<string, { url: string }>, deps: OpenUrlDeps = systemOpenUrlDeps()) {
    this.#machines = machines;
    this.#urls = urls;
    this.#deps = deps;
  }

  async open(ip: string | null, url: string): Promise<{ machine: string }> {
    const machine = ip ? await machineForClient(ip, this.#urls, this.#deps) : null;
    if (!machine) throw new ApiError(404, 'unknown_machine', 'this browser is not on a Switchboard machine');
    if (!this.#machines.isOnline(machine)) throw new ApiError(409, 'offline', `${machine} is offline`);
    const link = this.#machines.link(machine);
    if (!link.features().includes('open-url')) throw new ApiError(409, 'conflict', `the runner on ${machine} cannot open addresses yet (update it)`);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        link.request({ op: 'openUrl', url }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), OPEN_URL_TIMEOUT_MS); }),
      ]);
    } catch (e) {
      throw new ApiError(502, 'runner_failed', `${machine} could not open the address: ${(e as Error).message}`);
    } finally {
      clearTimeout(timer);
    }
    return { machine };
  }
}
