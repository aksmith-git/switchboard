import { describe, expect, it } from 'vitest';
import { Cached } from '../src/cache.ts';

describe('Cached', () => {
  it('reuses the value within the TTL and refreshes after it', async () => {
    let calls = 0;
    const c = new Cached(async () => ++calls, 1000);
    expect(await c.get(0)).toBe(1);
    expect(await c.get(999)).toBe(1);
    expect(await c.get(1000)).toBe(2);
  });
});
