// The file viewer (components/Viewer.tsx; tested in viewer.test.ts and e2e/viewer.spec.ts).
//
// Tapping an attachment (a chip under a message or in the composer, a link to an upload in a reply) opens the file
// over the app instead of going to it: in the iOS home-screen app, going to a file leaves no way back to the app.
// Images show in the viewer; any other file shows as a card. Either way there is a large Close, Escape, a swipe down
// (or in from the left edge) and the back button or gesture, and the app under it stays exactly as it was. Open in
// Safari (Open in browser elsewhere) hands the file to the browser the way links.ts does with links, Share gives the
// file itself to the share sheet (Save to Files, Save Image, AirDrop), and Download saves it.
//
// The file's address needs nothing but the Tailscale login (docs/notes/api.md, "Access"), which tailscale serve adds
// for every app on the device, so Safari opens the same address the app does: there is no token to put in it.

import { showsThumb } from './attachments.ts';
import { EDGE } from './navAnim.ts';

export interface ViewerItem {
  /** /api/uploads/<id>, or an object URL (a chip still in the composer, an exported thread). */
  url: string;
  name: string;
  /** '' when not known. */
  mime: string;
  /** Bytes; null when not known. */
  size: number | null;
  /** The file itself, when it is already in memory (an export): Share sends it at once. */
  blob?: Blob;
  /** The viewer revokes url when it is done with it (an export's object URL). */
  owned?: boolean;
}

const UPLOAD_PATH = /^\/api\/uploads\/(up_[0-9a-f]{16})$/;

/** The upload a link points at (same origin, /api/uploads/<id>), or null. */
export function uploadIdOf(href: string, origin: string): string | null {
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  return UPLOAD_PATH.exec(url.pathname)?.[1] ?? null;
}

/** A file a task shared (the share_file tool): /api/files/<id>, served by the coordinator from the task's machine. */
const SHARE_PATH = /^\/api\/files\/sf_[A-Za-z0-9_-]{32}$/;

export const shareUrl = (id: string): string => `/api/files/${id}`;

/** A shared file's card as a viewer item (its mime has no charset: the viewer only tests the type). */
export const shareItem = (f: { shareId: string; name: string; mime: string; size: number }): ViewerItem =>
  ({ url: shareUrl(f.shareId), name: f.name, mime: f.mime.split(';')[0]!.trim().toLowerCase(), size: f.size });

/** What a shared file's Open does: images in the viewer over the app; PDF, text and HTML in the browser (the viewer would only show a card); anything else in the viewer's card, which saves it. */
export function shareOpenMode(f: { mime: string; inline: boolean }): 'viewer' | 'outside' {
  return f.inline && !f.mime.startsWith('image/svg') && !showsThumb(f.mime.split(';')[0]!) ? 'outside' : 'viewer';
}

export const uploadUrl = (id: string): string => `/api/uploads/${id}`;

/** A sent or uploaded attachment as a viewer item. */
export const uploadItem = (u: { id: string; name: string; mime: string; size: number }): ViewerItem =>
  ({ url: uploadUrl(u.id), name: u.name, mime: u.mime, size: u.size });

/** An image the viewer draws (the types every browser shows: not HEIC or SVG). */
export const isImage = (item: ViewerItem): boolean => showsThumb(item.mime);

/** An object URL: only this page can open it. */
export const isLocal = (item: ViewerItem): boolean => item.url.startsWith('blob:');

/** Where Download goes: an upload as an attachment (?download=1, so an image or PDF saves instead of showing). */
export function downloadHref(item: ViewerItem): string {
  if (isLocal(item)) return item.url;
  return UPLOAD_PATH.test(item.url) || SHARE_PATH.test(item.url) ? `${item.url}?download=1` : item.url;
}

/** The name in a Content-Disposition header (filename*=UTF-8''… first, then filename="…"), or null. */
export function dispositionName(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  if (star) {
    try {
      return decodeURIComponent(star[1]!.trim());
    } catch {
      // A broken escape: try the plain name.
    }
  }
  const plain = /filename\s*=\s*"([^"]*)"/i.exec(header) ?? /filename\s*=\s*([^;]+)/i.exec(header);
  return plain ? plain[1]!.trim() || null : null;
}

/**
 * An upload a link in a reply points at: its name, type and size from a HEAD request. When that fails (offline, gone)
 * it is still an item, with the id for a name, so the viewer can say so and offer the browser.
 */
