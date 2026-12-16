import { ApiError } from '../errors.ts';

/** The header `tailscale serve` adds with the tailnet user's login, for example user@example.com. */
export const LOGIN_HEADER = 'tailscale-user-login';

/**
 * Throws unless the request came through `tailscale serve` from an allowed login (compared case-insensitively).
 * The coordinator listens on 127.0.0.1, so only serve (or a process on the Mac itself) can reach it.
 */
export function checkLogin(header: string | string[] | undefined, allowedLogins: string[]): string {
  const login = (Array.isArray(header) ? header[0] : header)?.trim();
  if (!login) throw new ApiError(401, 'not_signed_in', 'open Switchboard through its tailnet address (tailscale serve)');
  const wanted = login.toLowerCase();
  if (!allowedLogins.some(a => a.trim().toLowerCase() === wanted)) {
    throw new ApiError(403, 'forbidden', 'this Tailscale login may not use Switchboard');
  }
  return login;
}

const LOOPBACK_PEERS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);
/** Headers a proxy adds: a request carrying one came through something else (tailscale serve, a tunnel, a proxy). */
const PROXY_HEADERS = [LOGIN_HEADER, 'x-forwarded-for', 'x-forwarded-host', 'forwarded', 'x-real-ip'];

const first = (h: string | string[] | undefined): string | undefined => (Array.isArray(h) ? h[0] : h)?.trim();
const hostName = (host: string): string => host.toLowerCase().replace(/:\d+$/, '');

const notLocal = (): ApiError => new ApiError(403, 'forbidden',
  'this Switchboard is set up for this computer only: open http://127.0.0.1 at its port in a browser on this computer (npm run setup -- tailnet lets in your other devices)');

/**
 * The "access": "local" check (coordinator config): only a browser or script on this computer, talking to the
 * coordinator directly. Refused: a peer that is not loopback; anything a proxy forwarded (tailscale serve, funnel, a
 * tunnel or reverse proxy all add one of PROXY_HEADERS); a Host other than 127.0.0.1, localhost or [::1] (DNS
 * rebinding); and an Origin that is not this same address (another web site's page in the same browser). As in tailnet
 * mode, any program running on this computer as any user can reach 127.0.0.1, so this is for a computer only you use.
 */
export function checkLocal(req: { headers: Record<string, string | string[] | undefined>; socket: { remoteAddress?: string } }): string {
  if (!LOOPBACK_PEERS.has(req.socket.remoteAddress ?? '')) throw notLocal();
  if (PROXY_HEADERS.some(h => req.headers[h] !== undefined)) throw notLocal();
  const host = first(req.headers.host);
  if (!host || !LOOPBACK_NAMES.has(hostName(host))) throw notLocal();
  const origin = first(req.headers.origin);
  if (origin !== undefined && origin.toLowerCase() !== `http://${host.toLowerCase()}`) throw notLocal();
  return 'local';
}
