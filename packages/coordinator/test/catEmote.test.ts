import { afterEach, describe, expect, it } from 'vitest';
import { startCoordinator, type TestCoordinator } from './coordinator.ts';

// cat_emote: the router asks the companion cat to play a clip; it goes out on the live channel, nothing is stored.

const coordinators: TestCoordinator[] = [];
afterEach(async () => { for (const c of coordinators.splice(0)) await c.close(); });

async function call(c: TestCoordinator, args: unknown) {
  return c.mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'cat_emote', arguments: args } }, { threadId: 't1' });
}

describe('cat_emote', () => {
  it('is in the router tool list', async () => {
    const c = await startCoordinator([], { waitOnline: false });
    coordinators.push(c);
    const res = (await c.mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { threadId: 't1' })) as { result: { tools: Array<{ name: string }> } };
    expect(res.result.tools.map(t => t.name)).toContain('cat_emote');
  });

  it('publishes a live cat message, grin by default', async () => {
    const c = await startCoordinator([], { waitOnline: false });
    coordinators.push(c);
    expect(await call(c, {})).toMatchObject({ result: { content: [{ text: expect.stringContaining('grin') }] } });
    await call(c, { emote: 'wink' });
    expect(c.live.filter(m => m.kind === 'cat')).toEqual([{ kind: 'cat', emote: 'grin' }, { kind: 'cat', emote: 'wink' }]);
  });

  it('refuses a clip outside the safe list', async () => {
    const c = await startCoordinator([], { waitOnline: false });
    coordinators.push(c);
    for (const emote of ['Grumpy', 'sleep', 'Alert', '']) {
      expect(await call(c, { emote })).toMatchObject({ result: { isError: true } });
    }
    expect(c.live.some(m => m.kind === 'cat')).toBe(false);
  });
});
