import { existsSync, readdirSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { SessionAgent, SessionMessage, SessionOrigin, SessionSummary } from '@switchboard/protocol';
import { CodexSessions } from './codexSessions.ts';
import { RunnerError } from './errors.ts';
import { clipText, forEachLine, Last, parseObject, readHeadTail } from './jsonLines.ts';
import { resolveProject } from './projects.ts';

// Existing sessions of a project, read only: Claude Code's (~/.claude/projects/<encoded folder>/<id>.jsonl) and, for
// importing, Codex's (codexSessions.ts). Session files are never written, moved or deleted here.

interface SessionLine {
  type?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  aiTitle?: unknown;
  lastPrompt?: unknown;
  timestamp?: unknown;
  entrypoint?: unknown;
  message?: { content?: unknown };
}

const CHUNK = 256 * 1024;
/** The longest message text a read gives back (the rest is cut, with a note). */
const MESSAGE_MAX = 20_000;
/** The sessions a list gives when it is not asked for a number (the router's list_sessions). */
export const DEFAULT_LIST = 50;

/** Claude Code's folder name for a working directory under ~/.claude/projects. */
export function encodeProjectDir(folder: string): string {
  return folder.replace(/[^a-zA-Z0-9]/g, '-');
}

export function findSessionDirs(projectsDir: string, folders: string[], platform: NodeJS.Platform): string[] {
  if (!existsSync(projectsDir)) return [];
  const norm = (s: string) => (platform === 'win32' ? s.toLowerCase() : s);
  const wanted = new Set(folders.map(f => norm(encodeProjectDir(f))));
  return readdirSync(projectsDir).filter(name => wanted.has(norm(name))).map(name => join(projectsDir, name));
}

const parse = (line: string) => parseObject(line) as SessionLine | null;

function oneLine(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

/** The text the user typed in a user line; null for meta, sidechain, tool results and command/system text. */
export function userText(o: SessionLine): string | null {
  if (o.type !== 'user' || o.isMeta || o.isSidechain) return null;
  const c = o.message?.content;
  const text = typeof c === 'string'
    ? c
    : Array.isArray(c) ? c.filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text as string).join('\n') : '';
  const t = text.trim();
  return t && !t.startsWith('<') ? t : null;
}

/** Claude Code's entrypoint (on every line it writes) as where the session was made. */
export function claudeOrigin(entrypoint: string): SessionOrigin | null {
  if (entrypoint === 'cli') return 'cli';
  if (entrypoint.includes('vscode')) return 'vscode';
  if (entrypoint.includes('desktop')) return 'app';
  if (entrypoint.startsWith('sdk')) return 'sdk';
  return null;
}

const ENTRYPOINT = /"entrypoint":"([a-z0-9_-]{1,40})"/;

export function summarizeSession(text: { head: string; tail: string }): { title: string; lastPrompt: string | null; origin: SessionOrigin | null } {
  let aiTitle: string | null = null;
  let lastPrompt: string | null = null;
  let firstPrompt: string | null = null;
  const entry = ENTRYPOINT.exec(text.head)?.[1] ?? ENTRYPOINT.exec(text.tail)?.[1] ?? null;
  for (const part of [text.head, text.tail]) {
    for (const line of part.split('\n')) {
      if (line.includes('"type":"ai-title"')) {
        const o = parse(line);
        if (typeof o?.aiTitle === 'string') aiTitle = o.aiTitle;
      } else if (line.includes('"type":"last-prompt"')) {
        const o = parse(line);
        if (typeof o?.lastPrompt === 'string') lastPrompt = o.lastPrompt;
      } else if (firstPrompt === null && line.includes('"type":"user"')) {
        const o = parse(line);
        firstPrompt = o ? userText(o) : null;
      }
    }
  }
  const title = aiTitle ?? (firstPrompt ? oneLine(firstPrompt, 80) : null) ?? (lastPrompt ? oneLine(lastPrompt, 80) : null) ?? '(untitled)';
  return { title, lastPrompt: lastPrompt ? oneLine(lastPrompt, 200) : null, origin: entry ? claudeOrigin(entry) : null };
}

/** Reads a Claude Code session's lines into its conversation: the last `limit` messages, each clipped for the app. */
export class ClaudeReader {
  readonly #out: Last<SessionMessage>;
  constructor(limit: number) { this.#out = new Last(limit); }
  line(line: string): void {
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) return;
    const o = parse(line);
    if (!o || o.isSidechain) return;
    const timestamp = typeof o.timestamp === 'string' ? o.timestamp : null;
    if (o.type === 'user') {
      const t = userText(o);
      if (t) this.#out.push({ role: 'user', text: clipText(t, MESSAGE_MAX), timestamp });
    } else if (o.type === 'assistant' && Array.isArray(o.message?.content)) {
      const t = (o.message.content as Array<{ type?: string; text?: unknown }>)
        .filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text as string).join('\n').trim();
      if (t) this.#out.push({ role: 'assistant', text: clipText(t, MESSAGE_MAX), timestamp });
    }
  }
  get messages(): SessionMessage[] { return this.#out.items; }
}

export function readSessionMessages(text: string, limit: number): SessionMessage[] {
  const r = new ClaudeReader(limit);
  for (const line of text.split('\n')) r.line(line);
  return r.messages;
}

type Summary = Pick<SessionSummary, 'title' | 'lastPrompt' | 'origin'>;

/** Claude Code sessions in these folders, newest first; summaries are cached by file, mtime and size. */
export async function listSessions(dirs: string[], max = DEFAULT_LIST, cache = new Map<string, { mtimeMs: number; size: number; s: Summary }>()): Promise<SessionSummary[]> {
  const files: Array<{ file: string; sessionId: string; mtimeMs: number; size: number }> = [];
  for (const dir of dirs) {
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!name.endsWith('.jsonl')) continue;
      const file = join(dir, name);
      const st = await stat(file).catch(() => null);
      if (st?.isFile()) files.push({ file, sessionId: name.slice(0, -'.jsonl'.length), mtimeMs: st.mtimeMs, size: st.size });
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const out: SessionSummary[] = [];
  for (const f of files.slice(0, max)) {
    let s = cache.get(f.file);
    if (!s || s.mtimeMs !== f.mtimeMs || s.size !== f.size) {
      const text = await readHeadTail(f.file, f.size, CHUNK).catch(() => ({ head: '', tail: '' }));
      s = { mtimeMs: f.mtimeMs, size: f.size, s: summarizeSession(text) };
      cache.set(f.file, s);
    }
    out.push({ sessionId: f.sessionId, ...s.s, lastActivity: new Date(f.mtimeMs).toISOString(), sizeBytes: f.size, agent: 'claude' });
  }
  return out;
}

export interface ListOptions { agents?: readonly SessionAgent[]; limit?: number }

export interface SessionStore {
  /** Newest first. Without options: Claude Code's newest 50, as before importing existed. */
  list(project: string, opts?: ListOptions): Promise<SessionSummary[]>;
  read(project: string, sessionId: string, limit: number, agent?: SessionAgent): Promise<SessionMessage[]>;
}

/**
 * Sessions of allowed projects only; the project's configured folder and its real path are both looked up.
 * projects: the allowlist, or a function giving the current one (the project catalog, which rescans its roots).
 * codexHome: Codex's folder ($CODEX_HOME or ~/.codex); without it, no Codex sessions.
 */
export function createSessionStore(opts: {
  projectsDir: string; projects: Record<string, string> | (() => Record<string, string>); platform: NodeJS.Platform; codexHome?: string;
}): SessionStore {
  const folders = (project: string) => {
    const projects = typeof opts.projects === 'function' ? opts.projects() : opts.projects;
    const real = resolveProject(projects, project);
    return [...new Set([projects[project], real])];
  };
  const dirsFor = (project: string) => findSessionDirs(opts.projectsDir, folders(project), opts.platform);
  const cache = new Map<string, { mtimeMs: number; size: number; s: Summary }>();
  const codex = opts.codexHome ? new CodexSessions({ home: opts.codexHome, platform: opts.platform }) : null;
  return {
    list: async (project, o = {}) => {
      const agents = o.agents ?? ['claude'];
      const limit = o.limit ?? DEFAULT_LIST;
      const fs = folders(project);
      const claude = agents.includes('claude') ? await listSessions(findSessionDirs(opts.projectsDir, fs, opts.platform), limit, cache) : [];
      const other = agents.includes('codex') && codex ? await codex.list(fs, limit) : [];
      return [...claude, ...other].sort((a, b) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity)).slice(0, limit);
    },
    read: async (project, sessionId, limit, agent = 'claude') => {
      if (agent === 'codex') {
        const messages = codex ? await codex.read(folders(project), sessionId, limit) : null;
        if (!messages) throw new RunnerError('unknown_session', `no Codex session ${sessionId} in project ${project}`);
        return messages;
      }
      const file = dirsFor(project).map(d => join(d, `${sessionId}.jsonl`)).find(f => existsSync(f));
      if (!file) throw new RunnerError('unknown_session', `no session ${sessionId} in project ${project}`);
      const r = new ClaudeReader(limit);
      await forEachLine(file, line => r.line(line));
      return r.messages;
    },
  };
}

