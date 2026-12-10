import { readFileSync, statSync } from 'node:fs';

/** The most index text the router's prompt takes, in characters. Longer files are cut and say so. */
export const MAX_PROJECT_INDEX_CHARS = 40_000;

export interface ProjectIndex {
  /** The text to put in the prompt (cut at the limit). */
  text: string;
  /** The file was longer than the limit; only the start is used. */
  truncated: boolean;
  /** Characters in the file before any cut. */
  chars: number;
}

export type ProjectIndexResult = { ok: true; index: ProjectIndex } | { ok: false; reason: string };

/**
 * Reads the owner's project index (a plain text or Markdown file) for the router's prompt. Called each time a router
 * process starts, so edits to the file take effect without restarting the coordinator. Never throws: a missing or
 * unreadable file, a folder or an empty file gives a reason the caller logs (without the file's text) and the router
 * runs without an index.
 */
export function readProjectIndex(path: string, maxChars = MAX_PROJECT_INDEX_CHARS): ProjectIndexResult {
  try {
    if (!statSync(path).isFile()) return { ok: false, reason: 'it is not a file' };
    const raw = readFileSync(path, 'utf8').replace(/\0/g, '').trim();
    if (!raw) return { ok: false, reason: 'it is empty' };
    const truncated = raw.length > maxChars;
    return { ok: true, index: { text: truncated ? raw.slice(0, maxChars) : raw, truncated, chars: raw.length } };
  } catch (e) {
    return { ok: false, reason: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'it does not exist' : `it could not be read (${(e as NodeJS.ErrnoException).code ?? 'error'})` };
  }
}
