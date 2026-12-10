/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { companionChunks, isCompanionChunk, isStaleBuild, LAZY_URL, precacheUrls, withPrecache, type ChunkFacts } from '../src/precache.ts';

const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');

describe('precacheUrls', () => {
  it('lists every built file as a URL, the page as /, sorted, without the worker itself', () => {
    expect(precacheUrls(['sw.js', 'index.html', 'assets/index-abc.js', 'icons/icon-192.png', 'manifest.webmanifest', 'assets\\inter-x.woff2']))
      .toEqual(['/', '/assets/index-abc.js', '/assets/inter-x.woff2', '/icons/icon-192.png', '/manifest.webmanifest']);
  });

  it('leaves out the companion cat: its model and its three.js chunk', () => {
    expect(precacheUrls(['index.html', 'assets/index-abc.js', 'assets/companion-D4x9.js', 'companion/cat.glb', 'assets\\companion-Q1.js']))
      .toEqual(['/', '/assets/index-abc.js']);
  });
});

describe('the companion chunk', () => {
  const three = 'C:/repo/node_modules/three/build/three.module.js';
  const fiber = '/repo/node_modules/@react-three/fiber/dist/index.js';
  const scene = 'C:\\repo\\packages\\web\\src\\companion\\CatScene.tsx';
  const view = '/repo/packages/web/src/companion/CompanionView.tsx';

  it('is recognised by three.js, react-three-fiber or the scene module', () => {
    expect(isCompanionChunk([view, three])).toBe(true);
    expect(isCompanionChunk([fiber])).toBe(true);
    expect(isCompanionChunk([scene])).toBe(true);
    expect(isCompanionChunk([view, '/repo/node_modules/react/index.js', '/repo/node_modules/threebox/x.js'])).toBe(false);
  });

  const entry: ChunkFacts = { fileName: 'assets/index-a.js', isEntry: true, imports: ['assets/shared-b.js'], moduleIds: [view] };
  const shared: ChunkFacts = { fileName: 'assets/shared-b.js', isEntry: false, imports: [], moduleIds: ['/repo/src/x.ts'] };
  const lazy: ChunkFacts = { fileName: 'assets/companion-c.js', isEntry: false, imports: ['assets/shared-b.js'], moduleIds: [scene, three] };

  it('lists the lazy chunks', () => {
    expect(companionChunks([entry, shared, lazy])).toEqual(['assets/companion-c.js']);
  });

  it('fails the build when three.js would load at start-up, directly or through a static import', () => {
    expect(() => companionChunks([{ ...entry, moduleIds: [view, three] }])).toThrow(/start-up/);
    expect(() => companionChunks([entry, { ...shared, imports: [lazy.fileName] }, lazy])).toThrow(/start-up/);
  });

  it('fails the build when the chunk is not named so the worker skips it at install', () => {
    expect(() => companionChunks([entry, { ...lazy, fileName: 'assets/CatScene-c.js' }])).toThrow(/companion-/);
  });
});

describe('withPrecache', () => {
  it('writes the version and the list into the worker', () => {
    const out = withPrecache(sw, 'v1a2b3', ['/', '/assets/index-abc.js']);
    expect(out).toContain("const VERSION = 'v1a2b3';");
    expect(out).toContain('const PRECACHE = ["/","/assets/index-abc.js"];');
    expect(out).not.toContain("const VERSION = 'dev';");
  });

  it('refuses a worker without the markers, so a renamed constant cannot ship a worker that caches nothing', () => {
    expect(() => withPrecache('self.addEventListener("fetch", () => {});', 'v1', ['/'])).toThrow(/VERSION/);
  });
});

describe('the service worker', () => {
  it('opens the page from the cache first and never caches writes', () => {
    expect(sw).toMatch(/req\.mode === 'navigate'/);
    expect(sw).toContain("caches.match('/', { cacheName: SHELL })");
    expect(sw).toMatch(/req\.method !== 'GET'/);
  });

  it('caches the companion files on first use, in the versioned app cache, with the same pattern the build uses', () => {
    expect(sw).toContain(`const LAZY = ${LAZY_URL.toString()};`);
  });

  it('fetches a companion file the first time and serves it from the app cache after that', async () => {
    const caches = new FakeCaches();
    caches.seed('switchboard-v1', []);
    const fetched: string[] = [];
    const sw1 = worker('v1', caches, async p => { fetched.push(p); return new Response(`net ${p}`); });
    expect(await (await sw1.fetch('/companion/cat.glb'))!.text()).toBe('net /companion/cat.glb');
    expect(await (await sw1.fetch('/companion/cat.glb'))!.text()).toBe('net /companion/cat.glb');
    expect(fetched).toEqual(['/companion/cat.glb']);
    expect(caches.paths('switchboard-v1')).toEqual(['/companion/cat.glb']);
  });

  it('keeps the saved API answers when a new build replaces the app cache', () => {
    expect(sw).toContain("const DATA = 'switchboard-data';");
    expect(sw).toContain('k !== SHELL && k !== DATA');
  });
});

// The worker itself, run in Node against an in-memory CacheStorage: activate and fetch as a browser would call them.
const ORIGIN = 'https://sb.test';
const key = (r: Request | string) => new URL(typeof r === 'string' ? r : r.url, ORIGIN).pathname;

class FakeCache {
  readonly entries = new Map<string, Response>();
  async keys() { return [...this.entries.keys()].map(p => new Request(ORIGIN + p)); }
  async match(r: Request | string) { return this.entries.get(key(r))?.clone(); }
  async put(r: Request | string, res: Response) { this.entries.set(key(r), res); }
  async addAll() {}
}

