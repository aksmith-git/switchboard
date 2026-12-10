// Attachments (docs/architecture.md, "Attachments"): uploads kept per thread, copied into a task's
// project through its runner before the message goes, and turned into content blocks for Claude.
import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import { INLINE_MESSAGE_MAX, type AttachmentRecord, type UploadInfo } from '@switchboard/protocol';
import type { ContentBlock } from '../claude/lines.ts';
import { ApiError } from '../errors.ts';
import type { Machines } from '../machines/registry.ts';
import type { Store } from '../store/store.ts';
import { TooLarge, type UploadFiles } from './files.ts';
import { attachmentKind } from './message.ts';

export const UPLOAD_MAX_BYTES = 200 * 1024 * 1024;

export class Attachments {
  readonly #o: { store: Store; files: UploadFiles; machines: Machines; maxBytes: number; log: (message: string) => void };
  constructor(o: { store: Store; files: UploadFiles; machines: Machines; maxBytes?: number; log?: (message: string) => void }) {
    this.#o = { ...o, maxBytes: o.maxBytes ?? UPLOAD_MAX_BYTES, log: o.log ?? (() => {}) };
  }

  async upload(threadId: string, name: string, mime: string, body: Readable): Promise<UploadInfo> {
    if (!this.#o.store.getThread(threadId)) throw new ApiError(404, 'not_found', 'there is no such thread');
    const id = `up_${randomBytes(8).toString('hex')}`;
    let size: number;
    try {
      size = await this.#o.files.write(id, body, this.#o.maxBytes);
    } catch (e) {
      if (e instanceof TooLarge) throw new ApiError(413, 'too_large', e.message);
      throw e;
    }
    const clean = name.trim().slice(0, 200) || 'file';
    const type = mime || 'application/octet-stream';
    this.#o.store.insertUpload({ id, threadId, name: clean, mime: type, size });
    return { id, name: clean, mime: type, size, kind: attachmentKind(type, size) };
  }

  /**
   * The uploads for ids, in order; 404 for an id that is not this thread's. Inline files past INLINE_MESSAGE_MAX in all
   * are only saved, so one message's line stays within the runner link's limit.
   */
  resolve(threadId: string, ids: readonly string[]): UploadInfo[] {
    if (new Set(ids).size !== ids.length) throw new ApiError(400, 'bad_request', 'the same attachment is listed twice');
    let inlineBytes = 0;
    return ids.map(id => {
      const u = this.#o.store.getUpload(id);
      if (!u || u.threadId !== threadId) throw new ApiError(404, 'not_found', `attachment ${id} not found in this thread`);
      let kind = attachmentKind(u.mime, u.size);
      if (kind === 'inline') {
        if (inlineBytes + u.size > INLINE_MESSAGE_MAX) kind = 'saved';
        else inlineBytes += u.size;
      }
      return { id: u.id, name: u.name, mime: u.mime, size: u.size, kind };
    });
  }

  /** Copies each upload into the project on the machine (all before any message goes); answers the records. */
  async saveTo(machine: string, project: string, uploads: readonly UploadInfo[]): Promise<AttachmentRecord[]> {
    if (!uploads.length) return [];
    const link = this.#o.machines.link(machine);
    if (!link.features().includes('uploads')) {
      throw new ApiError(409, 'conflict', `update the runner on the ${machine} to send files`);
    }
    // If a later file fails, the earlier ones stay in the project (the message is not sent; a retry writes numbered copies).
    const out: AttachmentRecord[] = [];
    for (const u of uploads) {
      try {
        const w = await link.putUpload(project, u.name, this.#o.files.stream(u.id));
        out.push({ ...u, path: w.path, lines: w.lines });
      } catch (e) {
        throw new ApiError(502, 'runner_failed', `the ${machine} could not save ${u.name}: ${(e as Error).message}`);
      }
    }
    return out;
  }

  /** The image and document blocks for the inline records, in order. */
  blocks(records: readonly AttachmentRecord[]): ContentBlock[] {
    return records.filter(r => r.kind === 'inline').map(r => ({
      type: r.mime === 'application/pdf' ? 'document' : 'image',
      source: { type: 'base64', media_type: r.mime, data: this.#o.files.read(r.id).toString('base64') },
    }));
  }

  /** The upload's file as a stream (for GET /api/uploads/:id; the route looks up the row itself). */
  stream(id: string): Readable { return this.#o.files.stream(id); }

  markSent(records: readonly { id: string }[]): void { this.#o.store.markUploadsSent(records.map(r => r.id)); }

  /**
   * Deletes uploads (rows and files): a deleted thread's, or ones never sent within a day. Never throws: a file that
   * cannot be deleted (busy, say) is logged and keeps its row, so the next sweep tries again.
   */
  remove(ids: readonly string[]): void {
    const gone: string[] = [];
    for (const id of ids) {
      try {
        this.#o.files.remove(id);
        gone.push(id);
      } catch (e) {
        this.#o.log(`could not delete upload ${id}: ${(e as Error).message}`);
      }
    }
    try {
      this.#o.store.deleteUploads(gone);
    } catch (e) {
      this.#o.log(`could not delete upload rows: ${(e as Error).message}`);
    }
  }
  sweep(nowMs: number): void { this.remove(this.#o.store.unsentUploadsBefore(new Date(nowMs - 24 * 3600_000).toISOString())); }
}
