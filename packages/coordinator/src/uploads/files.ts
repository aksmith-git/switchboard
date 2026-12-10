// Uploaded files on the coordinator's disk: <dir>/<id>, written whole or not at all.
import { createReadStream, createWriteStream, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export class TooLarge extends Error {}

export class UploadFiles {
  readonly #dir: string;
  constructor(dir: string) { this.#dir = dir; mkdirSync(dir, { recursive: true }); }
  path(id: string): string { return join(this.#dir, id); }
  /**
   * Streams body to the file; throws TooLarge (and keeps nothing) past max bytes. Answers the size. The rest of a body
   * that is too large is read and dropped, not cut off: cutting the request would end the connection before the 413.
   */
  async write(id: string, body: Readable, max: number): Promise<number> {
    let size = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _e, done) {
        size += chunk.length;
        done(null, size > max ? undefined : chunk);
      },
    });
    try {
      await pipeline(body, limit, createWriteStream(this.path(id)));
    } catch (e) {
      rmSync(this.path(id), { force: true });
      throw e;
    }
    if (size > max) {
      rmSync(this.path(id), { force: true });
      throw new TooLarge(`the file is too large (over ${Math.round(max / 1024 / 1024)} MB)`);
    }
    return size;
  }
  read(id: string): Buffer { return readFileSync(this.path(id)); }
  stream(id: string): Readable { return createReadStream(this.path(id)); }
  remove(id: string): void { rmSync(this.path(id), { force: true }); }
}
