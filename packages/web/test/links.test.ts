import { describe, expect, it } from 'vitest';
import {
  externalUrl, handleLinkClick, HOST_OPEN_WAIT_MS, hostOpener, iosMajor, linkAction, openOutsideWith, outsideMode, parseSafariLinks, SAFARI_WAIT_MS,
  safariUrl, safeUrl, windowsInstalledApp,
  type ClickInfo, type LinkDeps, type LinkEnv,
} from '../src/links.ts';

const ORIGIN = 'https://hub.tail1234.ts.net';
const IPHONE_17 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const IPHONE_16 = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const MAC = IPAD_DESKTOP;
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

const click = (over: Partial<ClickInfo> = {}): ClickInfo => ({
  href: 'https://example.com/page', target: '_blank', button: 0, modified: false, download: false, ...over,
});
const desktop: LinkEnv = { origin: ORIGIN, standalone: false, ios: null, safari: true };
const iosApp: LinkEnv = { origin: ORIGIN, standalone: true, ios: 17, safari: true };

describe('safeUrl', () => {
  it('keeps http, https, mailto and tel', () => {
    for (const u of ['http://example.com', 'https://example.com/a?b=c#d', 'mailto:user@example.com', 'tel:+61400000000', 'HTTPS://EXAMPLE.COM']) {
      expect(safeUrl(u)).toBe(u);
    }
  });
  it('keeps relative addresses', () => {
    for (const u of ['/threads/1', '#top', '?q=1', 'notes/a:b', './x', '']) expect(safeUrl(u)).toBe(u);
  });
  it('drops javascript:, data:, vbscript:, file: and other schemes', () => {
    for (const u of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:x', 'file:///etc/passwd', 'vscode://file/x', 'x-safari-https://example.com']) {
      expect(safeUrl(u)).toBe('');
    }
  });
  it('is not fooled by spaces or control characters in or before the scheme', () => {
    for (const u of [' javascript:alert(1)', '\tjavascript:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)', '\u0000javascript:x']) {
      expect(safeUrl(u)).toBe('');
    }
  });
});

describe('externalUrl', () => {
  it('is the URL for http and https on another origin', () => {
    expect(externalUrl('https://example.com/x', ORIGIN)?.href).toBe('https://example.com/x');
    expect(externalUrl('http://hub.tail1234.ts.net/x', ORIGIN)?.href).toBe('http://hub.tail1234.ts.net/x');
    expect(externalUrl('https://hub.tail1234.ts.net:8443/', ORIGIN)).not.toBeNull();
  });
  it('is null for same-origin links, mailto, tel and junk', () => {
    expect(externalUrl('/threads/1', ORIGIN)).toBeNull();
    expect(externalUrl(`${ORIGIN}/api/uploads/1`, ORIGIN)).toBeNull();
    expect(externalUrl('mailto:user@example.com', ORIGIN)).toBeNull();
    expect(externalUrl('tel:123', ORIGIN)).toBeNull();
    expect(externalUrl('http://[', ORIGIN)).toBeNull();
  });
});

describe('iosMajor', () => {
  it('reads the iPhone and iPad version', () => {
    expect(iosMajor(IPHONE_17, 5)).toBe(17);
    expect(iosMajor(IPHONE_16, 5)).toBe(16);
    expect(iosMajor('Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15', 5)).toBe(18);
  });
  it('counts an iPad asking for desktop sites as current, and a Mac as not iOS', () => {
    expect(iosMajor(IPAD_DESKTOP, 5)).toBe(Infinity);
    expect(iosMajor(MAC, 0)).toBeNull();
    expect(iosMajor(WINDOWS, 10)).toBeNull();
  });
});

