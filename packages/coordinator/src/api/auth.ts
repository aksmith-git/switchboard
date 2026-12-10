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
