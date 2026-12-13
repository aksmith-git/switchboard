// Files a task shares with the user (docs/architecture.md, "Shared files"). The coordinator registers a path once
// (POST /shares); the runner checks it then and answers an id, and only that id can be fetched (GET /shares/<id>), so
// no path from the network is ever opened by name after that. A file is shared only from inside its project or the
// temp folder (real paths, so a symlink out of either is refused), never from a secrets folder, and never past the cap.
// A project's .switchboard/uploads (the attachments the user sent) is the one part of .switchboard that may be shared.
// The share folder (<dataDir>/share, ~/.switchboard/share) is always allowed, for any project or the router, with no approval.
// A router has no project: it registers with an empty project name, so only the temp folder and absolute paths apply.
import { closeSync, createReadStream, fstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { SHARE_MAX_BYTES, type ShareRegistered } from '@switchboard/protocol';
import { safeName } from './uploads.ts';

/** A refusal with the HTTP status it answers with. */
export class ShareError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.name = 'ShareError'; this.status = status; }
}

/** Folders and files never shared, wherever they are under the allowed roots. */
const DENIED_DIRS = new Set(['.git', '.ssh', '.gnupg', '.aws', '.switchboard', '.kube', '.docker']);
const DENIED_FILE = /^(\.env(\..*)?|\.netrc|\.npmrc|\.pypirc|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|.*\.(pem|key|p12|pfx|keystore))$/i;
const KEEP_MS = 8 * 24 * 3600_000;

interface Root { path: string; free: boolean; project: boolean; share?: boolean }
interface Entry { path: string; at: number }

export interface ShareRegistryOptions {
  resolveProject: (name: string) => string;
  /** Persists the registry here (a JSON file), so links survive a runner restart. */
  file?: string;
  maxBytes?: number;
  /** Folders besides the project and the temp folder that files may be shared from, with the user's approval (default: none). */
  extraRoots?: string[];
  /** The share folder (<dataDir>/share): always allowed, from any project or the router, with no approval. Created when the registry starts. */
  shareDir?: string;
  tmp?: string;
  now?: () => number;
}

export class ShareRegistry {
  readonly #o: ShareRegistryOptions;
  readonly #entries = new Map<string, Entry>();

  constructor(o: ShareRegistryOptions) {
    this.#o = o;
    if (o.shareDir) { try { mkdirSync(o.shareDir, { recursive: true }); } catch { /* shared files from elsewhere still work */ } }
    if (o.file) {
      try {
        for (const [id, e] of Object.entries(JSON.parse(readFileSync(o.file, 'utf8')) as Record<string, Entry>)) {
          if (typeof e?.path === 'string' && typeof e.at === 'number') this.#entries.set(id, e);
        }
      } catch { /* no file yet, or unreadable: start empty */ }
    }
  }

  #now(): number { return (this.#o.now ?? Date.now)(); }
  #max(): number { return this.#o.maxBytes ?? SHARE_MAX_BYTES; }

