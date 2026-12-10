import { describe, expect, it } from 'vitest';
import { KeyedMutex } from '../src/tasks/mutex.ts';

describe('KeyedMutex', () => {
  it('runs work for one key in order and other keys alongside', async () => {
    const m = new KeyedMutex();
    const log: string[] = [];
    const job = (tag: string, ms: number) => async () => {
      log.push(`${tag}+`);
      await new Promise(r => setTimeout(r, ms));
      log.push(`${tag}-`);
      return tag;
    };
    const results = await Promise.all([m.run('a', job('a1', 40)), m.run('a', job('a2', 1)), m.run('b', job('b1', 1))]);
    expect(results).toEqual(['a1', 'a2', 'b1']);
    expect(log.indexOf('a2+')).toBeGreaterThan(log.indexOf('a1-'));
    expect(log.indexOf('b1+')).toBeLessThan(log.indexOf('a1-'));
  });

  it('carries on after a failure', async () => {
    const m = new KeyedMutex();
    await expect(m.run('a', async () => { throw new Error('x'); })).rejects.toThrow('x');
    expect(await m.run('a', async () => 1)).toBe(1);
  });
});
