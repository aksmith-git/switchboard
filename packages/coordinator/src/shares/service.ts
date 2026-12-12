// Files a task shares with the user (docs/architecture.md, "Shared files"). The file stays on its machine: the runner
// checks it and keeps its own id for it, the coordinator keeps a row with an unguessable id and an expiry, and
// GET /api/files/<id> streams the bytes from the runner through the coordinator, never storing them.
import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import { SHARE_MAX_BYTES, type TaskEventBody } from '@switchboard/protocol';
import { ApiError } from '../errors.ts';
import type { Machines } from '../machines/registry.ts';
import { LinkError } from '../machines/link.ts';
import { taskStream, type SharedFileRow, type Store } from '../store/store.ts';
import { shareType } from './mime.ts';

/** How long a link works. */
export const SHARE_TTL_MS = 7 * 24 * 3600_000;

export interface SharedLink { url: string; downloadUrl: string; name: string; size: number; expiresAt: string }

/** A name from the task: its base name only, no control characters, at most 200 characters. */
export function cleanName(name: string): string {
  // oxlint-disable-next-line no-control-regex -- control characters are exactly what is removed
  const base = basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return Array.from(base).slice(0, 200).join('');
}

/** Asks the user whether a task may share a file outside its project: true when they allow it. */
export type ShareApproval = (taskId: string, what: { path: string; name?: string; size: number }) => Promise<boolean>;

export class SharedFiles {
  readonly #o: { store: Store; machines: Machines; approve: ShareApproval; now: () => number };

  constructor(o: { store: Store; machines: Machines; approve: ShareApproval; now?: () => number }) {
    this.#o = { ...o, now: o.now ?? Date.now };
  }

  /** The task shares a file on its machine. Throws an Error whose message the task's Claude reads. */
  async share(taskId: string, path: string, displayName?: string): Promise<SharedLink> {
    const task = this.#o.store.getTask(taskId);
    if (!task) throw new Error('no such task');
    if (!this.#o.machines.isOnline(task.machine)) throw new Error(`the ${task.machine} is offline`);
    const link = this.#o.machines.link(task.machine);
    if (!link.features().includes('share-files')) throw new Error(`update the runner on the ${task.machine} to share files`);
    let reg;
    try {
      reg = await link.registerShare(task.project, path);
    } catch (e) {
      throw new Error(e instanceof LinkError ? e.message : (e as Error).message);
    }
    if (reg.size > SHARE_MAX_BYTES) throw new Error('the file is too large to share');
    // A file inside the project or the temp folder goes at once; one in another shareable folder (Downloads) needs the OK.
    if (reg.scope === 'outside' && !await this.#o.approve(taskId, { path, ...(displayName ? { name: displayName } : {}), size: reg.size })) {
      throw new Error(`${path} is outside the project and was not approved for sharing`);
    }
    // A display name without an extension keeps the file's own, so the type (and Open or Download) still follows the file.
    const ext = /\.[A-Za-z0-9]+$/.exec(reg.name)?.[0] ?? '';
    const asked = cleanName(displayName ?? '');
    const name = !asked ? reg.name : /\.[A-Za-z0-9]+$/.test(asked) ? asked : `${asked}${ext}`;
    // The type follows the file's own name, never the display name.
    const type = shareType(reg.name);
    const id = `sf_${randomBytes(24).toString('base64url')}`;
    const expiresAt = new Date(this.#o.now() + SHARE_TTL_MS).toISOString();
    this.#o.store.insertSharedFile({
      id, taskId, threadId: task.threadId, machine: task.machine, project: task.project, runnerId: reg.id,
      name: name, mime: type.mime, size: reg.size, expiresAt,
    });
    this.#o.store.appendEvent<TaskEventBody>(taskStream(taskId), {
      type: 'file_shared', shareId: id, name: name, mime: type.mime, size: reg.size, inline: type.inline, expiresAt,
    });
    this.#o.store.audit('file_shared', 'user', `${name} (${reg.size} bytes)`, { machine: task.machine, taskId });
    return { url: `/api/files/${id}`, downloadUrl: `/api/files/${id}?download=1`, name: name, size: reg.size, expiresAt };
  }

  /** The row for a link, or 404 (unknown or expired: the same answer, so an id's existence is not revealed). */
  find(id: string): SharedFileRow {
    const row = this.#o.store.getSharedFile(id);
    if (!row || Date.parse(row.expiresAt) <= this.#o.now()) throw new ApiError(404, 'not_found', 'this shared file does not exist or its link has expired');
    return row;
  }

  /** The file's bytes from its runner. */
  async open(row: SharedFileRow, signal: AbortSignal): Promise<Response> {
    if (!this.#o.machines.isOnline(row.machine)) throw new ApiError(409, 'offline', `the ${row.machine} is offline, so the file cannot be fetched right now`);
    try {
      return await this.#o.machines.link(row.machine).fetchShare(row.runnerId, row.project, signal);
    } catch (e) {
      throw new ApiError(502, 'runner_failed', (e as Error).message);
    }
  }

  sweep(): void { this.#o.store.deleteExpiredSharedFiles(new Date(this.#o.now()).toISOString()); }
}
