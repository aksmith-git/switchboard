// Switchboard's service worker: shows push notifications, opens their page when tapped, and makes the home-screen
// app open like an installed app, instantly and offline.
// - On install it caches every file of the build. The build fills in VERSION and PRECACHE (src/precache.ts,
//   vite.config.ts); a new build is a new worker with a new cache, and the old cache is dropped.
// - The page opens from that cache at once, with no wait on the network. A new deploy shows the next time the app
//   comes back to the foreground (main.tsx reloads into the new worker).
// - API reads go to the network first, and each good answer is saved. With no network the saved answer is used, so
//   the app opens on the last known threads and tasks (sync.ts loads them when the live connection cannot start).
//   The saved answers stay on this device, in this app's storage.
// - /ws, /mcp, /api/ping and every write go straight to the network.
// - The companion cat's model and its three.js chunk (LAZY) are not in PRECACHE, because phones never show the cat.
//   They go into the app cache the first time they load, and come from there after that. A new build's worker carries
//   them over from the old cache, so a page still on the old build can load its cat (tested in precache.test.ts).
const VERSION = 'dev';
const PRECACHE = ['/', '/manifest.webmanifest'];
const LAZY = /^\/(companion\/|assets\/companion-)/;
const SHELL = `switchboard-${VERSION}`;
const DATA = 'switchboard-data';

self.addEventListener('install', event => {
  event.waitUntil(caches.open(SHELL).then(c => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

// A copy of an older build's companion file, kept for a page that still runs that build (activate below).
const KEPT = 'x-switchboard-kept';

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(async keys => {
    const old = keys.filter(k => k.startsWith('switchboard-') && k !== SHELL && k !== DATA);
    // An open page may still run the old build until it comes back to the foreground, and its cat imports the old
    // assets/companion-*.js. So the cat's files move into the new cache before the old caches go: the new build's own
    // copy wins, and a kept copy is marked so it is carried for one build only.
    const shell = await caches.open(SHELL);
    for (const name of old) {
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        if (!LAZY.test(new URL(req.url).pathname) || await shell.match(req)) continue;
        const res = await cache.match(req);
        if (!res || res.headers.get(KEPT)) continue;
        const headers = new Headers(res.headers);
        headers.set(KEPT, '1');
        await shell.put(req, new Response(res.body, { status: res.status, statusText: res.statusText, headers }));
      }
    }
    await Promise.all(old.map(k => caches.delete(k)));
  }).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  // /api/ping measures the round trip: a saved answer would make it up.
  if (url.pathname === '/ws' || url.pathname === '/mcp' || url.pathname === '/api/ping') return;
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(req).then(res => {
      if (res.ok) {
        const copy = res.clone();
        event.waitUntil(caches.open(DATA).then(c => c.put(req, copy)));
      }
      return res;
    }, err => caches.match(req, { cacheName: DATA }).then(hit => {
      if (hit) return hit;
      throw err;
    })));
    return;
  }
  if (req.mode === 'navigate') {
    // Every app route is the same page, so it opens from the cache; the network only if the cache is missing.
    event.respondWith(caches.match('/', { cacheName: SHELL }).then(hit => hit || fetch(req)));
    return;
  }
  if (LAZY.test(url.pathname)) {
    // Cache first, saved on first use. The cache is per build version, so a new model comes with a new build. A
    // chunk kept from an older build has a hashed name and is always right; a kept model (same name every build) is
    // only the fallback: the network's copy comes first and replaces it.
    const save = res => {
      if (res.ok) {
        const copy = res.clone();
        event.waitUntil(caches.open(SHELL).then(c => c.put(req, copy)));
      }
      return res;
    };
    event.respondWith(caches.match(req, { cacheName: SHELL }).then(hit => {
      if (!hit) return fetch(req).then(save);
      if (!hit.headers.get(KEPT) || url.pathname.startsWith('/assets/')) return hit;
      return fetch(req).then(res => (res.ok ? save(res) : hit), () => hit);
    }));
    return;
  }
  // Built assets have hashed names, so a cached copy is always right.
  // The icons are linked as /icons/x.png?v=N (so installed apps refetch a new design) but cached without the query.
  const icon = /^\/(icons\/|favicon\.ico$)/.test(url.pathname);
  event.respondWith(caches.match(req, { cacheName: SHELL, ignoreSearch: icon }).then(hit => hit || fetch(req)));
});

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: 'Switchboard', body: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(data.title || 'Switchboard', {
    body: data.body || '',
    tag: data.tag || undefined,
    data: { url: data.url || '/' },
    icon: '/icons/icon-192.png?v=2',
    badge: '/icons/icon-192.png?v=2',
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const client of list) {
      if (new URL(client.url).origin === self.location.origin) {
        return client.focus().then(c => (c && 'navigate' in c ? c.navigate(url) : undefined));
      }
    }
    return self.clients.openWindow(url);
  }));
});
