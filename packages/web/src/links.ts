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
}

export interface ClickInfo {
  href: string;
  target: string;
  button: number;
  modified: boolean;
  download: boolean;
}

/**
 * What a click on a link does:
 * - 'native': the browser handles it (same-origin, mailto, tel, a modified or middle click, a download, an external
 *   link that already opens in a new tab);
 * - 'window': open in a new browsing context with window.open (an external link without target=_blank);
 * - 'safari': hand over to Safari (the iOS home-screen app).
 */
export function linkAction(click: ClickInfo, env: LinkEnv): 'native' | 'window' | 'safari' {
  if (click.button !== 0 || click.modified || click.download) return 'native';
  if (!externalUrl(click.href, env.origin)) return 'native';
  if (env.standalone && env.safari && env.ios !== null && iosTakesSafariScheme(env.ios)) return 'safari';
  return click.target === '_blank' ? 'native' : 'window';
}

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
}

/** Opens a clicked link: true when it did so itself, and the caller prevents the browser's default. */
export function handleLinkClick(click: ClickInfo, deps: LinkDeps): boolean {
  const action = linkAction(click, deps.env());
  if (action === 'native') return false;
  if (action === 'window') {
    deps.open(click.href);
    return true;
  }
  const at = deps.now();
  deps.go(safariUrl(new URL(click.href)));
  deps.later(() => { if (!deps.leftSince(at)) deps.open(click.href); }, SAFARI_WAIT_MS);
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
  };
}

/** Listens for link clicks on the whole document (capture phase), for links rendered now and later. */
export function installExternalLinks(env: () => LinkEnv): () => void {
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
  };
  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    const click = clickInfo(e);
    if (click && handleLinkClick(click, deps)) e.preventDefault();
  };
  document.addEventListener('click', onClick, true);
  return () => {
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
