import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OutputLog } from '../src/outputLog.ts';

const file = () => join(mkdtempSync(join(tmpdir(), 'sb-log-')), 'p.jsonl');

describe('OutputLog', () => {
  it('numbers lines from 1 and writes them to the file', () => {
    const f = file();
    const log = new OutputLog(f);
    expect(log.append('a')).toBe(1);
    expect(log.append('b')).toBe(2);
    expect(log.lastSeq).toBe(2);
    expect(readFileSync(f, 'utf8')).toBe('a\nb\n');
  });

  it('reads from memory and falls back to the file for old lines', () => {
    const log = new OutputLog(file(), 2);
    for (const l of ['a', 'b', 'c', 'd']) log.append(l);
    expect(log.readFrom(3)).toEqual([{ seq: 3, line: 'c' }, { seq: 4, line: 'd' }]);
    expect(log.readFrom(1).map(x => x.line)).toEqual(['a', 'b', 'c', 'd']);
    expect(log.readFrom(5)).toEqual([]);
  });

  it('continues numbering after reopening an existing file', () => {
    const f = file();
    const first = new OutputLog(f);
    first.append('a'); first.append('b');
    const again = new OutputLog(f);
    expect(again.lastSeq).toBe(2);
    expect(again.append('c')).toBe(3);
    expect(again.readFrom(2).map(x => x.line)).toEqual(['b', 'c']);
  });

  it('tells subscribers about new lines until they unsubscribe', () => {
    const log = new OutputLog(file());
    const seen: number[] = [];
    const off = log.subscribe(seq => seen.push(seq));
    log.append('a');
    off();
    log.append('b');
    expect(seen).toEqual([1]);
  });
});
