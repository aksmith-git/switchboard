import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clipText, forEachLine, Last, parseObject, readFirstLine, readHeadTail } from '../src/jsonLines.ts';

const file = (content: string | Buffer) => {
  const f = join(mkdtempSync(join(tmpdir(), 'sb-jl-')), 'x.jsonl');
  writeFileSync(f, content);
  return f;
};

describe('jsonLines', () => {
  it('parses objects only', () => {
    expect(parseObject('{"a":1}')).toEqual({ a: 1 });
    for (const bad of ['null', '42', '[1]', '"s"', '{"a":', '']) expect(parseObject(bad)).toBeNull();
  });

  it('reads every line across chunk edges, with or without a final newline', async () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `line ${i} ${'z'.repeat(i % 700)}`);
    for (const end of ['', '\n']) {
      const got: string[] = [];
      await forEachLine(file(lines.join('\n') + end), l => got.push(l));
      expect(got).toEqual(lines);
    }
  });

  it('skips a line longer than the limit, whole, and goes on', async () => {
    const got: string[] = [];
    await forEachLine(file(`a\n${'x'.repeat(5000)}\nb\n`), l => got.push(l), 1000);
    expect(got).toEqual(['a', 'b']);
  });

  it('gives the first line only when it ends in time', async () => {
    expect(await readFirstLine(file('first\nsecond'), 100)).toBe('first');
    expect(await readFirstLine(file('only'), 100)).toBe('only');
    expect(await readFirstLine(file('x'.repeat(500)), 100)).toBeNull();
    expect(await readFirstLine(file(''), 100)).toBeNull();
  });

  it('reads the head and tail of a big file', async () => {
    const f = file('a'.repeat(100) + 'b'.repeat(100));
    expect(await readHeadTail(f, 200, 10)).toEqual({ head: 'a'.repeat(10), tail: 'b'.repeat(10) });
    expect(await readHeadTail(f, 200, 100)).toEqual({ head: 'a'.repeat(100) + 'b'.repeat(100), tail: '' });
  });

  it('clips text and keeps the last items', () => {
    expect(clipText('abc', 5)).toBe('abc');
    expect(clipText('abcdefgh', 3)).toBe('abc\n\n… (5 more characters not shown)');
    const l = new Last<number>(3);
    for (let i = 0; i < 100; i++) l.push(i);
    expect(l.items).toEqual([97, 98, 99]);
  });
});
