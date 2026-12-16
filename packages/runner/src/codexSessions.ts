import { readdir, stat } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import type { SessionMessage, SessionOrigin, SessionSummary } from '@switchboard/protocol';
import { clipText, forEachLine, Last, parseObject, readFirstLine, readHeadTail } from './jsonLines.ts';

// Codex sessions (OpenAI's Codex CLI, its VS Code extension and desktop app), read only, to import them.
//
// The format, as found in a Codex desktop app's own files (cli_version 0.165, December 2026; docs/notes/codex-sessions.md),
// plus the older event messages of earlier versions:
// - $CODEX_HOME (default ~/.codex)/sessions/YYYY/MM/DD/rollout-<start time>-<session uuid>.jsonl, one per session,
//   whatever the folder it ran in;
// - every line is { timestamp, type, payload }. The first is type "session_meta", whose payload has the session's id,
//   its working folder (cwd), originator ("codex_cli_rs", "codex_vscode", "Codex Desktop", …) and source ("cli",
//   "vscode", "exec", …);
// - type "response_item" with payload.type "message" is a message: role "user" (content [{ type: "input_text", text }]),
//   "assistant" (content [{ type: "output_text", text }]) or "developer" (instructions, skipped). Codex also puts its
//   own context in user messages, which start with "<" (<environment_context>, <user_instructions>, …) or
//   "# AGENTS.md instructions"; those are skipped. Older versions wrote the same messages as event_msg "user_message"
//   / "agent_message" ({ message }), read when a file has no response_item messages;
// - $CODEX_HOME/session_index.jsonl: { id, thread_name, updated_at } per line, the title the app shows (newest wins).
// Tool calls, reasoning (encrypted) and token counts are left out: only the conversation is imported.

/** How many rollout files a list looks at, newest first by start time: a bound on a very long history. */
export const CODEX_SCAN_MAX = 5000;
const FIRST_LINE_MAX = 4 * 1024 * 1024;
const HEAD = 512 * 1024;
const INDEX_MAX = 32 * 1024 * 1024;
const MESSAGE_MAX = 20_000;
const ROLLOUT = /^rollout-.*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;

interface Meta { id: string; cwd: string; origin: SessionOrigin | null }
interface FileInfo { file: string; id: string; mtimeMs: number; size: number }

export function codexOrigin(originator: unknown, source: unknown): SessionOrigin | null {
  const o = typeof originator === 'string' ? originator.toLowerCase() : '';
  const s = typeof source === 'string' ? source.toLowerCase() : '';
  if (o.includes('desktop') || o.includes('app')) return 'app';
  if (o.includes('vscode') || s === 'vscode') return 'vscode';
  if (s === 'exec' || o.includes('exec')) return 'sdk';
  if (o.includes('cli') || s === 'cli') return 'cli';
  return null;
}

/** The session_meta line's id, folder and origin; null when it is not one. */
export function parseCodexMeta(line: string): Meta | null {
  const o = parseObject(line);
  const p = o?.type === 'session_meta' && o.payload && typeof o.payload === 'object' ? (o.payload as Record<string, unknown>) : null;
  if (!p || typeof p.id !== 'string' || typeof p.cwd !== 'string') return null;
  return { id: p.id, cwd: p.cwd, origin: codexOrigin(p.originator, p.source) };
}

/** Codex's own context in a user message (environment, instructions), not something the user typed. */
const injected = (t: string) => t.startsWith('<') || t.startsWith('# AGENTS.md instructions');

function texts(content: unknown, kind: string): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(b => b && typeof b === 'object' && (b as { type?: unknown }).type === kind && typeof (b as { text?: unknown }).text === 'string')
    .map(b => (b as { text: string }).text).join('\n');
}