class FakeCaches {
  readonly all = new Map<string, FakeCache>();
  async keys() { return [...this.all.keys()]; }
  async open(name: string) { if (!this.all.has(name)) this.all.set(name, new FakeCache()); return this.all.get(name)!; }
  async delete(name: string) { return this.all.delete(name); }
  async match(r: Request | string, o?: { cacheName?: string }) { return o?.cacheName ? this.all.get(o.cacheName)?.match(r) : undefined; }
  /** A cache with these paths, each answering its path as text. */
  seed(name: string, paths: string[], headers: Record<string, string> = {}) {
    const c = new FakeCache();
    for (const p of paths) c.entries.set(p, new Response(p, { headers }));
    this.all.set(name, c);
  }
  paths(name: string) { return [...(this.all.get(name)?.entries.keys() ?? [])].sort(); }
}

/** Loads the built worker for a version; returns how to fire activate and fetch at it. */
function worker(version: string, caches: FakeCaches, network: (path: string) => Promise<Response> = async () => { throw new TypeError('offline'); }) {
  const listeners: Record<string, (e: unknown) => void> = {};
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, f: (e: unknown) => void) => { listeners[type] = f; },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  new Function('self', 'caches', 'fetch', withPrecache(sw, version, ['/']))(self, caches, (r: Request) => network(key(r)));
  const run = async (type: string, extra: object) => {
    const waits: Promise<unknown>[] = [];
    let answer: Promise<Response> | undefined;
    listeners[type]({ ...extra, waitUntil: (p: Promise<unknown>) => waits.push(p), respondWith: (p: Promise<Response>) => { answer = p; } });
    const res = answer ? await answer : undefined;
    await Promise.all(waits);
    return res;
  };
  return {
    activate: () => run('activate', {}),
    fetch: (path: string) => run('fetch', { request: new Request(ORIGIN + path) }),
  };
}

describe('the service worker after a deploy', () => {
  it('carries the cat\'s files from the old cache into the new one before dropping it, so an open old page keeps them', async () => {
    const caches = new FakeCaches();
    caches.seed('switchboard-v1', ['/', '/assets/index-old.js', '/assets/companion-old.js', '/companion/cat.glb']);
    caches.seed('switchboard-data', ['/api/threads']);
    caches.seed('switchboard-v2', ['/', '/assets/index-new.js']);
    await worker('v2', caches).activate();
    expect([...caches.all.keys()].sort()).toEqual(['switchboard-data', 'switchboard-v2']);
    expect(caches.paths('switchboard-v2')).toEqual(['/', '/assets/companion-old.js', '/assets/index-new.js', '/companion/cat.glb']);
    expect(await (await caches.all.get('switchboard-v2')!.match('/assets/companion-old.js'))!.text()).toBe('/assets/companion-old.js');
  });

  it('keeps the new build\'s own copy, and carries a kept file one build only', async () => {
    const caches = new FakeCaches();
    caches.seed('switchboard-v1', ['/assets/companion-a.js', '/companion/cat.glb']);
    caches.seed('switchboard-v2', ['/companion/cat.glb']);
    caches.all.get('switchboard-v2')!.entries.set('/companion/cat.glb', new Response('new model'));
    await worker('v2', caches).activate();
    expect(await (await caches.all.get('switchboard-v2')!.match('/companion/cat.glb'))!.text()).toBe('new model');
    caches.seed('switchboard-v3', []);
    await worker('v3', caches).activate();
    // The model was v2's own, so it is carried; companion-a.js was only kept by v2, so v3 lets it go.
    expect(caches.paths('switchboard-v3')).toEqual(['/companion/cat.glb']);
  });

  it('serves a kept chunk from the cache, and fetches a kept model again, falling back to the kept copy offline', async () => {
    const caches = new FakeCaches();
    caches.seed('switchboard-v1', ['/assets/companion-old.js', '/companion/cat.glb']);
    caches.seed('switchboard-v2', []);
    const fetched: string[] = [];
    let online = true;
    const sw2 = worker('v2', caches, async p => {
      fetched.push(p);
      if (!online) throw new TypeError('offline');
      return new Response(`fresh ${p}`);
    });
    await sw2.activate();
    expect(await (await sw2.fetch('/assets/companion-old.js'))!.text()).toBe('/assets/companion-old.js');
    expect(fetched).toEqual([]);
    online = false;
    expect(await (await sw2.fetch('/companion/cat.glb'))!.text()).toBe('/companion/cat.glb');
    online = true;
    expect(await (await sw2.fetch('/companion/cat.glb'))!.text()).toBe('fresh /companion/cat.glb');
    // The fresh model replaced the kept one, so from now on it is served from the cache.
    fetched.length = 0;
    expect(await (await sw2.fetch('/companion/cat.glb'))!.text()).toBe('fresh /companion/cat.glb');
    expect(fetched).toEqual([]);
  });
});

describe('a cat that failed to load after a deploy', () => {
  it('is a stale build when its chunk failed to import, in each browser\'s words, or when a new worker took over', () => {
    for (const m of [
      'Failed to fetch dynamically imported module: https://x/assets/companion-abc.js',
      'Importing a module script failed.',
      'error loading dynamically imported module: https://x/assets/companion-abc.js',
      'Unable to preload CSS for /assets/companion-abc.css',
    ]) expect(isStaleBuild(new TypeError(m), false)).toBe(true);
    expect(isStaleBuild(new Error('Could not load /companion/cat.glb: 404'), true)).toBe(true);
  });

  it('is not one for anything else before an update', () => {
    expect(isStaleBuild(new Error('Could not load /companion/cat.glb: 404'), false)).toBe(false);
    expect(isStaleBuild(new Error('Error creating WebGL context.'), false)).toBe(false);
    expect(isStaleBuild('odd', false)).toBe(false);
  });
});
