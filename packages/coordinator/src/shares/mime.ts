// What a shared file is served as. By its extension only (the content is the task's, so never trusted): anything not
// listed downloads as application/octet-stream. Pure.
import { extname } from 'node:path';

export interface ShareType {
  mime: string;
  /** The browser may show it in place (Open); otherwise Open downloads it. */
  inline: boolean;
  /** Runs no script: served with a sandbox CSP, for markup a browser would otherwise run (HTML, SVG). */
  sandbox: boolean;
}

const IMAGES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
/** Plain text of every kind: served as text/plain, which a browser never runs. */
const TEXT = new Set([
  'txt', 'md', 'markdown', 'log', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'toml', 'ini', 'xml', 'diff', 'patch',
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'c', 'h', 'cc', 'cpp', 'swift', 'kt', 'sh', 'sql', 'css',
]);

export function shareType(name: string): ShareType {
  const ext = extname(name).slice(1).toLowerCase();
  if (IMAGES[ext]) return { mime: IMAGES[ext], inline: true, sandbox: false };
  if (ext === 'pdf') return { mime: 'application/pdf', inline: true, sandbox: false };
  if (ext === 'html' || ext === 'htm') return { mime: 'text/html; charset=utf-8', inline: true, sandbox: true };
  if (ext === 'svg') return { mime: 'image/svg+xml', inline: true, sandbox: true };
  if (TEXT.has(ext)) return { mime: 'text/plain; charset=utf-8', inline: true, sandbox: false };
  return { mime: 'application/octet-stream', inline: false, sandbox: false };
}

/** The mode flags for a stored type (what shareType answered when the file was shared). */
export const typeOfMime = (mime: string): ShareType => ({
  mime, inline: mime !== 'application/octet-stream', sandbox: /^(text\/html|image\/svg\+xml)/.test(mime),
});

/** A name for Content-Disposition's filename* (RFC 5987): encodeURIComponent leaves ' ( ) * as they are. */
export const dispositionName = (name: string): string =>
  encodeURIComponent(name).replace(/['()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);

/** The headers that serve a shared file safely, for the type and mode (open = inline when the type allows). */
export function shareHeaders(name: string, mime: string, size: number | null, download: boolean): Record<string, string | number> {
  const t = typeOfMime(mime);
  const inline = t.inline && !download;
  return {
    'content-type': t.mime,
    ...(size !== null ? { 'content-length': size } : {}),
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${dispositionName(name)}`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, no-store',
    'referrer-policy': 'no-referrer',
    'cross-origin-resource-policy': 'same-origin',
    // HTML and SVG open with no scripts, no network and an opaque origin. (Other types run nothing: a PDF viewer needs
    // no CSP, and a CSP on it breaks some browsers' viewers.)
    ...(t.sandbox && inline ? { 'content-security-policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:" } : {}),
  };
}