describe('linkAction', () => {
  it('leaves same-origin links, mailto and tel to the browser', () => {
    expect(linkAction(click({ href: `${ORIGIN}/threads/1`, target: '' }), iosApp)).toBe('native');
    expect(linkAction(click({ href: 'mailto:user@example.com' }), iosApp)).toBe('native');
    expect(linkAction(click({ href: 'tel:123' }), iosApp)).toBe('native');
  });
  it('leaves modified and middle clicks and downloads to the browser', () => {
    expect(linkAction(click({ modified: true }), iosApp)).toBe('native');
    expect(linkAction(click({ button: 1 }), iosApp)).toBe('native');
    expect(linkAction(click({ download: true }), iosApp)).toBe('native');
  });
  it('opens the viewer for a link to an uploaded file, but not one a chip opens itself', () => {
    const up = `${ORIGIN}/api/uploads/up_0123456789abcdef`;
    for (const env of [desktop, iosApp]) expect(linkAction(click({ href: up, target: '' }), env)).toBe('viewer');
    expect(linkAction(click({ href: up, own: true }), iosApp)).toBe('native');
    expect(linkAction(click({ href: up, modified: true }), iosApp)).toBe('native');
    expect(linkAction(click({ href: up, download: true }), iosApp)).toBe('native');
    // Not an upload: another origin's, a different path, a malformed id.
    expect(linkAction(click({ href: 'https://example.com/api/uploads/up_0123456789abcdef' }), desktop)).toBe('native');
    expect(linkAction(click({ href: `${ORIGIN}/api/uploads`, target: '' }), desktop)).toBe('native');
    expect(linkAction(click({ href: `${ORIGIN}/api/uploads/up_XYZ`, target: '' }), desktop)).toBe('native');
  });
  it('lets a browser open target=_blank itself, and opens a new window for any other external link', () => {
    expect(linkAction(click(), desktop)).toBe('native');
    expect(linkAction(click({ target: '' }), desktop)).toBe('window');
    expect(linkAction(click({ target: '_self' }), desktop)).toBe('window');
  });
  it('hands external links to Safari from the iOS home-screen app', () => {
    expect(linkAction(click(), iosApp)).toBe('safari');
    expect(linkAction(click({ target: '' }), { ...iosApp, ios: Infinity })).toBe('safari');
    expect(linkAction(click(), { ...iosApp, ios: 15 })).toBe('safari');
  });
  it('does not on iOS 16, in Safari itself, or with the setting off', () => {
    expect(linkAction(click(), { ...iosApp, ios: 16 })).toBe('native');
    expect(linkAction(click(), { ...iosApp, standalone: false })).toBe('native');
    expect(linkAction(click(), { ...iosApp, safari: false })).toBe('native');
    expect(linkAction(click({ target: '' }), { ...iosApp, safari: false })).toBe('window');
  });
});

describe('handleLinkClick', () => {
  const setup = (env: LinkEnv, leaves: boolean) => {
    const went: string[] = [];
    const opened: string[] = [];
    const timers: { fn: () => void; ms: number }[] = [];
    const viewed: string[] = [];
    const deps: LinkDeps = {
      env: () => env, go: u => went.push(u), open: u => opened.push(u),
      leftSince: () => leaves, now: () => 0, later: (fn, ms) => timers.push({ fn, ms }), view: id => viewed.push(id),
    };
    return { deps, went, opened, timers, viewed };
  };

  it('goes to x-safari-https and does nothing more once Safari comes to the front', () => {
    const s = setup(iosApp, true);
    expect(handleLinkClick(click({ href: 'https://example.com/a?b=1' }), s.deps)).toBe(true);
    expect(s.went).toEqual(['x-safari-https://example.com/a?b=1']);
    expect(s.timers.map(t => t.ms)).toEqual([SAFARI_WAIT_MS]);
    s.timers[0]!.fn();
    expect(s.opened).toEqual([]);
  });
  it('opens the link the usual way when Safari does not come to the front', () => {
    const s = setup(iosApp, false);
    handleLinkClick(click({ href: 'http://example.com/' }), s.deps);
    expect(s.went).toEqual(['x-safari-http://example.com/']);
    s.timers[0]!.fn();
    expect(s.opened).toEqual(['http://example.com/']);
  });
  it('opens a new window for an external link without target=_blank', () => {
    const s = setup(desktop, false);
    expect(handleLinkClick(click({ target: '' }), s.deps)).toBe(true);
    expect(s.opened).toEqual(['https://example.com/page']);
    expect(s.went).toEqual([]);
  });
  it('opens the viewer on an upload link', () => {
    const s = setup(iosApp, false);
    expect(handleLinkClick(click({ href: `${ORIGIN}/api/uploads/up_00000000000000ff` }), s.deps)).toBe(true);
    expect(s.viewed).toEqual(['up_00000000000000ff']);
    expect([...s.opened, ...s.went]).toEqual([]);
  });
  it('leaves the rest to the browser', () => {
    const s = setup(desktop, false);
    expect(handleLinkClick(click(), s.deps)).toBe(false);
    expect(handleLinkClick(click({ href: `${ORIGIN}/x`, target: '' }), s.deps)).toBe(false);
    expect([...s.opened, ...s.went]).toEqual([]);
  });
});

