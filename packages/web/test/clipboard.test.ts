import { describe, expect, it } from 'vitest';
import { copyText, type ClipboardEnv } from '../src/clipboard.ts';

/** A fake browser: which clipboard calls happened, in order, and which of them fail. */
function fakeEnv(o: { item?: boolean; write?: 'ok' | 'reject' | 'none'; writeText?: 'ok' | 'reject' | 'none'; exec?: boolean } = {}) {
  const calls: string[] = [];
  const copied: string[] = [];
  class FakeItem {
    readonly data: Record<string, Promise<Blob>>;
    constructor(data: Record<string, Promise<Blob>>) { this.data = data; }
  }
  const env: ClipboardEnv = {
    clipboard: {
      ...(o.write === 'none' ? {} : {
        write: async (items: unknown[]) => {
          calls.push('write');
          const blob = await (items[0] as FakeItem).data['text/plain'];
          if (o.write === 'reject') throw new Error('write refused');
          copied.push(await blob.text());
        },
      }),
      ...(o.writeText === 'none' ? {} : {
        writeText: async (text: string) => {
          calls.push('writeText');
          if (o.writeText === 'reject') throw new Error('writeText refused');
          copied.push(text);
        },
      }),
    },
    ClipboardItem: o.item === false ? undefined : (FakeItem as unknown as ClipboardEnv['ClipboardItem']),
    execCopy: text => { calls.push('execCommand'); if (o.exec === false) return false; copied.push(text); return true; },
  };
  return { env, calls, copied };
}

describe('copyText', () => {
  it('writes a ClipboardItem when there is one, before anything is awaited (iOS keeps the tap for it)', async () => {
    const { env, calls, copied } = fakeEnv();
    let resolve!: (s: string) => void;
    const later = new Promise<string>(r => { resolve = r; });
    const done = copyText(later, env);
    // Called in the same turn as the click, while the text is still loading.
    expect(calls).toEqual(['write']);
    resolve('# Transcript');
    await done;
    expect(copied).toEqual(['# Transcript']);
  });

  it('falls back to writeText when write rejects, and to execCommand when writeText rejects', async () => {
    const a = fakeEnv({ write: 'reject' });
    await copyText('hello', a.env);
    expect([a.calls, a.copied]).toEqual([['write', 'writeText'], ['hello']]);

    const b = fakeEnv({ write: 'reject', writeText: 'reject' });
    await copyText(Promise.resolve('hi'), b.env);
    expect([b.calls, b.copied]).toEqual([['write', 'writeText', 'execCommand'], ['hi']]);
  });

  it('uses writeText, then execCommand, when ClipboardItem or the Clipboard API is missing', async () => {
    const a = fakeEnv({ item: false });
    await copyText('x', a.env);
    expect(a.calls).toEqual(['writeText']);

    const b = fakeEnv({ item: false, writeText: 'none' });
    await copyText('y', b.env);
    expect(b.calls).toEqual(['execCommand']);

    const c = fakeEnv({ write: 'none', writeText: 'none' });
    c.env.clipboard = undefined;
    await copyText('z', c.env);
    expect([c.calls, c.copied]).toEqual([['execCommand'], ['z']]);
  });

  it('says so when every way is blocked', async () => {
    const { env } = fakeEnv({ write: 'reject', writeText: 'reject', exec: false });
    await expect(copyText('x', env)).rejects.toThrow('Copying is blocked in this browser.');
  });

  it('reports a text that failed to load, not a clipboard error', async () => {
    const { env, calls } = fakeEnv();
    await expect(copyText(Promise.reject(new Error('the transcript did not load')), env)).rejects.toThrow('the transcript did not load');
    expect(calls).toEqual(['write']);
  });
});