export async function headItem(id: string, fetchFn: typeof fetch): Promise<ViewerItem> {
  const url = uploadUrl(id);
  try {
    const res = await fetchFn(url, { method: 'HEAD' });
    if (!res.ok) return { url, name: id, mime: '', size: null };
    const length = Number(res.headers.get('content-length'));
    return {
      url,
      name: dispositionName(res.headers.get('content-disposition')) ?? id,
      mime: (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase(),
      size: Number.isFinite(length) && res.headers.has('content-length') ? length : null,
    };
  } catch {
    return { url, name: id, mime: '', size: null };
  }
}

export interface ViewerEnv {
  /** How the file leaves the app: handed to Safari (the iOS home-screen app) or opened in a new tab. */
  outside: 'safari' | 'tab';
  /** The Web Share API is there. */
  share: boolean;
  /** The iOS home-screen app, where a download can leave the app with no way back: Share saves files there. */
  iosApp: boolean;
}

export interface ViewerActions {
  open: 'safari' | 'tab' | null;
  share: boolean;
  download: boolean;
}

/** The viewer's buttons for an item: an object URL cannot leave the page, and the iOS app saves through Share. */
export function viewerActions(item: ViewerItem, env: ViewerEnv): ViewerActions {
  return {
    open: isLocal(item) ? null : env.outside,
    share: env.share,
    download: !(env.iosApp && env.share),
  };
}

export const openLabel = (mode: 'safari' | 'tab'): string => (mode === 'safari' ? 'Open in Safari' : 'Open in browser');

/** Share fetches a file this big or smaller when it is shown, so the share sheet can have the file itself. */
export const SHARE_FETCH_MAX = 25 * 1024 * 1024;

/** Whether the viewer fetches the file ahead of Share (Share must run straight from the tap, with nothing to wait for). */
export const prefetchForShare = (item: ViewerItem, env: ViewerEnv): boolean =>
  env.share && !item.blob && item.size !== null && item.size <= SHARE_FETCH_MAX;

/** "Image · 1.2 MB", "PDF · 3.4 MB", "text/plain", "File". */
export function kindText(item: ViewerItem, size: (n: number) => string): string {
  const kind = item.mime === 'application/pdf' ? 'PDF'
    : item.mime.startsWith('image/') ? 'Image'
      : item.mime || 'File';
  return item.size === null ? kind : `${kind} · ${size(item.size)}`;
}

/** The next item's index, held at the ends. */
export const step = (index: number, delta: number, count: number): number => Math.min(count - 1, Math.max(0, index + delta));

/** How far a drag must go to close the viewer (down or up) or to move to the next item (sideways), in px. */
export const CLOSE_DRAG = 90;
export const TURN_DRAG = 60;

/**
 * What a finished drag on the viewer does: in from the left edge or down (or up) far enough closes it, as Back
 * would; sideways moves between items when there are several; anything shorter springs back.
 */
export function dragOutcome(d: { x0: number; dx: number; dy: number }, several: boolean): 'close' | 'next' | 'prev' | 'none' {
  const adx = Math.abs(d.dx), ady = Math.abs(d.dy);
  if (d.x0 <= EDGE && d.dx > TURN_DRAG && d.dx > ady) return 'close';
  if (ady > adx && ady > CLOSE_DRAG) return 'close';
  if (several && adx > ady && adx > TURN_DRAG) return d.dx < 0 ? 'next' : 'prev';
  return 'none';
}

export interface ViewerState {
  items: readonly ViewerItem[];
  index: number;
}

/** The viewer's history entry: Back (the button, the gesture, Android's back) closes the viewer, not the screen. */
export interface ViewerHistory {
  /** Adds an entry for the open viewer, at the same address. */
  push(): void;
  /** Goes back over it. */
  back(): void;
  /** Whether the current entry is the viewer's. */
  current(): boolean;
}

/** The marker on the viewer's history entry (kept with the entry's own state, which the app's router reads). */
export const HISTORY_KEY = 'sbViewer';

export const browserHistory: ViewerHistory = {
  push: () => history.pushState({ ...(history.state as object | null), [HISTORY_KEY]: true }, ''),
  back: () => history.back(),
  current: () => !!(history.state as Record<string, unknown> | null)?.[HISTORY_KEY],
};

/** The open viewer: one for the whole app (ViewerHost draws it). */
export class ViewerStore {
  #state: ViewerState | null = null;
  readonly #listeners = new Set<() => void>();
  readonly #history: ViewerHistory;
  readonly #revoke: (url: string) => void;

  constructor(h: ViewerHistory, revoke: (url: string) => void) {
    this.#history = h;
    this.#revoke = revoke;
  }

  get = (): ViewerState | null => this.#state;

  subscribe = (l: () => void): (() => void) => {
    this.#listeners.add(l);
    return () => { this.#listeners.delete(l); };
  };

  /** Shows items, starting at index; the first open adds the history entry. */
  open(items: readonly ViewerItem[], index = 0): void {
    if (!items.length) return;
    const was = this.#state;
    this.#set({ items, index: step(index, 0, items.length) });
    if (was) this.#free(was, this.#state!);
    else this.#history.push();
  }

  /** Moves to another item. */
  show(index: number): void {
    const s = this.#state;
    if (s) this.#set({ ...s, index: step(index, 0, s.items.length) });
  }

  /** Closes the viewer (Close, Escape, a swipe): back over its history entry. */
  close(): void {
    if (!this.#state) return;
    this.#end();
    if (this.#history.current()) this.#history.back();
  }

  /** The browser went back (the gesture, the button): closes the viewer when its entry is gone. */
  popped(): void {
    if (this.#state && !this.#history.current()) this.#end();
  }

  /** The app moved to another screen under the viewer: it closes and leaves the history alone. */
  dismiss(): void {
    if (this.#state) this.#end();
  }

  #end(): void {
    const s = this.#state!;
    this.#set(null);
    this.#free(s, null);
  }

  /** Revokes the object URLs it owned that the new state no longer shows. */
  #free(before: ViewerState, after: ViewerState | null): void {
    const kept = new Set(after?.items.map(i => i.url));
    for (const i of before.items) if (i.owned && !kept.has(i.url)) this.#revoke(i.url);
  }

  #set(s: ViewerState | null): void {
    this.#state = s;
    for (const l of this.#listeners) l();
  }
}

export const viewer = new ViewerStore(browserHistory, url => URL.revokeObjectURL(url));
