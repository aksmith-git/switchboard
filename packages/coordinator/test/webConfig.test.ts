import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCoordinatorConfig, webDirFor } from '../src/config.ts';

const minimal = {
  allowedLogins: ['user@example.com'],
  machines: { mac: { url: 'ws://127.0.0.1:7710', token: 'm'.repeat(40) } },
};

describe('coordinator config: the web app', () => {
  it('uses the configured folder', () => {
    expect(webDirFor(parseCoordinatorConfig({ ...minimal, webDir: '/srv/switchboard-web' }), '/unused')).toBe('/srv/switchboard-web');
  });

  it('defaults to the built web package when it exists, else none', () => {
    const built = mkdtempSync(join(tmpdir(), 'sb-dist-'));
    expect(webDirFor(parseCoordinatorConfig(minimal), built)).toBeNull();
    mkdirSync(built, { recursive: true });
    writeFileSync(join(built, 'index.html'), '<!doctype html>');
    expect(webDirFor(parseCoordinatorConfig(minimal), built)).toBe(built);
  });
});