export interface SessionFolder { folder: string; sessions: number; lastActivity: string }

const CWD = /"cwd":"((?:[^"\\]|\\.)*)"/;

/**
 * The folders Claude Code has sessions for (the setup's project wizard), newest first: each folder under projectsDir
 * (one level, never following a link) names its working folder only by an encoding that loses characters, so the real
 * folder comes from the `cwd` the newest session files record, and counts only when it encodes back to that name.
 * Reads at most `head` bytes of at most three files per folder. Folders that no longer exist are left out.
 */
export async function sessionFolders(projectsDir: string, platform: NodeJS.Platform, head = 64 * 1024): Promise<SessionFolder[]> {
  const norm = (s: string) => (platform === 'win32' ? s.toLowerCase() : s);
  const out: SessionFolder[] = [];
  const dirs = await readdir(projectsDir, { withFileTypes: true }).catch(() => []);
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const dir = join(projectsDir, d.name);
    const files: Array<{ file: string; mtimeMs: number; size: number }> = [];
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!name.endsWith('.jsonl')) continue;
      const st = await stat(join(dir, name)).catch(() => null);
      if (st?.isFile()) files.push({ file: join(dir, name), mtimeMs: st.mtimeMs, size: st.size });
    }
    if (files.length === 0) continue;
    files.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let folder: string | null = null;
    for (const f of files.slice(0, 3)) {
      const text = await readHeadTail(f.file, Math.min(f.size, head), head).catch(() => ({ head: '', tail: '' }));
      const m = CWD.exec(text.head);
      if (!m) continue;
      let cwd: unknown;
      try { cwd = JSON.parse(`"${m[1]}"`); } catch { continue; }
      if (typeof cwd === 'string' && norm(encodeProjectDir(cwd)) === norm(d.name)) { folder = cwd; break; }
    }
    if (folder === null || !existsSync(folder)) continue;
    out.push({ folder, sessions: files.length, lastActivity: new Date(files[0].mtimeMs).toISOString() });
  }
  return out.sort((a, b) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity));
}
