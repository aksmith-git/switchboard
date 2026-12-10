import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { companionChunks, isCompanionChunk, precacheUrls, withPrecache, type ChunkFacts } from './src/precache.ts';

// After a build, writes the list of built files and a version (a hash of their contents) into dist/sw.js, so the
// service worker caches the whole app when it installs (src/precache.ts). The companion's model and three.js chunk
// are left out (the worker caches them on first use), and the build fails if three.js would load at start-up.
function precache(): Plugin {
  let outDir = '';
  let chunks: ChunkFacts[] = [];
  return {
    name: 'switchboard-precache',
    apply: 'build',
    configResolved(config) { outDir = resolve(config.root, config.build.outDir); },
    generateBundle(_options, bundle) {
      chunks = Object.values(bundle).flatMap(o => (o.type === 'chunk'
        ? [{ fileName: o.fileName, isEntry: o.isEntry, imports: o.imports, moduleIds: o.moduleIds }]
        : []));
    },
    closeBundle() {
      companionChunks(chunks);
      const files = (readdirSync(outDir, { recursive: true, withFileTypes: true }))
        .filter(e => e.isFile())
        .map(e => relative(outDir, join(e.parentPath, e.name)).replaceAll('\\', '/'))
        .filter(f => f !== 'sw.js')
        .sort();
      const hash = createHash('sha256');
      for (const f of files) hash.update(f).update('\0').update(readFileSync(join(outDir, f))).update('\0');
      const swPath = join(outDir, 'sw.js');
      writeFileSync(swPath, withPrecache(readFileSync(swPath, 'utf8'), hash.digest('hex').slice(0, 12), precacheUrls(files)));
    },
  };
}

// `npm run dev -w @switchboard/web` serves the app with hot reload and passes the API and /ws to a coordinator on
// 127.0.0.1:7700. `npm run build:web` writes dist/, which the coordinator serves.
export default defineConfig({
  plugins: [react(), precache()],
  define: {
    // When the app was built, for Settings → About (beside the worker's VERSION).
    __SB_BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    // Whether the companion cat's model is here (src/companion/model.ts). It is not in the repo: without it, no cat.
    __SB_CAT_MODEL__: JSON.stringify(existsSync(resolve(import.meta.dirname, 'public/companion/cat.glb'))),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // The cat's lazy chunk is three.js (about 970 kB, 260 kB gzipped); it loads only where the cat shows.
    chunkSizeWarningLimit: 1_100,
    rolldownOptions: {
      output: {
        // The cat's lazy chunk (three.js and CatScene) gets a stable name, so the worker can tell it apart.
        chunkFileNames: chunk => (isCompanionChunk(chunk.moduleIds) ? 'assets/companion-[hash].js' : 'assets/[name]-[hash].js'),
      },
    },
  },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:7700',
      '/ws': { target: 'ws://127.0.0.1:7700', ws: true },
    },
  },
});
