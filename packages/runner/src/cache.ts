/** A value fetched on demand and reused until it is ttlMs old. */
export class Cached<T> {
  readonly #fetch: () => Promise<T>;
  readonly #ttlMs: number;
  #entry: { at: number; value: T } | null = null;

  constructor(fetch: () => Promise<T>, ttlMs: number) {
    this.#fetch = fetch;
    this.#ttlMs = ttlMs;
  }

  /** Forget the value: the next get() fetches again. */
  reset(): void {
    this.#entry = null;
  }

  async get(now = Date.now()): Promise<T> {
    if (this.#entry && now - this.#entry.at < this.#ttlMs) return this.#entry.value;
    const value = await this.#fetch();
    this.#entry = { at: now, value };
    return value;
  }
}