  /**
   * The real folders files may be shared from: the project (when there is one) and the temp folder (free), then the
   * extra ones. base: where a relative path starts (the project); null with no project.
   */
  #roots(project: string): { roots: Root[]; base: string | null } {
    const real = (r: string) => { try { return realpathSync.native(r); } catch { return null; } };
    const all: Root[] = [
      ...(this.#o.shareDir ? [{ path: this.#o.shareDir, free: true, project: false, share: true }] : []),
      ...(project ? [{ path: this.#o.resolveProject(project), free: true, project: true }] : []),
      { path: this.#o.tmp ?? tmpdir(), free: true, project: false },
      ...(this.#o.extraRoots ?? []).map(path => ({ path, free: false, project: false })),
    ];
    const roots = all.flatMap(r => { const path = real(r.path); return path ? [{ ...r, path }] : []; });
    return { roots, base: roots.find(r => r.project)?.path ?? null };
  }

  /** Where a real path is allowed ('project': free; 'outside': needs the user's approval), or a ShareError. */
  #check(real: string, roots: Root[]): 'project' | 'outside' {
    const hits = roots.flatMap(r => {
      const rel = relative(r.path, real);
      return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel) ? [{ rel, free: r.free, project: r.project, share: !!r.share }] : [];
    });
    if (!hits.length) throw new ShareError(403, `only files inside the task's project, the temp folder or a shareable folder can be shared; to hand over any other file, copy it into the share folder${this.#shareHint()}`);
    // The share folder is checked as itself, even when a project folder happens to contain it.
    const first = hits.find(h => h.share) ?? hits[0]!;
    let parts = first.rel.split(sep);
    // The project's .switchboard/uploads holds only what the user attached themselves: it may be shared (what is under
    // it is checked like any other folder). The rest of .switchboard is never shared.
    if (first.project && parts.length > 2 && parts[0]!.toLowerCase() === '.switchboard' && parts[1]!.toLowerCase() === 'uploads') parts = parts.slice(2);
    if (parts.slice(0, -1).some(p => DENIED_DIRS.has(p.toLowerCase())) || DENIED_FILE.test(parts[parts.length - 1]!)) {
      throw new ShareError(403, `that file is in a protected place (secrets, keys, .git, .switchboard) and is never shared; if it is a file you need to share, copy it into the share folder${this.#shareHint()} and share the copy`);
    }
    return hits.some(h => h.free) ? 'project' : 'outside';
  }

  /** " (<path>)" for error text, or nothing when there is no share folder. */
  #shareHint(): string { return this.#o.shareDir ? ` (${this.#o.shareDir})` : ''; }

  /** Opens the file, checks it is a regular file within the cap; the caller owns the descriptor. */
  #open(real: string): { fd: number; size: number } {
    const fd = openSync(real, 'r');
    try {
      const st = fstatSync(fd);
      if (!st.isFile()) throw new ShareError(400, 'only regular files can be shared');
      if (st.size > this.#max()) throw new ShareError(413, `the file is too large to share (over ${Math.round(this.#max() / 1024 / 1024)} MB)`);
      return { fd, size: st.size };
    } catch (e) {
      closeSync(fd);
      throw e;
    }
  }

  /** Checks a task's file (absolute, or relative to its project) and answers an id for it. */
  register(project: string, requested: string): ShareRegistered {
    if (!requested || requested.includes('\0')) throw new ShareError(400, 'a file path is needed');
    const { roots, base } = this.#roots(project);
    const shareBase = roots.find(r => r.share)?.path ?? null;
    if (!base && !shareBase && !isAbsolute(requested)) throw new ShareError(400, 'give an absolute path, or name the project the file is in');
    let real: string;
    try {
      real = realpathSync.native(isAbsolute(requested) ? requested : resolve((base ?? shareBase)!, requested));
    } catch {
      throw new ShareError(404, 'there is no such file');
    }
    const scope = this.#check(real, roots);
    const { fd, size } = this.#open(real);
    closeSync(fd);
    this.#prune();
    const id = `rs_${randomBytes(16).toString('hex')}`;
    this.#entries.set(id, { path: real, at: this.#now() });
    this.#save();
    return { id, size, name: safeName(real) ?? 'file', scope };
  }

  /**
   * The shared file's bytes. Everything is checked again, since the file may have changed since it was shared: it must
   * still be inside an allowed root of the project the coordinator names.
   */
  read(id: string, project: string): { stream: Readable; size: number } {
    const e = this.#entries.get(id);
    if (!e || this.#now() - e.at > KEEP_MS) throw new ShareError(404, 'that file is no longer shared');
    let real: string;
    try { real = realpathSync.native(e.path); } catch { throw new ShareError(404, 'the file is gone'); }
    this.#check(real, this.#roots(project).roots);
    const { fd, size } = this.#open(real);
    return { stream: createReadStream(real, { fd, autoClose: true, end: Math.max(0, size - 1) }), size };
  }

  #prune(): void {
    const cutoff = this.#now() - KEEP_MS;
    for (const [id, e] of this.#entries) if (e.at < cutoff) this.#entries.delete(id);
  }

  #save(): void {
    if (!this.#o.file) return;
    try { writeFileSync(this.#o.file, JSON.stringify(Object.fromEntries(this.#entries)), { mode: 0o600 }); } catch { /* links last until restart */ }
  }
}
