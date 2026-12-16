import { open } from 'node:fs/promises';

// Bounded reading of JSON Lines session files (Claude Code's and Codex's), which can be hundreds of MB, hold a line cut
// short by a crash, or not be JSON at all. Files are only ever opened for reading.

const CHUNK = 1024 * 1024;
/** A longer line is skipped whole (a huge tool output); it never holds more than this in memory. */
export const MAX_LINE_BYTES = 16 * 1024 * 1024;

/** JSON.parse that gives null for anything but an object (a cut line, `null`, a number). */
export function parseObject(line: string): Record<string, unknown> | null {
  try {
    const o: unknown = JSON.parse(line);
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Calls onLine for every line of the file in order (without its newline); a line over maxLine bytes is skipped. */
export async function forEachLine(file: string, onLine: (line: string) => void, maxLine = MAX_LINE_BYTES): Promise<void> {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(CHUNK);
    let parts: Buffer[] = [];
    let pending = 0;
    let skipping = false;
    const flush = () => {
      if (!skipping && pending > 0) onLine(Buffer.concat(parts, pending).toString('utf8'));
      parts = [];
      pending = 0;
      skipping = false;
    };
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, CHUNK, null);
      if (bytesRead === 0) break;
      let start = 0;
      for (;;) {
        const nl = buf.indexOf(10, start);
        const end = nl === -1 || nl >= bytesRead ? bytesRead : nl;
        if (!skipping) {
          if (pending + (end - start) > maxLine) {
            skipping = true;
            parts = [];
            pending = 0;
          } else if (end > start) {
            parts.push(Buffer.from(buf.subarray(start, end)));
            pending += end - start;
          }
        }
        if (end === bytesRead) break;
        flush();
        start = end + 1;
      }
    }
    flush();
  } finally {
    await fh.close();
  }
}

/** The first line of a file, if it ends within max bytes (else null). */
export async function readFirstLine(file: string, max: number): Promise<string | null> {
  const fh = await open(file, 'r');
  try {
    const parts: Buffer[] = [];
    let total = 0;
    const buf = Buffer.alloc(Math.min(CHUNK, max));
    while (total < max) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, max - total), null);
      if (bytesRead === 0) break;
      const nl = buf.subarray(0, bytesRead).indexOf(10);
      if (nl !== -1) {
        parts.push(Buffer.from(buf.subarray(0, nl)));
        return Buffer.concat(parts).toString('utf8');
      }
      parts.push(Buffer.from(buf.subarray(0, bytesRead)));
      total += bytesRead;
    }
    // A file that is one line with no newline at the end.
    return total < max && total > 0 ? Buffer.concat(parts).toString('utf8') : null;
  } finally {
    await fh.close();
  }
}

/** The first and last `chunk` bytes of a file (the whole file in head when it is small). */
export async function readHeadTail(file: string, size: number, chunk: number): Promise<{ head: string; tail: string }> {
  const fh = await open(file, 'r');
  try {
    if (size <= 2 * chunk) {
      const buf = Buffer.alloc(size);
      const { bytesRead } = await fh.read(buf, 0, size, 0);
      return { head: buf.subarray(0, bytesRead).toString('utf8'), tail: '' };
    }
    const head = Buffer.alloc(chunk);
    const tail = Buffer.alloc(chunk);
    const h = await fh.read(head, 0, chunk, 0);
    const t = await fh.read(tail, 0, chunk, size - chunk);
    return { head: head.subarray(0, h.bytesRead).toString('utf8'), tail: tail.subarray(0, t.bytesRead).toString('utf8') };
  } finally {
    await fh.close();
  }
}

/** A message's text clipped for the app, with how much was left out. */
export function clipText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n\n… (${text.length - max} more characters not shown)` : text;
}

/** Keeps the last n items pushed. */
export class Last<T> {
  readonly #items: T[] = [];
  readonly #n: number;
  constructor(n: number) { this.#n = n; }
  push(x: T): void {
    this.#items.push(x);
    if (this.#items.length > this.#n * 2) this.#items.splice(0, this.#items.length - this.#n);
  }
  get items(): T[] { return this.#items.slice(-this.#n); }
}
