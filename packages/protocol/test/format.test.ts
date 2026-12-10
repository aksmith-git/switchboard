import { describe, expect, it } from 'vitest';
import { formatSize } from '../src/format.ts';

describe('formatSize', () => {
  it('uses B, KB, MB and GB with one decimal from 10 KB down', () => {
    expect(formatSize(0)).toBe('0 B');
    expect(formatSize(812)).toBe('812 B');
    expect(formatSize(1536)).toBe('1.5 KB');
    expect(formatSize(48.2 * 1024 * 1024)).toBe('48.2 MB');
    expect(formatSize(300 * 1024)).toBe('300 KB');
    expect(formatSize(2.5 * 1024 ** 3)).toBe('2.5 GB');
  });
});
