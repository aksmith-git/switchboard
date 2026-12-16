// Links in chat open outside the app (tested in links.test.ts and e2e/links.spec.ts).
//
// Every link renders with target=_blank and rel="noopener noreferrer" (Markdown.tsx), and one click listener on the
// document (installExternalLinks, from main.tsx) covers links rendered later by live updates. Same-origin links are
// left alone, so in-app links keep working.
//
// iOS: the home-screen app opens target=_blank links in an in-app browser sheet over the app, not in Safari, and no
// web API asks for Safari. iOS 17 and later (and iOS 15) do open the undocumented x-safari-https:// address in Safari,
// so the iOS home-screen app hands external links over as that. If Safari does not come to the front in time (the
// scheme is not handled), the link opens the usual way instead. Settings → Appearance → "Open links in Safari" turns
// this off. iOS 16 never gets the scheme: there, links open in the in-app sheet, which keeps the app as it was.
//
// Windows: the app installed from Chrome (or Edge) opens every link in that browser, whatever the PC's default browser
// is. So there (and only there: an installed app on a Windows PC, hostOpen) external links and Open in browser go to
// POST /api/open-url, and the Switchboard runner on that same PC opens them in its default browser. If that fails or
// takes too long (no runner on this PC, an old runner, offline), the link opens the usual way. Phones, tablets and
// browser tabs are unchanged.
//
// A link to an uploaded file (/api/uploads/<id>, in a reply) opens the file viewer (viewer.ts) instead, and the
// attachment chips open it themselves (data-viewer). The viewer's Open in Safari goes through openOutside.

import { uploadIdOf } from './viewer.ts';
import { CLIENT_HEADER, WEB_CLIENT } from '@switchboard/protocol';

/** The schemes a link in chat may use: anything else renders as plain text (react-markdown's urlTransform). */
const SAFE_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:']);

/**
 * The address a markdown link or image may point at: http, https, mailto and tel, or a relative address; anything
 * else (javascript:, data:, vbscript:, file:, …) becomes ''. Control characters and spaces before the scheme do not
 * hide one.
 */
export function safeUrl(url: string): string {
  // eslint-disable-next-line no-control-regex
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url.replace(/[\u0000-\u0020\u007f]+/g, ''));
  // No scheme (letters, then a colon before any /, ? or #): a relative address.
  if (!scheme) return url;
  return SAFE_SCHEMES.has(`${scheme[1]!.toLowerCase()}:`) ? url : '';
}

/** The http(s) address a link leaves the app for, or null for a same-origin link, mailto, tel and anything else. */
export function externalUrl(href: string, origin: string): URL | null {
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return url.origin === origin ? null : url;
}

/** The address that opens a URL in Safari from the iOS home-screen app. */
export const safariUrl = (url: URL): string => `x-safari-${url.href}`;

/**
 * The iOS major version from the user agent: null when not iOS. An iPad asking for desktop sites says "Macintosh" and
 * hides its version; it is told apart by touch, and counted as current (Infinity).
 */
export function iosMajor(ua: string, maxTouchPoints: number): number | null {
  const m = /\b(?:iPhone|iPad|iPod)\b.*? OS (\d+)_/.exec(ua);
  if (m) return Number(m[1]);
  if (/\bMacintosh\b/.test(ua) && maxTouchPoints > 1) return Infinity;
  return null;
}

/** iOS versions whose Safari takes x-safari-https:// (not 16; 15 does, as reported). */
export const iosTakesSafariScheme = (major: number): boolean => major === 15 || major >= 17;

export interface LinkEnv {
  origin: string;
  /** The home-screen app (display-mode standalone, or navigator.standalone). */
  standalone: boolean;
  ios: number | null;
  /** Settings → Appearance → "Open links in Safari". */
  safari: boolean;
  /** The app installed on a Windows PC (windowsInstalledApp): links open through the PC's runner, in its default browser. */
  hostOpen?: boolean;
}