describe('openOutsideWith', () => {
  const setup = (env: LinkEnv, leaves: boolean) => {
    const went: string[] = [];
    const opened: string[] = [];
    const timers: (() => void)[] = [];
    const deps: LinkDeps = {
      env: () => env, go: u => went.push(u), open: u => opened.push(u),
      leftSince: () => leaves, now: () => 0, later: fn => timers.push(fn), view: () => {},
    };
    return { deps, went, opened, timers };
  };
  it('hands a file of this origin to Safari from the iOS home-screen app, with the usual way after the wait', () => {
    const s = setup(iosApp, false);
    openOutsideWith('/api/uploads/up_0123456789abcdef', s.deps);
    expect(s.went).toEqual([`x-safari-${ORIGIN}/api/uploads/up_0123456789abcdef`]);
    expect(s.opened).toEqual([]);
    s.timers[0]!();
    expect(s.opened).toEqual([`${ORIGIN}/api/uploads/up_0123456789abcdef`]);
  });
  it('does nothing more once Safari comes to the front', () => {
    const s = setup(iosApp, true);
    openOutsideWith('/api/uploads/up_0123456789abcdef', s.deps);
    s.timers[0]!();
    expect(s.opened).toEqual([]);
  });
  it('opens a new tab elsewhere, and on iOS 16 or with the setting off', () => {
    for (const env of [desktop, { ...iosApp, ios: 16 }, { ...iosApp, safari: false }, { ...iosApp, standalone: false }]) {
      const s = setup(env, false);
      openOutsideWith('/api/uploads/up_0123456789abcdef', s.deps);
      expect(s.opened).toEqual([`${ORIGIN}/api/uploads/up_0123456789abcdef`]);
      expect(s.went).toEqual([]);
      expect(outsideMode(env)).toBe('tab');
    }
    expect(outsideMode(iosApp)).toBe('safari');
  });
});

describe('safariUrl and parseSafariLinks', () => {
  it('prefixes the scheme', () => {
    expect(safariUrl(new URL('https://example.com/x'))).toBe('x-safari-https://example.com/x');
  });
  it('is on unless stored off', () => {
    expect(parseSafariLinks(undefined)).toBe(true);
    expect(parseSafariLinks('junk')).toBe(true);
    expect(parseSafariLinks(false)).toBe(false);
  });
});

