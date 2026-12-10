import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionMessage, SessionSummary } from '@switchboard/protocol';
import { RunnerError } from './errors.ts';
import { resolveProject } from './projects.ts';

interface SessionLine {
  type?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  aiTitle?: unknown;
  lastPrompt?: unknown;
  timestamp?: unknown;
  message?: { content?: unknown };
}

const CHUNK = 256 * 1024;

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

function parse(line: string): SessionLine | null {
  try { return JSON.parse(line) as SessionLine; } catch { return null; }
}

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

export function summarizeSession(text: { head: string; tail: string }): { title: string; lastPrompt: string | null } {
  let aiTitle: string | null = null;
  let lastPrompt: string | null = null;
  let firstPrompt: string | null = null;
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
  return { title, lastPrompt: lastPrompt ? oneLine(lastPrompt, 200) : null };
}

/** The first and last 256 KB of a file (the whole file in head when it is small). */
function readHeadTail(file: string, size: number): { head: string; tail: string } {
  if (size <= 2 * CHUNK) return { head: readFileSync(file, 'utf8'), tail: '' };
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(CHUNK);
    const tail = Buffer.alloc(CHUNK);
    readSync(fd, head, 0, CHUNK, 0);
    readSync(fd, tail, 0, CHUNK, size - CHUNK);
    return { head: head.toString('utf8'), tail: tail.toString('utf8') };
  } finally {
    closeSync(fd);
  }
}

export function listSessions(dirs: string[], max = 50): SessionSummary[] {
  const files: Array<{ file: string; sessionId: string; mtime: Date; size: number }> = [];
  for (const dir of dirs) {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.jsonl')) continue;
      const file = join(dir, name);
      const st = statSync(file);
      if (st.isFile()) files.push({ file, sessionId: name.slice(0, -'.jsonl'.length), mtime: st.mtime, size: st.size });
    }
  }
  files.sort((a, b) => b.mtime.getTime() - a.mtime.getTime());
  return files.slice(0, max).map(f => {
    const s = summarizeSession(readHeadTail(f.file, f.size));
    return { sessionId: f.sessionId, title: s.title, lastPrompt: s.lastPrompt, lastActivity: f.mtime.toISOString(), sizeBytes: f.size };
  });
}

export function readSessionMessages(text: string, limit: number): SessionMessage[] {
  const out: SessionMessage[] = [];
  for (const line of text.split('\n')) {
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
    const o = parse(line);
    if (!o || o.isSidechain) continue;
    const timestamp = typeof o.timestamp === 'string' ? o.timestamp : null;
    if (o.type === 'user') {
      const t = userText(o);
      if (t) out.push({ role: 'user', text: t, timestamp });
    } else if (o.type === 'assistant' && Array.isArray(o.message?.content)) {
      const t = (o.message.content as Array<{ type?: string; text?: unknown }>)
        .filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text as string).join('\n').trim();
      if (t) out.push({ role: 'assistant', text: t, timestamp });
    }
  }
  return out.slice(-limit);
}

export interface SessionStore {
  list(project: string): SessionSummary[];
  read(project: string, sessionId: string, limit: number): SessionMessage[];
}

/**
 * Sessions of allowed projects only; the project's configured folder and its real path are both looked up.
 * projects: the allowlist, or a function giving the current one (the project catalog, which rescans its roots).
 */
export function createSessionStore(opts: {
  projectsDir: string; projects: Record<string, string> | (() => Record<string, string>); platform: NodeJS.Platform;
}): SessionStore {
  const dirsFor = (project: string) => {
    const projects = typeof opts.projects === 'function' ? opts.projects() : opts.projects;
    const real = resolveProject(projects, project);
    return findSessionDirs(opts.projectsDir, [...new Set([projects[project], real])], opts.platform);
  };
  return {
    list: project => listSessions(dirsFor(project)),
    read: (project, sessionId, limit) => {
      const file = dirsFor(project).map(d => join(d, `${sessionId}.jsonl`)).find(f => existsSync(f));
      if (!file) throw new RunnerError('unknown_session', `no session ${sessionId} in project ${project}`);
      return readSessionMessages(readFileSync(file, 'utf8'), limit);
    },
  };
}