export interface ClickInfo {
  href: string;
  target: string;
  button: number;
  modified: boolean;
  download: boolean;
  /** The link opens the viewer itself (an attachment chip, data-viewer): the listener leaves it alone. */
  own?: boolean;
}

/**
 * What a click on a link does:
 * - 'native': the browser handles it (same-origin, mailto, tel, a modified or middle click, a download, an external
 *   link that already opens in a new tab);
 * - 'window': open in a new browsing context with window.open (an external link without target=_blank);
 * - 'safari': hand over to Safari (the iOS home-screen app);
 * - 'host': the PC's default browser, through its runner (the app installed on Windows), even for target=_blank;
 * - 'viewer': a link to an uploaded file opens the file viewer.
 */
export function linkAction(click: ClickInfo, env: LinkEnv): 'native' | 'window' | 'safari' | 'host' | 'viewer' {
  if (click.button !== 0 || click.modified || click.download || click.own) return 'native';
  if (uploadIdOf(click.href, env.origin)) return 'viewer';
  if (!externalUrl(click.href, env.origin)) return 'native';
  if (env.hostOpen) return 'host';
  if (outsideMode(env) === 'safari') return 'safari';
  return click.target === '_blank' ? 'native' : 'window';
}

/** How a page leaves the app: handed to Safari (the iOS home-screen app, when it takes the scheme) or a new tab. */
export const outsideMode = (env: LinkEnv): 'safari' | 'tab' =>
  (env.standalone && env.safari && env.ios !== null && iosTakesSafariScheme(env.ios) ? 'safari' : 'tab');

/** How long Safari has to come to the front before the link opens the usual way. */
export const SAFARI_WAIT_MS = 1200;

export interface LinkDeps {
  env: () => LinkEnv;
  /** Goes to an address in this window (the x-safari scheme leaves the page as it is). */
  go: (url: string) => void;
  open: (url: string) => void;
  /** Whether the app went to the background (Safari came to the front) since this time. */
  leftSince: (t: number) => boolean;
  now: () => number;
  later: (fn: () => void, ms: number) => void;
  /** Opens the viewer on an upload. */
  view: (uploadId: string) => void;
  /** Asks the PC's runner to open an address in its default browser: true when it did (hostOpener). */
  hostOpen?: (url: string) => Promise<boolean>;
}

/**
 * Opens an address outside the app: in Safari from the iOS home-screen app (the usual way if Safari does not come to
 * the front in time), elsewhere in a new browsing context. A relative address is this origin's.
 */
export function openOutsideWith(href: string, deps: LinkDeps): void {
  const env = deps.env();
  const url = new URL(href, env.origin);
  if (env.hostOpen && deps.hostOpen) {
    // The usual way when the runner cannot: still inside the click's user activation, as hostOpener gives up in time.
    const fallback = () => deps.open(url.href);
    deps.hostOpen(url.href).then(ok => { if (!ok) fallback(); }, fallback);
    return;
  }
  if (outsideMode(env) === 'tab') { deps.open(url.href); return; }
  const at = deps.now();
  deps.go(safariUrl(url));
  deps.later(() => { if (!deps.leftSince(at)) deps.open(url.href); }, SAFARI_WAIT_MS);
}

/** Opens a clicked link: true when it did so itself, and the caller prevents the browser's default. */
export function handleLinkClick(click: ClickInfo, deps: LinkDeps): boolean {
  const action = linkAction(click, deps.env());
  if (action === 'native') return false;
  if (action === 'window') {
    deps.open(click.href);
    return true;
  }
  if (action === 'viewer') {
    deps.view(uploadIdOf(click.href, deps.env().origin)!);
    return true;
  }
  openOutsideWith(click.href, deps);
  return true;
}

/** The link a click landed on, as ClickInfo; null when it is not on a link. */
function clickInfo(e: MouseEvent): ClickInfo | null {
  const start = e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement ?? null;
  const a = start?.closest('a[href]');
  if (!(a instanceof HTMLAnchorElement)) return null;
  return {
    href: a.href, target: a.target, button: e.button,
    modified: e.metaKey || e.ctrlKey || e.shiftKey || e.altKey, download: a.hasAttribute('download'),
    own: a.hasAttribute('data-viewer'),
  };
}