/** A line's message: from a response_item ('item') or an older event_msg ('event'), else null. */
export function codexMessage(line: string): { from: 'item' | 'event'; message: SessionMessage } | null {
  if (!line.includes('"response_item"') && !line.includes('"event_msg"')) return null;
  const o = parseObject(line);
  const p = o?.payload && typeof o.payload === 'object' ? (o.payload as Record<string, unknown>) : null;
  if (!o || !p) return null;
  const timestamp = typeof o.timestamp === 'string' ? o.timestamp : null;
  if (o.type === 'response_item' && p.type === 'message') {
    if (p.role === 'user') {
      const t = texts(p.content, 'input_text').trim();
      return t && !injected(t) ? { from: 'item', message: { role: 'user', text: t, timestamp } } : null;
    }
    if (p.role === 'assistant') {
      const t = texts(p.content, 'output_text').trim();
      return t ? { from: 'item', message: { role: 'assistant', text: t, timestamp } } : null;
    }
    return null;
  }
  if (o.type === 'event_msg' && (p.type === 'user_message' || p.type === 'agent_message') && typeof p.message === 'string') {
    const t = p.message.trim();
    if (!t || (p.type === 'user_message' && injected(t))) return null;
    return { from: 'event', message: { role: p.type === 'user_message' ? 'user' : 'assistant', text: t, timestamp } };
  }
  return null;
}

/** The conversation in a Codex session's lines: its last `limit` messages, each clipped for the app. */
export class CodexReader {
  readonly #items: Last<SessionMessage>;
  readonly #events: Last<SessionMessage>;
  #anyItem = false;
  constructor(limit: number) {
    this.#items = new Last(limit);
    this.#events = new Last(limit);
  }
  line(line: string): void {
    const m = codexMessage(line);
    if (!m) return;
    const message = { ...m.message, text: clipText(m.message.text, MESSAGE_MAX) };
    if (m.from === 'item') { this.#anyItem = true; this.#items.push(message); } else this.#events.push(message);
  }
  get messages(): SessionMessage[] { return this.#anyItem ? this.#items.items : this.#events.items; }
}

export function readCodexMessages(text: string, limit: number): SessionMessage[] {
  const r = new CodexReader(limit);
  for (const line of text.split('\n')) r.line(line);
  return r.messages;
}

const oneLine = (text: string, max: number) => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
};

/** Whether a Codex session's folder is the project or inside it. */
export function inFolder(cwd: string, folders: readonly string[], platform: NodeJS.Platform): boolean {
  const path = platform === 'win32' ? win32 : posix;
  const norm = (s: string) => (platform === 'win32' ? path.normalize(s).toLowerCase() : path.normalize(s));
  const c = norm(cwd);
  return folders.some(f => {
    const r = path.relative(norm(f), c);
    return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
  });
}

/** Codex's sessions, for one runner: the rollout files' first lines and the title index are cached by mtime and size. */
export class CodexSessions {
  readonly #home: string;
  readonly #platform: NodeJS.Platform;
  readonly #metas = new Map<string, { mtimeMs: number; size: number; meta: Meta | null; prompts?: { first: string | null; last: string | null } }>();
  #index: { mtimeMs: number; size: number; titles: Map<string, string> } | null = null;

  constructor(opts: { home: string; platform: NodeJS.Platform }) {
    this.#home = opts.home;
    this.#platform = opts.platform;
  }

  /** The newest rollout files by start time (their names), at most CODEX_SCAN_MAX. */
  async #files(): Promise<FileInfo[]> {
    const out: FileInfo[] = [];
    const dirs = async (dir: string) => (await readdir(dir, { withFileTypes: true }).catch(() => [])).filter(d => d.isDirectory()).map(d => d.name).sort().reverse();
    const root = join(this.#home, 'sessions');
    outer: for (const y of await dirs(root)) {
      for (const m of await dirs(join(root, y))) {
        for (const d of await dirs(join(root, y, m))) {
          const dir = join(root, y, m, d);
          const names = (await readdir(dir).catch(() => [] as string[])).filter(n => ROLLOUT.test(n)).sort().reverse();
          for (const name of names) {
            const file = join(dir, name);
            const st = await stat(file).catch(() => null);
            if (st?.isFile()) out.push({ file, id: ROLLOUT.exec(name)![1].toLowerCase(), mtimeMs: st.mtimeMs, size: st.size });
            if (out.length >= CODEX_SCAN_MAX) break outer;
          }
        }
      }
    }
    return out;
  }

