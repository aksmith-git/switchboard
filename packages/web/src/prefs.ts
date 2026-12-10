// A value kept in localStorage that React can watch (useSyncExternalStore): the closed tabs, the right group's task per
// thread, which threads are expanded in the tree, and which sidebar views are collapsed. Reading never throws (a
// private window or a corrupt value gives the fallback), and writing never throws (blocked storage keeps the value for
// this page only). Other tabs stay in step (Pref). Tested in prefs.test.ts.

export type PrefStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** Where the other tabs' writes are announced: the window's storage events. */
export type PrefEvents = Pick<EventTarget, 'addEventListener'>;

const defaultEvents = (): PrefEvents | null => (typeof window !== 'undefined' ? window : null);

/**
 * Several tabs (or the home-screen app and a browser tab) share these values. set() applies its change to what is
 * stored at that moment, not to this tab's copy, so changes made as updates (withEntry, withPending, withoutPending)
 * merge instead of overwriting each other; and each tab follows the others' writes through storage events.
 */
export class Pref<T> {
  #value: T;
  /** The stored text #value was read from or written as; null when there was none. */
  #text: string | null = null;
  /** A write failed (storage full or blocked): this tab's copy is the only true one from now on. */
  #local = false;
  /** The value changed since the listeners last heard. */
  #pending = false;
  readonly #listeners = new Set<() => void>();
  readonly #storage: PrefStorage | null;
  readonly #key: string;
  readonly #parse: (raw: unknown) => T;

  constructor(storage: PrefStorage | null, key: string, parse: (raw: unknown) => T, events: PrefEvents | null = defaultEvents()) {
    this.#storage = storage;
    this.#key = key;
    this.#parse = parse;
    let text: string | null = null;
    try { text = storage?.getItem(key) ?? null; } catch { text = null; }
    this.#value = this.#fromText(text);
    this.#text = text;
    events?.addEventListener('storage', e => {
      const { key: changed, newValue } = e as Event & { key?: string | null; newValue?: string | null };
      if (changed !== null && changed !== this.#key) return;
      this.#adopt(changed === null ? this.#readText() : newValue ?? null);
    });
  }

  get = (): T => this.#value;

  set(update: (v: T) => T): void {
    if (!this.#local) this.#adopt(this.#readText(), false);
    const base = this.#value;
    const next = update(base);
    if (next === base) { this.#notify(); return; }
    this.#value = next;
    this.#text = JSON.stringify(next);
    try { this.#storage?.setItem(this.#key, this.#text); } catch { this.#local = true; }
    this.#pending = true;
    this.#notify();
  }

  #notify(): void {
    if (!this.#pending) return;
    this.#pending = false;
    for (const l of this.#listeners) l();
  }

  #fromText(text: string | null): T {
    let raw: unknown = undefined;
    try { raw = text ? JSON.parse(text) : undefined; } catch { raw = undefined; }
    return this.#parse(raw);
  }

  /** What is stored now; this tab's own text when storage cannot be read. */
  #readText(): string | null {
    if (!this.#storage) return this.#text;
    try { return this.#storage.getItem(this.#key); } catch { return this.#text; }
  }

  /** Takes another tab's stored text, when it differs; listeners hear of it now, or after set() when it is set's. */
  #adopt(text: string | null, notify = true): void {
    if (text === this.#text) return;
    this.#text = text;
    this.#value = this.#fromText(text);
    this.#pending = true;
    if (notify) this.#notify();
  }

  subscribe = (l: () => void): (() => void) => {
    this.#listeners.add(l);
    return () => { this.#listeners.delete(l); };
  };
}

/** A stored record of booleans (or strings), dropping values of the wrong type. */
export function parseRecord<V extends boolean | string>(type: 'boolean' | 'string') {
  return (raw: unknown): Readonly<Record<string, V>> => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, V> = {};
    for (const [k, v] of Object.entries(raw)) if (typeof v === type) out[k] = v as V;
    return out;
  };
}

/** A record with one key set (or removed, for undefined); the same object when nothing changes. */
export function withEntry<V>(r: Readonly<Record<string, V>>, key: string, value: V | undefined): Readonly<Record<string, V>> {
  if (r[key] === value) return r;
  const next = { ...r };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

// ---- Plan 7: whether the tree shows archived threads (the sort and grouping are threadOrder.ts's, in ui.ts) ----

export const SHOW_ARCHIVED_KEY = 'switchboard.showArchived';



/** Whether the tree shows its collapsed "Archived (N)" section; on by default. */
export const parseShowArchived = (raw: unknown): boolean => raw !== false;