describe('the app installed on a Windows PC', () => {
  const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36';
  const pcApp: LinkEnv = { ...desktop, standalone: true, hostOpen: true };

  describe('windowsInstalledApp', () => {
    it('is the app in its own window (standalone or window-controls-overlay) on Windows', () => {
      expect(windowsInstalledApp({ standalone: true, overlay: false, ua: WINDOWS, platform: 'Win32' })).toBe(true);
      expect(windowsInstalledApp({ standalone: false, overlay: true, ua: WINDOWS, platform: 'Windows' })).toBe(true);
      // The platform alone is enough when the user agent is reduced.
      expect(windowsInstalledApp({ standalone: true, overlay: false, ua: 'Mozilla/5.0', platform: 'Windows' })).toBe(true);
    });
    it('is not a browser tab on Windows', () => {
      expect(windowsInstalledApp({ standalone: false, overlay: false, ua: WINDOWS, platform: 'Win32' })).toBe(false);
    });
    it('is not a phone or tablet home-screen app, or an installed app on a Mac', () => {
      expect(windowsInstalledApp({ standalone: true, overlay: false, ua: IPHONE_17, platform: 'iPhone' })).toBe(false);
      expect(windowsInstalledApp({ standalone: true, overlay: false, ua: IPAD_DESKTOP, platform: 'MacIntel' })).toBe(false);
      expect(windowsInstalledApp({ standalone: true, overlay: false, ua: ANDROID, platform: 'Linux armv81' })).toBe(false);
      expect(windowsInstalledApp({ standalone: true, overlay: false, ua: MAC, platform: 'MacIntel' })).toBe(false);
    });
  });

  describe('linkAction', () => {
    it('sends every external link to the PC, target=_blank included', () => {
      expect(linkAction(click(), pcApp)).toBe('host');
      expect(linkAction(click({ target: '' }), pcApp)).toBe('host');
    });
    it('leaves same-origin links, uploads, mailto, modified clicks and downloads as they were', () => {
      expect(linkAction(click({ href: `${ORIGIN}/threads/1`, target: '' }), pcApp)).toBe('native');
      expect(linkAction(click({ href: `${ORIGIN}/api/uploads/up_0123456789abcdef`, target: '' }), pcApp)).toBe('viewer');
      expect(linkAction(click({ href: 'mailto:user@example.com' }), pcApp)).toBe('native');
      expect(linkAction(click({ modified: true }), pcApp)).toBe('native');
      expect(linkAction(click({ download: true }), pcApp)).toBe('native');
    });
    it('does not change phones, the iOS app or browser tabs (hostOpen false or absent)', () => {
      expect(linkAction(click(), { ...desktop, hostOpen: false })).toBe('native');
      expect(linkAction(click({ target: '' }), { ...desktop, hostOpen: false })).toBe('window');
      expect(linkAction(click(), iosApp)).toBe('safari');
      expect(linkAction(click(), { ...iosApp, hostOpen: false })).toBe('safari');
    });
  });

  describe('opening through the runner', () => {
    const setup = (env: LinkEnv, hostOpen: (url: string) => Promise<boolean>) => {
      const opened: string[] = [];
      const went: string[] = [];
      const asked: string[] = [];
      const deps: LinkDeps = {
        env: () => env, go: u => went.push(u), open: u => opened.push(u), leftSince: () => false, now: () => 0,
        later: () => {}, view: () => {}, hostOpen: u => { asked.push(u); return hostOpen(u); },
      };
      return { deps, opened, went, asked };
    };
    const settle = () => new Promise(r => setTimeout(r, 0));

    it('asks the runner, and opens nothing itself when the runner did', async () => {
      const s = setup(pcApp, async () => true);
      expect(handleLinkClick(click({ href: 'https://example.com/a?b=1' }), s.deps)).toBe(true);
      await settle();
      expect(s.asked).toEqual(['https://example.com/a?b=1']);
      expect([...s.opened, ...s.went]).toEqual([]);
    });
    it('falls back to a new window when the runner could not, or the request failed', async () => {
      for (const fail of [async () => false, () => Promise.reject(new Error('offline'))]) {
        const s = setup(pcApp, fail);
        handleLinkClick(click(), s.deps);
        await settle();
        expect(s.opened).toEqual(['https://example.com/page']);
      }
    });
    it('Open in browser (openOutsideWith) also goes through the runner, with the same fallback', async () => {
      const ok = setup(pcApp, async () => true);
      openOutsideWith('/api/files/sh_1', ok.deps);
      await settle();
      expect(ok.asked).toEqual([`${ORIGIN}/api/files/sh_1`]);
      expect(ok.opened).toEqual([]);
      const bad = setup(pcApp, async () => false);
      openOutsideWith('/api/files/sh_1', bad.deps);
      await settle();
      expect(bad.opened).toEqual([`${ORIGIN}/api/files/sh_1`]);
    });
    it('never asks the runner outside the Windows app', async () => {
      const s = setup(desktop, async () => true);
      handleLinkClick(click({ target: '' }), s.deps);
      openOutsideWith('/x', s.deps);
      await settle();
      expect(s.asked).toEqual([]);
      expect(s.opened).toEqual(['https://example.com/page', `${ORIGIN}/x`]);
    });
  });

  describe('hostOpener', () => {
    it('posts the address to /api/open-url and is true only on success', async () => {
      const calls: { url: string; init: RequestInit }[] = [];
      const ok = hostOpener(async (url, init) => { calls.push({ url, init }); return new Response('{}', { status: 200 }); });
      expect(await ok('https://example.com/')).toBe(true);
      expect(calls[0]!.url).toBe('/api/open-url');
      expect(calls[0]!.init.method).toBe('POST');
      expect((calls[0]!.init.headers as Record<string, string>)['x-switchboard-client']).toBe('web');
      expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ url: 'https://example.com/' });
      expect(await hostOpener(async () => new Response('{}', { status: 404 }))('https://example.com/')).toBe(false);
      expect(await hostOpener(async () => { throw new TypeError('network'); })('https://example.com/')).toBe(false);
    });
    it('gives up in time for the fallback to open a window from the click', async () => {
      expect(HOST_OPEN_WAIT_MS).toBeLessThan(5000);
      const never = hostOpener((_u, init) => new Promise((_, reject) => {
        init.signal!.addEventListener('abort', () => reject(new DOMException('timed out', 'TimeoutError')));
      }), 20);
      expect(await never('https://example.com/')).toBe(false);
    });
  });
});
