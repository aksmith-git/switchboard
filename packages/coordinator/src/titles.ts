import { TITLE_TEXT_MAX, type TitleResult } from '@switchboard/protocol';
import type { Bus } from './bus.ts';
import type { Machines } from './machines/registry.ts';
import type { Store } from './store/store.ts';

/** The model that names threads unless the config says otherwise. */
export const DEFAULT_TITLE_MODEL = 'haiku';
/** The longest title kept (the same as the first-message title it replaces). */
export const TITLE_MAX = 60;

export interface ThreadNamerOptions {
  store: Store;
  bus: Bus;
  machines: Machines;
  /** The model that names threads; null = threads keep their first-message title. */
  model: string | null;
  /** The machine to ask first when it is online (the router's machine); otherwise any online runner that can. */
  preferMachine: string | null | (() => string | null);
  log?: (message: string) => void;
}

/**
 * Names a thread after its first message: a runner asks a small model (haiku) for a short title in the background,
 * then the thread is renamed and every client hears of it as a live `thread` message. Only the message's text is sent.
 * Nothing changes when the thread was renamed meanwhile (the user's own title wins), deleted, or the answer is unusable:
 * the first-message title stays.
 */
export class ThreadNamer {
  readonly #o: ThreadNamerOptions;
  readonly #pending = new Set<Promise<void>>();

  constructor(o: ThreadNamerOptions) {
    this.#o = o;
  }

  /** Starts naming the thread, whose title is `interim` now; returns at once. */
  name(threadId: string, text: string, interim: string): void {
    if (!this.#o.model || !text.trim()) return;
    const p = this.#name(threadId, text.trim(), interim)
      .catch(e => this.#o.log?.(`thread ${threadId}: no title from Claude (${(e as Error).message})`))
      .finally(() => this.#pending.delete(p));
    this.#pending.add(p);
  }

  /** Waits for the titles being made (tests and shutdown). */
  async settle(): Promise<void> {
    while (this.#pending.size > 0) await Promise.all(this.#pending);
  }

  async #name(threadId: string, text: string, interim: string): Promise<void> {
    const { store, bus, machines } = this.#o;
    const machine = this.#machine();
    if (!machine) return;
    const res = await machines.link(machine).request<TitleResult>({ op: 'title', text: text.slice(0, TITLE_TEXT_MAX), model: this.#o.model! });
    const title = cleanTitle(res.title);
    if (!title) throw new Error('the reply was not a usable title');
    const thread = store.getThread(threadId);
    if (!thread || thread.title !== interim || title === interim) return;
    // updatedAt stays: a title is not activity, so the thread list does not reorder.
    store.renameThread(threadId, title, false);
    bus.publish({ kind: 'thread', thread: store.getThread(threadId)! });
  }

  #machine(): string | null {
    const { machines } = this.#o;
    const preferMachine = typeof this.#o.preferMachine === 'function' ? this.#o.preferMachine() : this.#o.preferMachine;
    const able = (m: string) => machines.isOnline(m) && machines.link(m).features().includes('title');
    if (preferMachine && machines.names().includes(preferMachine) && able(preferMachine)) return preferMachine;
    return machines.names().find(able) ?? null;
  }
}

/**
 * The title in a model's reply: its first line without markdown, a "Title:" label, quotes or a closing full stop, on one
 * line and at most TITLE_MAX characters (cut at a word). Null when nothing usable is left.
 */
export function cleanTitle(raw: string): string | null {
  let t = raw.split(/\r?\n/).map(l => l.trim()).find(l => l.length > 0) ?? '';
  t = t.replace(/^#+\s*/, '').replace(/^[*_`]+|[*_`]+$/g, '').trim();
  t = t.replace(/^title\s*:\s*/i, '');
  t = t.replace(/^["'“‘«]+|["'”’»]+$/g, '').trim();
  t = t.replace(/^title\s*:\s*/i, '');
  t = t.replace(/[.。,;:]+$/, '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if (t.length > TITLE_MAX) {
    const cut = t.slice(0, TITLE_MAX - 1);
    const space = cut.lastIndexOf(' ');
    t = (space > TITLE_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s.,;:–—-]+$/, '') + '…';
  }
  return t;
}