/** The listener's dependencies once installed: openOutside uses them. */
let installed: LinkDeps | null = null;

/** Opens an address outside the app (the viewer's Open in Safari): see openOutsideWith. */
export function openOutside(href: string): void {
  if (installed) openOutsideWith(href, installed);
  else window.open(new URL(href, location.origin).href, '_blank', 'noopener,noreferrer');
}

/** The link settings now (the viewer's buttons), or null before installExternalLinks. */
export const linkEnv = (): LinkEnv | null => installed?.env() ?? null;

/**
 * How long the runner has to say it opened the address. Chrome lets a click open a window for 5 s; the fallback's
 * window.open must stay inside that.
 */
export const HOST_OPEN_WAIT_MS = 2500;

/**
 * POST /api/open-url with a time limit: true when the runner on this PC opened the address, false on any failure (no
 * runner on this PC, an old one, offline, a timeout), so the caller opens it the usual way.
 */
export function hostOpener(fetchFn: (url: string, init: RequestInit) => Promise<Response>, waitMs = HOST_OPEN_WAIT_MS): (url: string) => Promise<boolean> {
  return async url => {
    try {
      const res = await fetchFn('/api/open-url', {
        method: 'POST', headers: { 'content-type': 'application/json', [CLIENT_HEADER]: WEB_CLIENT }, body: JSON.stringify({ url }),
        signal: AbortSignal.timeout(waitMs),
      });
      return res.ok;
    } catch {
      return false;
    }
  };
}

/**
 * The app installed on a Windows PC (from Chrome or Edge): it runs in its own window (display-mode standalone or
 * window-controls-overlay), and the browser says Windows. A phone, a tablet or a browser tab is not.
 */
export function windowsInstalledApp(o: { standalone: boolean; overlay: boolean; ua: string; platform: string }): boolean {
  if (!o.standalone && !o.overlay) return false;
  if (/\b(Android|iPhone|iPad|iPod|Mobile)\b/.test(o.ua)) return false;
  return /\bWindows NT\b/.test(o.ua) || /^win/i.test(o.platform);
}

/** Whether this window is the app installed on a Windows PC (windowsInstalledApp, from the browser). */
export function isWindowsInstalledApp(): boolean {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return windowsInstalledApp({
    standalone: matchMedia('(display-mode: standalone)').matches,
    overlay: matchMedia('(display-mode: window-controls-overlay)').matches,
    ua: navigator.userAgent,
    platform: nav.userAgentData?.platform ?? navigator.platform ?? '',
  });
}

/**
 * Listens for link clicks on the whole document (capture phase), for links rendered now and later. view opens the
 * viewer on an upload.
 */
export function installExternalLinks(env: () => LinkEnv, view: (uploadId: string) => void): () => void {
  let left = -Infinity;
  const leave = () => { left = performance.now(); };
  const onVisibility = () => { if (document.visibilityState === 'hidden') leave(); };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', leave);
  window.addEventListener('blur', leave);
  const deps: LinkDeps = {
    env,
    go: url => { location.href = url; },
    open: url => { window.open(url, '_blank', 'noopener,noreferrer'); },
    leftSince: t => left >= t || document.visibilityState === 'hidden',
    now: () => performance.now(),
    later: (fn, ms) => { setTimeout(fn, ms); },
    view,
    hostOpen: hostOpener((u, init) => fetch(u, init)),
  };
  installed = deps;
  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    const click = clickInfo(e);
    if (click && handleLinkClick(click, deps)) e.preventDefault();
  };
  document.addEventListener('click', onClick, true);
  return () => {
    if (installed === deps) installed = null;
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', leave);
    window.removeEventListener('blur', leave);
  };
}

/** Settings → Appearance → "Open links in Safari": on unless turned off. */
export const parseSafariLinks = (raw: unknown): boolean => raw !== false;

/** Whether this is the home-screen app. */
export function isStandalone(): boolean {
  return matchMedia('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}
