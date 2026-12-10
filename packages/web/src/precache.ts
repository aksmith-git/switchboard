// The build writes the list of its own files and a version into dist/sw.js (vite.config.ts), so the service worker
// caches the whole app when it installs and the home-screen app opens offline from its first launch. A new build
// has a new version, which installs a new worker and drops the old cache. Tested in precache.test.ts.
//
// The companion cat is the exception (plan 6 D12): its model (public/companion/) and the lazy chunk with three.js
// are left out of the install, because phones never show the cat. The worker caches them the first time they load.

/** URLs the worker caches on first use instead of at install: the cat's model and its three.js chunk. */
export const LAZY_URL = /^\/(companion\/|assets\/companion-)/;

/** Modules that may only load lazily, with the cat: three.js, react-three-fiber and the scene that uses them. */
export const COMPANION_MODULE = /[\\/]node_modules[\\/](three|@react-three)[\\/]|[\\/]src[\\/]companion[\\/]CatScene\.tsx$/;

/** Does a chunk hold any of the cat's modules? Such chunks are named assets/companion-*.js (vite.config.ts). */
export const isCompanionChunk = (moduleIds: readonly string[]): boolean => moduleIds.some(id => COMPANION_MODULE.test(id));

/** What the build says about one chunk. */
export interface ChunkFacts { fileName: string; isEntry: boolean; imports: readonly string[]; moduleIds: readonly string[] }

/**
 * The chunks that hold the cat's modules. Throws when one would load at start-up (an entry imports it, directly or
 * through other static imports) or is not named so the worker leaves it out of the install: either means a phone
 * would download three.js.
 */
export function companionChunks(chunks: readonly ChunkFacts[]): string[] {
  const byFile = new Map(chunks.map(c => [c.fileName, c]));
  const eager = new Set<string>();
  const visit = (file: string) => {
    if (eager.has(file)) return;
    eager.add(file);
    for (const f of byFile.get(file)?.imports ?? []) visit(f);
  };
  for (const c of chunks) if (c.isEntry) visit(c.fileName);
  const lazy = chunks.filter(c => isCompanionChunk(c.moduleIds)).map(c => c.fileName).sort();
  for (const f of lazy) {
    if (eager.has(f)) throw new Error(`${f} holds three.js and loads at start-up: only the companion may import it, lazily`);
    if (!LAZY_URL.test(`/${f}`)) throw new Error(`${f} holds three.js but is not named assets/companion-*`);
  }
  return lazy;
}

/**
 * dist-relative file paths → the URLs the worker caches at install: the page is /, the worker itself and the
 * companion's files (LAZY_URL) are left out.
 */
export function precacheUrls(files: string[]): string[] {
  return files
    .map(f => f.replaceAll('\\', '/'))
    .filter(f => f !== 'sw.js')
    .map(f => (f === 'index.html' ? '/' : `/${f}`))
    .filter(u => !LAZY_URL.test(u))
    .sort();
}

/** How each browser words a lazy chunk that is no longer there (Chromium, Safari, Firefox), and Vite's CSS preload. */
const STALE_IMPORT = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i;

/**
 * Did the cat fail because the page runs an older build than the server (a deploy)? Its chunk failed to import, or a
 * new service worker has taken over (`updated`), so its files may be gone. Then the cat offers a reload instead of
 * a quiet "couldn't load".
 */
export function isStaleBuild(error: unknown, updated: boolean): boolean {
  if (updated) return true;
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return STALE_IMPORT.test(message);
}

const VERSION_LINE =/^const VERSION = .*;$/m;
const PRECACHE_LINE = /^const PRECACHE = .*;$/m;

/** The worker's source with the version and the URL list filled in. */
export function withPrecache(sw: string, version: string, urls: string[]): string {
  if (!VERSION_LINE.test(sw)) throw new Error('sw.js has no "const VERSION = …;" line');
  if (!PRECACHE_LINE.test(sw)) throw new Error('sw.js has no "const PRECACHE = …;" line');
  return sw
    .replace(VERSION_LINE, `const VERSION = '${version}';`)
    .replace(PRECACHE_LINE, `const PRECACHE = ${JSON.stringify(urls)};`);
}
