import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { safeName, writeUpload } from '../src/uploads.ts';

const day = new Date('2026-12-09T10:00:00Z');

describe('safeName', () => {
  it('keeps a plain base name and drops anything path-like or unsafe', () => {
    expect(safeName('report.csv')).toBe('report.csv');
    expect(safeName('../../etc/passwd')).toBe('passwd');
    expect(safeName('C:\\Users\\x\\a b.txt')).toBe('a b.txt');
    expect(safeName('bad\u0000name\u001f.log')).toBe('badname.log');
    expect(safeName('a:b*c?"<>|.txt')).toBe('a_b_c_____.txt');
    expect(safeName('report.')).toBe('report');
    expect(safeName('notes. . ')).toBe('notes');
    expect(safeName('...')).toBeNull();
    expect(safeName('..')).toBeNull();
    expect(safeName('')).toBeNull();
    expect(safeName('x'.repeat(200) + '.txt')).toHaveLength(120);
    expect(safeName('x'.repeat(200) + '.txt')!.endsWith('.txt')).toBe(true);
    const emoji = safeName('😀'.repeat(100) + '.txt')!;
    expect(emoji.endsWith('.txt')).toBe(true);
    expect(emoji.isWellFormed()).toBe(true);
  });
});

describe('writeUpload', () => {
  const project = () => mkdtempSync(join(tmpdir(), 'sb-up-'));

  it('writes into .switchboard/uploads with the date, counts lines of text, and numbers a taken name', async () => {
    const dir = project();
    const a = await writeUpload(dir, 'log.txt', Readable.from([Buffer.from('a\nb\nc\n')]), day);
    expect(a).toEqual({ path: '.switchboard/uploads/2026-12-09-log.txt', size: 6, lines: 3 });
    expect(readFileSync(join(dir, a.path), 'utf8')).toBe('a\nb\nc\n');
    const b = await writeUpload(dir, 'log.txt', Readable.from([Buffer.from('x')]), day);
    expect(b.path).toBe('.switchboard/uploads/2026-12-09-log (2).txt');
    expect(b.lines).toBe(1);
  });

  it('gives null lines for a binary file', async () => {
    const r = await writeUpload(project(), 'pic.png', Readable.from([Buffer.from([0x89, 0x50, 0, 1, 2])]), day);
    expect(r.lines).toBeNull();
  });

  it('adds .switchboard/ to .git/info/exclude once, in a git project', async () => {
    const dir = project();
    mkdirSync(join(dir, '.git', 'info'), { recursive: true });
    writeFileSync(join(dir, '.git', 'info', 'exclude'), '# git ls-files --others --exclude-from=.git/info/exclude\n');
    await writeUpload(dir, 'a.txt', Readable.from([Buffer.from('a')]), day);
    await writeUpload(dir, 'b.txt', Readable.from([Buffer.from('b')]), day);
    const exclude = readFileSync(join(dir, '.git', 'info', 'exclude'), 'utf8');
    expect(exclude.match(/^\.switchboard\/$/gm)).toHaveLength(1);
  });

  it('deletes the partial file when the stream fails', async () => {
    const dir = project();
    const broken = new Readable({ read() { this.destroy(new Error('cut off')); } });
    await expect(writeUpload(dir, 'x.bin', broken, day)).rejects.toThrow('cut off');
    expect(() => readFileSync(join(dir, '.switchboard/uploads/2026-12-09-x.bin'))).toThrow();
  });

  it('counts CRLF lines and an empty file', async () => {
    const a = await writeUpload(project(), 'w.txt', Readable.from([Buffer.from('a\r\nb\r\nc')]), day);
    expect(a).toMatchObject({ size: 7, lines: 3 });
    const e = await writeUpload(project(), 'e.txt', Readable.from([]), day);
    expect(e).toMatchObject({ size: 0, lines: 0 });
  });

  it('skips the git exclude when .git is a file (worktree) and still saves', async () => {
    const dir = project();
    writeFileSync(join(dir, '.git'), 'gitdir: /elsewhere\n');
    const r = await writeUpload(dir, 'a.txt', Readable.from([Buffer.from('a')]), day);
    expect(readFileSync(join(dir, r.path), 'utf8')).toBe('a');
  });

  it('two uploads of one name started together both succeed with different files', async () => {
    const dir = project();
    const slow = (text: string) => Readable.from((async function* () {
      yield Buffer.from(text.slice(0, 1)); await new Promise(r => setTimeout(r, 20)); yield Buffer.from(text.slice(1));
    })());
    const [a, b] = await Promise.all([
      writeUpload(dir, 'same.txt', slow('AAAA'), day), writeUpload(dir, 'same.txt', slow('BBBB'), day),
    ]);
    expect(a.path).not.toBe(b.path);
    expect(readFileSync(join(dir, a.path), 'utf8')).toBe('AAAA');
    expect(readFileSync(join(dir, b.path), 'utf8')).toBe('BBBB');
  });

  it('a failed upload does not remove another upload of the same name', async () => {
    const dir = project();
    const ok = await writeUpload(dir, 'k.txt', Readable.from([Buffer.from('keep')]), day);
    const broken = new Readable({ read() { this.destroy(new Error('cut off')); } });
    await expect(writeUpload(dir, 'k.txt', broken, day)).rejects.toThrow('cut off');
    expect(readFileSync(join(dir, ok.path), 'utf8')).toBe('keep');
  });
});
