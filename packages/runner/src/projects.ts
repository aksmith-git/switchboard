import { readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync, type Dirent } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ProjectDetail } from '@switchboard/protocol';
import { RunnerError } from './errors.ts';

/**
 * The project allowlist: a name from this runner's own config → its real folder (symlinks and junctions resolved).
 * Callers only ever send names, so no path from the network reaches the file system.
 */
export function resolveProject(projects: Record<string, string>, name: string): string {
  if (!Object.hasOwn(projects, name)) {
    throw new RunnerError('unknown_project', `project '${name}' is not in this runner's allowlist`);
  }
  try {
    return realpathSync.native(resolve(projects[name]));
  } catch {
    throw new RunnerError('unknown_project', `project '${name}' points at a folder that does not exist`);
  }
}

const MAX_NAME = 64;

/** A project name from a folder name: lower case, runs of other characters become `-`, at most 64 characters. */
export function slugify(folder: string): string {
  return folder.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, MAX_NAME).replace(/-+$/, '');
}

/** `<base>-<suffix>`, shortening the base so the whole name stays within 64 characters. */
function withSuffix(base: string, suffix: string): string {
  return `${base.slice(0, MAX_NAME - suffix.length - 1).replace(/-+$/, '')}-${suffix}`;
}

export interface ProjectRoot { path: string; tag: string }
export interface FoundFolder { folder: string; path: string; tag: string }

/**
 * Names for the projects: explicit ones keep their names and win; each found folder gets its slug, or `<slug>-<tag>`
 * when the slug is taken, or `<slug>-<tag>-2`, `-3`… after that. `previous` (path → name: every name a folder has had,
 * kept across restarts) keeps a folder's name for good: a folder found later never takes it, even while the folder that
 * has it is gone for a while.
 */
export function nameProjects(
  explicit: Record<string, string>, found: FoundFolder[], previous: ReadonlyMap<string, string> = new Map(),
  samePath: (a: string, b: string) => boolean = (a, b) => a === b,
): ProjectDetail[] {
  const out: ProjectDetail[] = Object.entries(explicit).map(([name, path]) => ({ name, path, root: null }));
  const taken = new Set(out.map(p => p.name));
  const reserved = new Set(previous.values());
  const stored = (path: string): string | undefined => {
    for (const [p, name] of previous) if (samePath(p, path)) return name;
    return undefined;
  };
  const fresh = found.filter(f => slugify(f.folder) && !out.some(p => samePath(resolve(p.path), resolve(f.path))));
  const named = new Map<FoundFolder, string>();
  for (const f of fresh) {
    const old = stored(f.path);
    if (old && !taken.has(old)) { named.set(f, old); taken.add(old); }
  }
  const free = (name: string) => !taken.has(name) && !reserved.has(name);
  for (const f of fresh) {
    if (named.has(f)) continue;
    const slug = slugify(f.folder);
    let name = slug;
    if (!free(name)) name = withSuffix(slug, f.tag);
    for (let n = 2; !free(name); n++) name = withSuffix(slug, `${f.tag}-${n}`);
    named.set(f, name);
    taken.add(name);
  }
  for (const f of fresh) out.push({ name: named.get(f)!, path: f.path, root: f.tag });
  return out;
}

function isFolder(root: string, d: Dirent): boolean {
  if (d.isDirectory()) return true;
  if (!d.isSymbolicLink()) return false;
  try { return statSync(join(root, d.name)).isDirectory(); } catch { return false; }
}

/** The direct subfolders of each root, sorted by name; names starting with `_` or `.` are skipped, as are missing roots. */
export function scanRoots(roots: ProjectRoot[]): FoundFolder[] {
  const out: FoundFolder[] = [];
  for (const root of roots) {
    let entries: Dirent[];
    try { entries = readdirSync(root.path, { withFileTypes: true }); } catch { continue; }
    const folders = entries.filter(d => !d.name.startsWith('_') && !d.name.startsWith('.') && isFolder(root.path, d))
      .map(d => d.name).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b));
    for (const folder of folders) out.push({ folder, path: join(root.path, folder), tag: root.tag });
  }
  return out;
}

/** The saved names (path → name); empty when the file is missing or not a JSON object of strings. */
export function readNames(file: string): Map<string, string> {
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return new Map();
    return new Map(Object.entries(data).filter((e): e is [string, string] => typeof e[1] === 'string' && slugify(e[1]) === e[1]));
  } catch {
    return new Map();
  }
}

export interface ProjectCatalogOptions {
  projects: Record<string, string>;
  roots: ProjectRoot[];
  platform: NodeJS.Platform;
  /** Rescan the roots at most this often (default 30 s). */
  rescanMs?: number;
  /**
   * Where every found folder's name is kept (path → name, JSON), so names survive restarts: the runner's data folder's
   * project-names.json. Absent: names are kept only while the runner runs.
   */
  namesFile?: string;
  log?: (message: string) => void;
  now?: () => number;
}

/** The runner's projects: the explicit ones and every folder under the roots, rescanned at most every 30 s. */
export class ProjectCatalog {
  readonly #o: ProjectCatalogOptions;
  #list: ProjectDetail[] = [];
  #paths: Record<string, string> = {};
  #scannedAt = -Infinity;
  /** Every name a found folder has had (path → name), including folders that are gone for now. */
  #known = new Map<string, string>();

  constructor(o: ProjectCatalogOptions) {
    this.#o = o;
    if (o.namesFile) this.#known = readNames(o.namesFile);
  }

  /** Every project, rescanning first when the last scan is older than rescanMs. */
  list(): ProjectDetail[] {
    this.#fresh();
    return this.#list.map(p => ({ ...p }));
  }

  /** Name → folder, for resolveProject and the session store. */
  paths(): Record<string, string> {
    this.#fresh();
    return this.#paths;
  }

  /** The real folder of a project (the strict allowlist: only these names, resolved with realpath). */
  resolve(name: string): string {
    return resolveProject(this.paths(), name);
  }

  /** Scans now, whatever the time since the last scan. */
  rescan(): void {
    const win = this.#o.platform === 'win32';
    const samePath = (a: string, b: string) => (win ? a.toLowerCase() === b.toLowerCase() : a === b);
    this.#list = nameProjects(this.#o.projects, scanRoots(this.#o.roots), this.#known, samePath);
    const paths: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const p of this.#list) paths[p.name] = p.path;
    this.#paths = paths;
    this.#scannedAt = this.#now();
    this.#remember(samePath);
  }

  /** Adds this scan's names to the known ones (a folder renamed by a clash with an explicit project gets its new one). */
  #remember(samePath: (a: string, b: string) => boolean): void {
    let changed = false;
    for (const p of this.#list) {
      if (p.root === null) continue;
      const key = [...this.#known.keys()].find(k => samePath(k, p.path));
      if (key !== undefined && this.#known.get(key) === p.name) continue;
      if (key !== undefined) this.#known.delete(key);
      this.#known.set(p.path, p.name);
      changed = true;
    }
    if (changed && this.#o.namesFile) {
      try {
        const tmp = `${this.#o.namesFile}.tmp`;
        writeFileSync(tmp, `${JSON.stringify(Object.fromEntries(this.#known), null, 2)}\n`);
        renameSync(tmp, this.#o.namesFile);
      } catch (e) {
        this.#o.log?.(`could not save the project names: ${(e as Error).message}`);
      }
    }
  }

  #fresh(): void {
    if (this.#now() - this.#scannedAt >= (this.#o.rescanMs ?? 30_000)) this.rescan();
  }

  #now(): number {
    return (this.#o.now ?? Date.now)();
  }
}
