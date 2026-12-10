import { describe, expect, it } from 'vitest';
import {
  CLOSE_DRAG, dispositionName, downloadHref, dragOutcome, headItem, isImage, isLocal, kindText, openLabel, prefetchForShare,
  SHARE_FETCH_MAX, step, TURN_DRAG, uploadIdOf, uploadItem, viewerActions, ViewerStore,
  type ViewerEnv, type ViewerHistory, type ViewerItem,
} from '../src/viewer.ts';

const ORIGIN = 'https://hub.tail1234.ts.net';
const ID = 'up_0123456789abcdef';
const png: ViewerItem = uploadItem({ id: ID, name: 'shot.png', mime: 'image/png', size: 2048 });
const pdf: ViewerItem = uploadItem({ id: 'up_00000000000000aa', name: 'spec.pdf', mime: 'application/pdf', size: 3 * 1024 * 1024 });
const local: ViewerItem = { url: 'blob:https://hub.tail1234.ts.net/1234', name: 'draft.jpg', mime: 'image/jpeg', size: 10 };

const desktop: ViewerEnv = { outside: 'tab', share: false, iosApp: false };
const iosApp: ViewerEnv = { outside: 'safari', share: true, iosApp: true };

describe('uploadIdOf', () => {
  it('reads the id from a link to an upload on this origin', () => {
    expect(uploadIdOf(`/api/uploads/${ID}`, ORIGIN)).toBe(ID);
    expect(uploadIdOf(`${ORIGIN}/api/uploads/${ID}`, ORIGIN)).toBe(ID);
    expect(uploadIdOf(`${ORIGIN}/api/uploads/${ID}?download=1`, ORIGIN)).toBe(ID);
  });
  it('is null for another origin, another path, a bad id or junk', () => {
    expect(uploadIdOf(`https://example.com/api/uploads/${ID}`, ORIGIN)).toBeNull();
    expect(uploadIdOf(`/api/uploads/${ID}/x`, ORIGIN)).toBeNull();
    expect(uploadIdOf('/api/uploads/up_0123', ORIGIN)).toBeNull();
    expect(uploadIdOf('/api/uploads/UP_0123456789ABCDEF', ORIGIN)).toBeNull();
    expect(uploadIdOf('/threads/1', ORIGIN)).toBeNull();
    expect(uploadIdOf('http://[', ORIGIN)).toBeNull();
  });
});

describe('items', () => {
  it('makes an item from an upload, and tells images and object URLs apart', () => {
    expect(png).toEqual({ url: `/api/uploads/${ID}`, name: 'shot.png', mime: 'image/png', size: 2048 });
    expect(isImage(png)).toBe(true);
    expect(isImage(pdf)).toBe(false);
    expect(isImage({ ...png, mime: 'image/svg+xml' })).toBe(false);
    expect(isImage({ ...png, mime: 'image/heic' })).toBe(false);
    expect(isLocal(local)).toBe(true);
    expect(isLocal(png)).toBe(false);
  });
  it('downloads an upload as an attachment, and an object URL as it is', () => {
    expect(downloadHref(png)).toBe(`/api/uploads/${ID}?download=1`);
    expect(downloadHref(local)).toBe(local.url);
  });
  it('describes the file', () => {
    const size = (n: number) => `${n} B`;
    expect(kindText(png, size)).toBe('Image · 2048 B');
    expect(kindText(pdf, size)).toBe(`PDF · ${3 * 1024 * 1024} B`);
    expect(kindText({ ...png, mime: 'text/plain', size: null }, size)).toBe('text/plain');
    expect(kindText({ ...png, mime: '', size: null }, size)).toBe('File');
  });
});

describe('dispositionName', () => {
  it('reads filename* first, then filename', () => {
    expect(dispositionName("inline; filename*=UTF-8''it%27s%20%281%29.png")).toBe("it's (1).png");
    expect(dispositionName('attachment; filename="a b.txt"')).toBe('a b.txt');
    expect(dispositionName('attachment; filename=plain.txt')).toBe('plain.txt');
    expect(dispositionName("attachment; filename=\"x.txt\"; filename*=UTF-8''%E2%9C%93.txt")).toBe('✓.txt');
  });
  it('is null without a name, and falls back from a broken escape', () => {
    expect(dispositionName(null)).toBeNull();
    expect(dispositionName('inline')).toBeNull();
    expect(dispositionName("attachment; filename*=UTF-8''%E2%9C; filename=\"ok.txt\"")).toBe('ok.txt');
  });
});

describe('headItem', () => {
  const answer = (status: number, headers: Record<string, string>) =>
    (async () => new Response(null, { status, headers })) as unknown as typeof fetch;
  it('takes the name, type and size from the headers', async () => {
    const f = answer(200, { 'content-type': 'image/PNG; x=1', 'content-length': '42', 'content-disposition': "inline; filename*=UTF-8''a%20b.png" });
    expect(await headItem(ID, f)).toEqual({ url: `/api/uploads/${ID}`, name: 'a b.png', mime: 'image/png', size: 42 });
  });
  it('asks with HEAD', async () => {
    let method = '';
    const f = (async (_u: string, init?: RequestInit) => { method = init?.method ?? ''; return new Response(null, { status: 200 }); }) as unknown as typeof fetch;
    expect(await headItem(ID, f)).toEqual({ url: `/api/uploads/${ID}`, name: ID, mime: '', size: null });
    expect(method).toBe('HEAD');
  });
  it('is still an item when the file is gone or the network is down', async () => {
    expect(await headItem(ID, answer(404, {}))).toEqual({ url: `/api/uploads/${ID}`, name: ID, mime: '', size: null });
    const down = (async () => { throw new TypeError('offline'); }) as unknown as typeof fetch;
    expect(await headItem(ID, down)).toEqual({ url: `/api/uploads/${ID}`, name: ID, mime: '', size: null });
  });
});

