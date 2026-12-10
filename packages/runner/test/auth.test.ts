import { describe, expect, it } from 'vitest';
import { normalizeAddress, parseWhois, TailscaleCallerCheck, tokenMatches } from '../src/auth.ts';

describe('tokenMatches', () => {
  it('accepts only the exact bearer token', () => {
    const token = 'x'.repeat(40);
    expect(tokenMatches(`Bearer ${token}`, token)).toBe(true);
    expect(tokenMatches(`Bearer ${token}y`, token)).toBe(false);
    expect(tokenMatches(token, token)).toBe(false);
    expect(tokenMatches(undefined, token)).toBe(false);
  });
});

describe('normalizeAddress', () => {
  it('strips the IPv4-mapped prefix', () => {
    expect(normalizeAddress('::ffff:100.64.0.1')).toBe('100.64.0.1');
    expect(normalizeAddress('fd7a:115c:a1e0::1')).toBe('fd7a:115c:a1e0::1');
    expect(normalizeAddress(undefined)).toBe('');
  });
});

describe('parseWhois', () => {
  it('reads the node name from tailscale whois --json', () => {
    expect(parseWhois(JSON.stringify({ Node: { Name: 'hub.tail1234.ts.net.', ComputedName: 'hub' } }))).toBe('hub');
    expect(parseWhois('not json')).toBeNull();
    expect(parseWhois('{}')).toBeNull();
  });
});

describe('TailscaleCallerCheck', () => {
  it('allows only the configured node, case-insensitively, and caches lookups', async () => {
    let calls = 0;
    const check = new TailscaleCallerCheck({
      allowedCaller: 'Hub', allowLocalhost: false,
      whois: async ip => { calls++; return ip === '100.64.0.1' ? 'hub' : 'laptop'; },
    });
    expect(await check.isAllowed('::ffff:100.64.0.1')).toBe(true);
    expect(await check.isAllowed('100.64.0.1')).toBe(true);
    expect(calls).toBe(1);
    expect(await check.isAllowed('100.64.0.3')).toBe(false);
  });

  it('allows loopback only when configured', async () => {
    const whois = async () => null;
    expect(await new TailscaleCallerCheck({ allowedCaller: 'x', allowLocalhost: false, whois }).isAllowed('127.0.0.1')).toBe(false);
    expect(await new TailscaleCallerCheck({ allowedCaller: 'x', allowLocalhost: true, whois }).isAllowed('::1')).toBe(true);
  });

  it('refuses when whois cannot tell', async () => {
    expect(await new TailscaleCallerCheck({ allowedCaller: 'x', allowLocalhost: false, whois: async () => null }).isAllowed('100.1.2.3')).toBe(false);
  });
});
