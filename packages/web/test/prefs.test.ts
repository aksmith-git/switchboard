import { describe, expect, it } from 'vitest';
import { clearExpanded, expandedKey, isExpanded, setExpanded, subscribeExpanded } from '../src/expanded.ts';
import { parsePending, withoutPending, withPending } from '../src/offline.ts';
import { parseRecord, Pref, withEntry } from '../src/prefs.ts';

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, data };
}

describe('Pref', () => {
  it('reads the stored value, writes changes back and tells its listeners', () => {
    const storage = memory({ k: '{"a":true}' });
    const pref = new Pref(storage, 'k', parseRecord<boolean>('boolean'));
    expect(pref.get()).toEqual({ a: true });
    let calls = 0;
    pref.subscribe(() => calls++);
    pref.set(v => withEntry(v, 'b', false));
    expect(storage.data.get('k')).toBe('{"a":true,"b":false}');
    expect(calls).toBe(1);
    pref.set(v => withEntry(v, 'b', false));
    expect(calls).toBe(1);
  });

  it('falls back on a corrupt value, no storage, or storage that throws', () => {
    expect(new Pref(memory({ k: '{nope' }), 'k', parseRecord<boolean>('boolean')).get()).toEqual({});
    const none = new Pref(null, 'k', parseRecord<string>('string'));
    none.set(v => withEntry(v, 'x', 'y'));
    expect(none.get()).toEqual({ x: 'y' });
    const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } };
    const p = new Pref(throwing, 'k', parseRecord<boolean>('boolean'));
    p.set(v => withEntry(v, 'x', true));
    expect(p.get()).toEqual({ x: true });
  });

  it('applies a change to what is stored now, so two tabs never overwrite each other (the offline queue)', () => {
    const storage = memory();
    const tabA = new Pref(storage, 'switchboard.pendingDecisions', parsePending, null);
    const tabB = new Pref(storage, 'switchboard.pendingDecisions', parsePending, null);
    const d = (approvalId: string, decision: 'allow' | 'deny' = 'allow') => ({ approvalId, body: { decision }, at: 'x' });
    tabA.set(l => withPending(l, d('a1')));
    tabB.set(l => withPending(l, d('b1')));
    tabA.set(l => withPending(l, d('b1', 'deny')));
    expect(parsePending(JSON.parse(storage.data.get('switchboard.pendingDecisions')!))).toEqual([d('a1'), d('b1', 'deny')]);
    // A flush in tab B removes only what it sent: a decision queued in A meanwhile stays.
    tabA.set(l => withPending(l, d('a2')));
    tabB.set(l => withoutPending(l, ['a1', 'b1']));
    expect(tabA.get().map(p => p.approvalId)).toEqual(['a1', 'b1', 'a2']);
    tabA.set(l => l);
    expect(tabA.get().map(p => p.approvalId)).toEqual(['a2']);
  });

  it('keeps the same value object until something changes', () => {
    const storage = memory({ k: '{"a":true}' });
    const pref = new Pref(storage, 'k', parseRecord<boolean>('boolean'), null);
    const first = pref.get();
    pref.set(v => v);
    expect(pref.get()).toBe(first);
  });

  it('follows the other tabs through storage events for its key', () => {
    const storage = memory({ k: '{"a":true}' });
    const events = new EventTarget();
    const pref = new Pref(storage, 'k', parseRecord<boolean>('boolean'), events);
    let calls = 0;
    pref.subscribe(() => calls++);
    const storageEvent = (key: string | null, newValue: string | null) =>
      events.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }));
    storageEvent('other', '{"z":true}');
    expect([pref.get(), calls]).toEqual([{ a: true }, 0]);
    storage.data.set('k', '{"a":true,"b":true}');
    storageEvent('k', '{"a":true,"b":true}');
    expect([pref.get(), calls]).toEqual([{ a: true, b: true }, 1]);
    storageEvent('k', '{"a":true,"b":true}');
    expect(calls).toBe(1);
    // localStorage.clear() in another tab: key null.
    storage.data.delete('k');
    storageEvent(null, null);
    expect([pref.get(), calls]).toEqual([{}, 2]);
  });

  it('drops values of the wrong type, and removes an entry set to undefined', () => {
    expect(parseRecord<string>('string')({ a: 'x', b: 1, c: null })).toEqual({ a: 'x' });
    expect(parseRecord<boolean>('boolean')([true])).toEqual({});
    expect(withEntry({ a: 'x', b: 'y' }, 'a', undefined)).toEqual({ b: 'y' });
  });
});

describe('expanded state (D5)', () => {
  it('is kept per tab and item outside React, and tells its listeners', () => {
    clearExpanded();
    const key = expandedKey('task:k1', 12);
    expect(key).toBe('task:k1:12');
    expect(isExpanded(key)).toBe(false);
    expect(isExpanded(key, true)).toBe(true);
    let calls = 0;
    const stop = subscribeExpanded(() => calls++);
    setExpanded(key, true);
    setExpanded(key, true);
    expect(isExpanded(key)).toBe(true);
    expect(isExpanded(expandedKey('task:k2', 12))).toBe(false);
    expect(calls).toBe(1);
    stop();
  });
});
