import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { teeConsole } from '../src/fileLog.ts';

describe('teeConsole', () => {
  it('appends each log line to the file with a timestamp, and still writes to the console', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'sb-log-')), 'logs', 'runner.log');
    const seen: string[] = [];
    const target = { log: (...a: unknown[]) => seen.push(`log ${a.join(' ')}`), error: (...a: unknown[]) => seen.push(`error ${a.join(' ')}`) };
    teeConsole(file, target, () => new Date('2026-12-08T10:00:00.000Z'));
    target.log('runner on', 7710);
    target.error('cannot listen');
    expect(seen).toEqual(['log runner on 7710', 'error cannot listen']);
    expect(readFileSync(file, 'utf8')).toBe('2026-12-08T10:00:00.000Z runner on 7710\n2026-12-08T10:00:00.000Z cannot listen\n');
  });
});