  async #meta(f: FileInfo): Promise<Meta | null> {
    const hit = this.#metas.get(f.file);
    if (hit && hit.mtimeMs === f.mtimeMs && hit.size === f.size) return hit.meta;
    const line = await readFirstLine(f.file, FIRST_LINE_MAX).catch(() => null);
    const meta = line ? parseCodexMeta(line) : null;
    this.#metas.set(f.file, { mtimeMs: f.mtimeMs, size: f.size, meta });
    return meta;
  }

  /** The first and last thing the user typed, from the file's first and last 512 KB (cached with the meta). */
  async #prompts(f: FileInfo): Promise<{ first: string | null; last: string | null }> {
    const hit = this.#metas.get(f.file);
    if (hit?.prompts && hit.mtimeMs === f.mtimeMs && hit.size === f.size) return hit.prompts;
    const { head, tail } = await readHeadTail(f.file, f.size, HEAD).catch(() => ({ head: '', tail: '' }));
    const first = readCodexMessages(head, 1_000_000).find(m => m.role === 'user')?.text ?? null;
    const last = readCodexMessages(tail || head, 1_000_000).findLast(m => m.role === 'user')?.text ?? null;
    const prompts = { first: first ? oneLine(first, 200) : null, last: last ? oneLine(last, 200) : null };
    if (hit && hit.mtimeMs === f.mtimeMs && hit.size === f.size) hit.prompts = prompts;
    return prompts;
  }

  async #titles(): Promise<Map<string, string>> {
    const file = join(this.#home, 'session_index.jsonl');
    const st = await stat(file).catch(() => null);
    if (!st?.isFile()) return new Map();
    if (this.#index && this.#index.mtimeMs === st.mtimeMs && this.#index.size === st.size) return this.#index.titles;
    const titles = new Map<string, string>();
    const { head, tail } = await readHeadTail(file, st.size, INDEX_MAX / 2).catch(() => ({ head: '', tail: '' }));
    for (const line of (head + '\n' + tail).split('\n')) {
      if (!line.includes('thread_name')) continue;
      const o = parseObject(line);
      if (typeof o?.id === 'string' && typeof o.thread_name === 'string' && o.thread_name.trim()) titles.set(o.id.toLowerCase(), o.thread_name.trim());
    }
    this.#index = { mtimeMs: st.mtimeMs, size: st.size, titles };
    return titles;
  }

  /** The sessions whose folder is one of `folders` (or inside one), newest first. */
  async list(folders: readonly string[], max: number): Promise<SessionSummary[]> {
    const found: Array<FileInfo & { meta: Meta }> = [];
    for (const f of await this.#files()) {
      const meta = await this.#meta(f);
      if (meta && inFolder(meta.cwd, folders, this.#platform)) found.push({ ...f, meta });
    }
    found.sort((a, b) => b.mtimeMs - a.mtimeMs);
    const titles = await this.#titles();
    const out: SessionSummary[] = [];
    for (const f of found.slice(0, max)) {
      const { first, last } = await this.#prompts(f);
      const title = titles.get(f.id) ?? (first ? oneLine(first, 80) : null) ?? '(untitled)';
      out.push({
        sessionId: f.id, title, lastPrompt: last ? oneLine(last, 200) : null, lastActivity: new Date(f.mtimeMs).toISOString(),
        sizeBytes: f.size, agent: 'codex', origin: f.meta.origin,
      });
    }
    return out;
  }

  /** A session's last messages; null when there is no such session in these folders. */
  async read(folders: readonly string[], sessionId: string, limit: number): Promise<SessionMessage[] | null> {
    const id = sessionId.toLowerCase();
    for (const f of await this.#files()) {
      if (f.id !== id) continue;
      const meta = await this.#meta(f);
      if (!meta || !inFolder(meta.cwd, folders, this.#platform)) return null;
      const r = new CodexReader(limit);
      await forEachLine(f.file, line => r.line(line));
      return r.messages;
    }
    return null;
  }
}