describe('viewerActions', () => {
  it('on a desktop: open in a new tab and download, no share', () => {
    expect(viewerActions(png, desktop)).toEqual({ open: 'tab', share: false, download: true });
  });
  it('in the iOS home-screen app: Safari and Share, and no download (it can strand the app)', () => {
    expect(viewerActions(png, iosApp)).toEqual({ open: 'safari', share: true, download: false });
    expect(viewerActions(png, { ...iosApp, share: false })).toEqual({ open: 'safari', share: false, download: true });
  });
  it('never sends an object URL outside the page', () => {
    expect(viewerActions(local, iosApp).open).toBeNull();
    expect(viewerActions(local, desktop)).toEqual({ open: null, share: false, download: true });
  });
  it('names the browser', () => {
    expect(openLabel('safari')).toBe('Open in Safari');
    expect(openLabel('tab')).toBe('Open in browser');
  });
  it('fetches small files ahead of Share only', () => {
    expect(prefetchForShare(png, iosApp)).toBe(true);
    expect(prefetchForShare(png, desktop)).toBe(false);
    expect(prefetchForShare({ ...png, size: SHARE_FETCH_MAX + 1 }, iosApp)).toBe(false);
    expect(prefetchForShare({ ...png, size: null }, iosApp)).toBe(false);
    expect(prefetchForShare({ ...png, blob: new Blob(['x']) }, iosApp)).toBe(false);
  });
});

describe('step and dragOutcome', () => {
  it('steps and holds at the ends', () => {
    expect(step(0, 1, 3)).toBe(1);
    expect(step(2, 1, 3)).toBe(2);
    expect(step(0, -1, 3)).toBe(0);
    expect(step(9, 0, 3)).toBe(2);
  });
  it('closes on a long drag down or up, and in from the left edge', () => {
    expect(dragOutcome({ x0: 200, dx: 10, dy: CLOSE_DRAG + 1 }, true)).toBe('close');
    expect(dragOutcome({ x0: 200, dx: 0, dy: -(CLOSE_DRAG + 1) }, false)).toBe('close');
    expect(dragOutcome({ x0: 10, dx: TURN_DRAG + 1, dy: 5 }, true)).toBe('close');
  });
  it('moves sideways between several items', () => {
    expect(dragOutcome({ x0: 200, dx: -(TURN_DRAG + 1), dy: 5 }, true)).toBe('next');
    expect(dragOutcome({ x0: 200, dx: TURN_DRAG + 1, dy: 5 }, true)).toBe('prev');
    expect(dragOutcome({ x0: 200, dx: TURN_DRAG + 1, dy: 5 }, false)).toBe('none');
  });
  it('springs back from a short drag', () => {
    expect(dragOutcome({ x0: 200, dx: 5, dy: CLOSE_DRAG - 1 }, true)).toBe('none');
    expect(dragOutcome({ x0: 200, dx: TURN_DRAG - 1, dy: 0 }, true)).toBe('none');
  });
});

describe('ViewerStore', () => {
  const setup = () => {
    const log: string[] = [];
    let entry = false;
    const h: ViewerHistory = {
      push: () => { entry = true; log.push('push'); },
      back: () => { entry = false; log.push('back'); },
      current: () => entry,
    };
    const revoked: string[] = [];
    const store = new ViewerStore(h, u => revoked.push(u));
    let changes = 0;
    store.subscribe(() => { changes += 1; });
    return { store, log, revoked, changes: () => changes, leave: () => { entry = false; } };
  };

  it('opens with one history entry, moves between items, and closes back over it', () => {
    const s = setup();
    s.store.open([png, pdf], 1);
    expect(s.store.get()).toEqual({ items: [png, pdf], index: 1 });
    s.store.show(0);
    s.store.show(5);
    expect(s.store.get()?.index).toBe(1);
    s.store.open([pdf]);
    expect(s.log).toEqual(['push']);
    s.store.close();
    expect(s.store.get()).toBeNull();
    expect(s.log).toEqual(['push', 'back']);
    s.store.close();
    expect(s.log).toEqual(['push', 'back']);
    expect(s.changes()).toBe(5);
  });
  it('ignores an empty list', () => {
    const s = setup();
    s.store.open([]);
    expect(s.store.get()).toBeNull();
    expect(s.log).toEqual([]);
  });
  it('closes without going back when the browser already went back', () => {
    const s = setup();
    s.store.open([png]);
    s.store.popped();
    expect(s.store.get()).not.toBeNull();
    s.leave();
    s.store.popped();
    expect(s.store.get()).toBeNull();
    expect(s.log).toEqual(['push']);
  });
  it('dismisses without touching the history when the app moves on', () => {
    const s = setup();
    s.store.open([png]);
    s.store.dismiss();
    expect(s.store.get()).toBeNull();
    expect(s.log).toEqual(['push']);
  });
  it('revokes the object URLs it owns once they are no longer shown', () => {
    const s = setup();
    const owned: ViewerItem = { ...local, owned: true };
    s.store.open([owned]);
    s.store.open([owned, png]);
    expect(s.revoked).toEqual([]);
    s.store.open([png]);
    expect(s.revoked).toEqual([owned.url]);
    s.store.open([local, { ...owned, url: 'blob:x/2' }]);
    s.store.close();
    expect(s.revoked).toEqual([owned.url, 'blob:x/2']);
  });
});
