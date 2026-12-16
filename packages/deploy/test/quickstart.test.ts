import { describe, expect, it } from 'vitest';
import { appAddress, backupName, machineNameFrom, webBuildStale } from '../src/quickstart.ts';

describe('machineNameFrom', () => {
  it('makes a machine name from the computer\'s host name', () => {
    expect(machineNameFrom('Sams-MacBook-Pro.local')).toBe('sams-macbook-pro');
    expect(machineNameFrom('DESKTOP_AB12')).toBe('desktop-ab12');
    expect(machineNameFrom('box')).toBe('box');
    expect(machineNameFrom('a'.repeat(40))).toBe('a'.repeat(32));
    expect(machineNameFrom('---')).toBe('hub');
    expect(machineNameFrom('')).toBe('hub');
  });
});

describe('appAddress', () => {
  it('is the local address in local mode, else the tailnet address', () => {
    expect(appAddress({ access: 'local', listen: '127.0.0.1:17700' })).toBe('http://127.0.0.1:17700');
    expect(appAddress({ vapid: { subject: 'https://hub.tail1234.ts.net' } })).toBe('https://hub.tail1234.ts.net');
    expect(appAddress({ publicUrl: 'https://other.example', vapid: { subject: 'https://hub.tail1234.ts.net' } })).toBe('https://other.example');
    expect(appAddress({ vapid: { subject: 'mailto:switchboard@localhost' } })).toBeNull();
    expect(appAddress({})).toBeNull();
  });
});

describe('webBuildStale', () => {
  it('rebuilds with no build, or when a source is newer than it', () => {
    expect(webBuildStale(null, 0)).toBe(true);
    expect(webBuildStale(100, 200)).toBe(true);
    expect(webBuildStale(200, 100)).toBe(false);
  });
});

describe('backupName', () => {
  it('never picks a name that exists', () => {
    expect(backupName('/x/runner.json', () => false)).toBe('/x/runner.json.bak');
    const taken = new Set(['/x/runner.json.bak', '/x/runner.json.bak-2']);
    expect(backupName('/x/runner.json', p => taken.has(p))).toBe('/x/runner.json.bak-3');
  });
});
