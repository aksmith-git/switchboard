import { afterEach, describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION, type ReplyErr } from '@switchboard/protocol';
import { checkOpenUrl, openCommand, urlOpener } from '../src/openUrl.ts';
import { startRunner, TestClient, type Harness } from './harness.ts';

describe('checkOpenUrl', () => {
  it('keeps http and https addresses as URL serialises them', () => {
    expect(checkOpenUrl('https://example.com/a?b=c&d=e#f')).toBe('https://example.com/a?b=c&d=e#f');
    expect(checkOpenUrl('http://example.com')).toBe('http://example.com/');
    expect(checkOpenUrl('HTTPS://Example.com/x%20y')).toBe('https://example.com/x%20y');
    // Characters cmd.exe would treat specially are harmless here: no shell ever sees them.
    expect(checkOpenUrl('https://example.com/?q=a|b^c&d=%PATH%')).toBe('https://example.com/?q=a|b^c&d=%PATH%');
  });

  it('refuses other schemes, credentials, and anything that could split or change the argument', () => {
    for (const bad of [
      'file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'mailto:user@example.com', 'ms-settings:', 'C:\\Windows',
      'https://user:pass@example.com/', 'https://example.com/a b', 'https://example.com/"&calc', 'https://example.com/\tx',
      'https://example.com/\nx', ' https://example.com/', 'https://example.com/<x>', 'https://example.com\\..\\x', '',
      `https://example.com/${'a'.repeat(2100)}`, '--help', '-n https://example.com',
    ]) {
      expect(() => checkOpenUrl(bad), bad).toThrow();
    }
  });
});

describe('openCommand', () => {
  it('hands the address to the OS URL handler as one argument, with no shell', () => {
    expect(openCommand('win32', 'https://example.com/', 'C:\\Windows'))
      .toEqual({ file: 'C:\\Windows\\System32\\rundll32.exe', args: ['url.dll,FileProtocolHandler', 'https://example.com/'] });
    expect(openCommand('darwin', 'https://example.com/')).toEqual({ file: '/usr/bin/open', args: ['https://example.com/'] });
    expect(openCommand('linux', 'https://example.com/')).toEqual({ file: 'xdg-open', args: ['https://example.com/'] });
  });

  it('urlOpener launches only checked addresses', async () => {
    const launched: [string, string[]][] = [];
    const open = urlOpener('win32', async (file, args) => { launched.push([file, args]); });
    await open('https://example.com/x');
    await expect(open('file:///etc/passwd')).rejects.toThrow();
    expect(launched).toHaveLength(1);
    expect(launched[0]![1]).toEqual(['url.dll,FileProtocolHandler', 'https://example.com/x']);
  });
});

describe('runner server: openUrl', () => {
  let h: Harness | null = null;
  afterEach(async () => { await h?.close(); h = null; });

  it('lists open-url in its hello and opens a checked address', async () => {
    const opened: string[] = [];
    h = await startRunner({ openUrl: urlOpener('win32', async (_file, args) => { opened.push(args[1]!); }) });
    const c = await TestClient.connect(h.wsUrl);
    const hello = await c.call<{ features?: string[] }>('hello', { protocolVersion: PROTOCOL_VERSION });
    expect(hello.features).toContain('open-url');
    expect(await c.call('openUrl', { url: 'https://example.com/page' })).toEqual({});
    const bad = await c.request('openUrl', { url: 'file:///etc/passwd' });
    expect((bad as ReplyErr).error.code).toBe('bad_request');
    const extra = await c.request('openUrl', { url: 'https://example.com/', args: ['x'] });
    expect((extra as ReplyErr).error.code).toBe('bad_request');
    expect(opened).toEqual(['https://example.com/page']);
  });

  it('without an opener, does not list open-url and refuses the op', async () => {
    h = await startRunner();
    const c = await TestClient.connect(h.wsUrl);
    const hello = await c.call<{ features?: string[] }>('hello', { protocolVersion: PROTOCOL_VERSION });
    expect(hello.features).not.toContain('open-url');
    const r = await c.request('openUrl', { url: 'https://example.com/' });
    expect((r as ReplyErr).error.code).toBe('bad_request');
  });
});
