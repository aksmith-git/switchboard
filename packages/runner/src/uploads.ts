// Files the user attaches, written into a project's .switchboard/uploads (docs/architecture.md, "Attachments").
// The project comes by name and the file name is reduced to a safe base name, so no path from the network reaches the
// file system. A git project gets .switchboard/ in .git/info/exclude, so uploads never show in git.
import { appendFileSync, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync } from 'node:fs';
import { extname, join, posix } from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { UploadWritten } from '@switchboard/protocol';

const MAX_NAME = 120;
export const UPLOADS_DIR = '.switchboard/uploads';

/**
 * The base name with no control characters, no characters Windows refuses and no trailing dots or spaces (Windows drops
 * them silently), at most 120 characters long; null when nothing is left.
 */
export function safeName(name: string): string | null {
  // oxlint-disable-next-line no-control-regex -- control characters are exactly what is removed
  const base = posix.basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').replace(/[:*?"<>|]/g, '_').trim().replace(/[. ]+$/, '');
  if (!base || base === '.' || base === '..') return null;
  if (base.length <= MAX_NAME) return base;
  const ext = extname(base).slice(0, 20);
  // Cut by code points, so a surrogate pair is never split.
  return Array.from(base.slice(0, base.length - extname(base).length)).slice(0, MAX_NAME - ext.length).join('') + ext;
}

const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Creates `<date>-<name>`, or `<date>-<stem> (2)<ext>` … when that is taken. 'wx' creates the file or fails, so two
 * uploads of one name never share a file; the caller owns the file it gets.
 */
function claimName(dir: string, name: string, now: Date): { file: string; fd: number } {
  const ext = extname(name), stem = name.slice(0, name.length - ext.length);
  for (let i = 1; i <= 1000; i++) {
    const candidate = `${dayOf(now)}-${i === 1 ? stem : `${stem} (${i})`}${ext}`;
    try { return { file: candidate, fd: openSync(join(dir, candidate), 'wx') }; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  throw new Error('too many files with this name');
}

/** Best effort: a worktree or submodule has a .git file (skipped), and a failure here never fails the upload. */
function excludeFromGit(projectDir: string): void {
  try {
    const git = join(projectDir, '.git');
    if (!existsSync(git) || !statSync(git).isDirectory()) return;
    const info = join(git, 'info');
    mkdirSync(info, { recursive: true });
    const file = join(info, 'exclude');
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
    if (/^\.switchboard\/$/m.test(text)) return;
    appendFileSync(file, `${text && !text.endsWith('\n') ? '\n' : ''}.switchboard/\n`);
  } catch { /* uploads still work; they may show in git */ }
}

/**
 * Streams body into the project's uploads folder. Answers the path inside the project (with forward slashes), the size,
 * and the line count when the file is text (no NUL byte, valid UTF-8 in its first 8 KB), else null.
 */
export async function writeUpload(projectDir: string, name: string, body: Readable, now: Date = new Date()): Promise<UploadWritten> {
  const clean = safeName(name);
  if (!clean) throw new Error('bad file name');
  const dir = join(projectDir, UPLOADS_DIR);
  mkdirSync(dir, { recursive: true });
  excludeFromGit(projectDir);
  const { file, fd } = claimName(dir, clean, now);
  const full = join(dir, file);
  let size = 0, newlines = 0, last = -1;
  let head = Buffer.alloc(0);
  const count = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      if (head.length < 8192) head = Buffer.concat([head, chunk.subarray(0, 8192 - head.length)]);
      for (let i = chunk.indexOf(10); i !== -1; i = chunk.indexOf(10, i + 1)) newlines++;
      last = chunk.length ? chunk[chunk.length - 1]! : last;
      done(null, chunk);
    },
  });
  const out = createWriteStream(full, { fd });
  try {
    await pipeline(body, count, out);
  } catch (e) {
    // This call created the file in claimName, so it is ours to remove.
    out.destroy(); // closes the descriptor if the pipeline has not
    rmSync(full, { force: true });
    throw e;
  }
  const text = !head.includes(0) && isUtf8Prefix(head);
  const lines = text ? (size === 0 ? 0 : newlines + (last === 10 ? 0 : 1)) : null;
  return { path: `${UPLOADS_DIR}/${file}`, size, lines };
}

/** Valid UTF-8, allowing a character cut off at the end of the 8 KB sample. */
function isUtf8Prefix(b: Buffer): boolean {
  for (let cut = 0; cut <= 3 && cut <= b.length; cut++) {
    try { new TextDecoder('utf-8', { fatal: true }).decode(b.subarray(0, b.length - cut)); return true; } catch { /* try shorter */ }
  }
  return false;
}
