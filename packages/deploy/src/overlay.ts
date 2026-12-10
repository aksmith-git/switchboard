// The private assets overlay: files kept outside the repository (for example a custom companion model) that are copied
// over packages/web/public before the web app is built, so any checkout builds and deploys the same private assets.
// The overlay directory is laid out like packages/web/public (companion/cat.glb lands at public/companion/cat.glb).
// It is optional: without it the app builds and runs with the public defaults. scripts/apply-overlay.ts runs this
// before every web build; scripts/deploy.ts verifies the result on the hub.
import { createHash } from 'node:crypto';
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const DEFAULT_OVERLAY_DIR = join('~', '.switchboard', 'private', 'overlay');

export interface OverlayFile {
  /** Path relative to the overlay and to packages/web/public, always with forward slashes. */
  rel: string;
  sha256: string;
  bytes: number;
}

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** Resolves a configured overlay path: `~` is the home folder; relative paths are taken from the home folder too. */
export function resolveOverlayDir(configured: string | undefined, home: string = homedir()): string {
  const raw = (configured ?? '').trim() || DEFAULT_OVERLAY_DIR;
  if (raw === '~') return home;
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return join(home, raw.slice(2));
  return isAbsolute(raw) ? resolve(raw) : resolve(home, raw);
}

/** Is `child` the same as `parent` or inside it? */
export function isInside(parent: string, child: string): boolean {
  const r = relative(parent, child);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
}

/**
 * Every regular file under the overlay, sorted, with its hash. Dot files (.DS_Store) and symbolic links are skipped, so
 * nothing outside the overlay can be pulled in through it. A missing directory is an empty list.
 */
export function listOverlay(dir: string): OverlayFile[] {
  const out: OverlayFile[] = [];
  const walk = (d: string): void => {
    let names: string[];
    try {
      names = readdirSync(d).sort();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' && d === dir) return;
      throw e;
    }
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) {
        const bytes = readFileSync(p);
        out.push({ rel: relative(dir, p).split(sep).join('/'), sha256: sha256(bytes), bytes: bytes.length });
      }
    }
  };
  walk(dir);
  return out;
}

export interface OverlayResult {
  dir: string;
  /** False when the overlay directory does not exist (the public default). */
  present: boolean;
  applied: OverlayFile[];
}

/**
 * Copies the overlay over the public folder. Refuses an overlay that lives inside the repository (the point is that
 * private files stay out of it) and one that is the public folder itself.
 */
export function applyOverlay(dir: string, publicDir: string, repoDir?: string): OverlayResult {
  const overlay = resolve(dir);
  const pub = resolve(publicDir);
  if (isInside(pub, overlay) || isInside(overlay, pub)) throw new Error('the overlay directory must not contain or sit inside packages/web/public');
  if (repoDir && isInside(resolve(repoDir), overlay)) throw new Error('the overlay directory must be outside the repository');
  let present = true;
  try {
    present = statSync(overlay).isDirectory();
  } catch {
    present = false;
  }
  if (!present) return { dir: overlay, present: false, applied: [] };
  // After the checks above, so a link into the repo is refused too.
  const real = realpathSync(overlay);
  if (repoDir && isInside(realpathSync(repoDir), real)) throw new Error('the overlay directory must be outside the repository');
  const applied = listOverlay(overlay);
  for (const f of applied) {
    const to = join(pub, ...f.rel.split('/'));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(overlay, ...f.rel.split('/')), to);
  }
  return { dir: overlay, present: true, applied };
}

/** What differs between the overlay's files and the same files in a built folder: [] = identical. */
export function verifyOverlay(files: readonly OverlayFile[], built: (rel: string) => string | null): string[] {
  const problems: string[] = [];
  for (const f of files) {
    const got = built(f.rel);
    if (got === null) problems.push(`${f.rel}: missing`);
    else if (got !== f.sha256) problems.push(`${f.rel}: hash ${got.slice(0, 12)} is not the overlay's ${f.sha256.slice(0, 12)}`);
  }
  return problems;
}

/** The lines to print about an applied overlay. */
export function describeOverlay(r: OverlayResult): string[] {
  if (!r.present) {
    return [
      '!!! private assets overlay: NOT FOUND, building with the public defaults (no custom assets) !!!',
      `    looked in ${r.dir}; set "privateOverlay" in ~/.switchboard/deploy.json or SWITCHBOARD_OVERLAY_DIR to change it`,
    ];
  }
  if (r.applied.length === 0) return [`private assets overlay: ${r.dir} is empty, nothing applied`];
  return [
    `private assets overlay: applied ${r.applied.length} file${r.applied.length === 1 ? '' : 's'} from ${r.dir}`,
    ...r.applied.map(f => `  ${f.rel}  sha256 ${f.sha256}  ${f.bytes} bytes`),
  ];
}
