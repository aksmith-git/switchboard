import { execFile } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** Constant-time check of an `Authorization: Bearer <token>` header. */
export function tokenMatches(header: string | undefined, token: string): boolean {
  if (!header?.startsWith('Bearer ')) return false;
  const given = createHash('sha256').update(header.slice('Bearer '.length)).digest();
  const expected = createHash('sha256').update(token).digest();
  return timingSafeEqual(given, expected);
}

export function normalizeAddress(address: string | undefined): string {
  if (!address) return '';
  return address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
}

export function parseWhois(json: string): string | null {
  try {
    const name = (JSON.parse(json) as { Node?: { ComputedName?: unknown } }).Node?.ComputedName;
    return typeof name === 'string' && name.length > 0 ? name : null;
  } catch {
    return null;
  }
}

export function defaultTailscalePath(platform: NodeJS.Platform): string {
  if (platform === 'win32') return 'C:\\Program Files\\Tailscale\\tailscale.exe';
  const app = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
  return platform === 'darwin' && existsSync(app) ? app : 'tailscale';
}

export function tailscaleWhois(tailscalePath: string): (ip: string) => Promise<string | null> {
  return async ip => {
    try {
      const { stdout } = await execFileAsync(tailscalePath, ['whois', '--json', ip], { timeout: 10_000, windowsHide: true });
      return parseWhois(stdout);
    } catch {
      return null;
    }
  };
}

export interface CallerCheck {
  isAllowed(remoteAddress: string): Promise<boolean>;
}

/** Allows the one Tailscale node named in the config (the coordinator), plus loopback when configured. */
export class TailscaleCallerCheck implements CallerCheck {
  readonly #allowedCaller: string;
  readonly #allowLocalhost: boolean;
  readonly #whois: (ip: string) => Promise<string | null>;
  readonly #ttlMs: number;
  readonly #cache = new Map<string, { at: number; allowed: boolean }>();

  constructor(opts: { allowedCaller: string; allowLocalhost: boolean; whois: (ip: string) => Promise<string | null>; ttlMs?: number }) {
    this.#allowedCaller = opts.allowedCaller.toLowerCase();
    this.#allowLocalhost = opts.allowLocalhost;
    this.#whois = opts.whois;
    this.#ttlMs = opts.ttlMs ?? 60_000;
  }

  async isAllowed(remoteAddress: string, now = Date.now()): Promise<boolean> {
    const ip = normalizeAddress(remoteAddress);
    if (ip === '127.0.0.1' || ip === '::1') return this.#allowLocalhost;
    const hit = this.#cache.get(ip);
    if (hit && now - hit.at < this.#ttlMs) return hit.allowed;
    const name = await this.#whois(ip);
    const allowed = name !== null && name.toLowerCase() === this.#allowedCaller;
    this.#cache.set(ip, { at: now, allowed });
    return allowed;
  }
}
