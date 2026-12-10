// The composer's attachments (plan 9): one chip per file, uploaded at once, sent by id. Pure (attachments.test.ts).

export const MAX_FILES = 10;
export const MAX_BYTES = 200 * 1024 * 1024;
const SHRINK_EDGE = 2048;
const SHRINK_BYTES = 4 * 1024 * 1024;

export interface Chip {
  /** Stable while it uploads (React key). */
  key: string;
  name: string;
  size: number;
  mime: string;
  state: 'uploading' | 'done' | 'failed';
  /** 0 to 1. */
  progress: number;
  /** The upload id once done. */
  id?: string;
  error?: string;
  /** An object URL for an image's thumbnail (revoked once the chip leaves the store: droppedPreviews). */
  preview?: string;
}

/** The size to redraw a photo at, or null to send it as it is (GIF, PDF, small images). */
export function shrinkTarget(f: { mime: string; size: number; width: number; height: number }): { width: number; height: number } | null {
  if (f.mime !== 'image/jpeg' && f.mime !== 'image/png' && f.mime !== 'image/webp' && f.mime !== 'image/heic') return null;
  const edge = Math.max(f.width, f.height);
  if (edge <= SHRINK_EDGE && f.size <= SHRINK_BYTES) return null;
  const k = Math.min(1, SHRINK_EDGE / edge);
  return { width: Math.round(f.width * k), height: Math.round(f.height * k) };
}

/** Whether a chip shows the file itself as its thumbnail: images every browser draws (not HEIC or SVG). */
export const showsThumb = (mime: string): boolean =>
  mime === 'image/png' || mime === 'image/jpeg' || mime === 'image/gif' || mime === 'image/webp';

/** Why a file cannot be attached, or null. count: the chips already there that count (not the refused ones). */
export function checkFile(f: { size: number }, count: number): string | null {
  if (count >= MAX_FILES) return `At most ${MAX_FILES} files per message`;
  if (f.size > MAX_BYTES) return 'Over 200 MB';
  return null;
}

/** A long name cut in the middle, keeping its extension: "a-very-lon…erver.log". */
export function shortName(name: string, max = 24): string {
  if (name.length <= max) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 8 ? name.slice(dot) : '';
  const room = max - ext.length - 1;
  const head = Math.ceil(room / 2), tail = room - head;
  return `${name.slice(0, head)}…${name.slice(name.length - ext.length - tail, name.length - ext.length)}${ext}`;
}

/**
 * The files a paste attaches. Office apps (Excel, Word, OneNote) put both the text and a picture of it on the clipboard,
 * and Chromium offers the picture as image.png: when there is text, the text pastes as usual and nothing attaches. The
 * exception is text that only names the pasted files (a file copied in Finder or Explorer), which attaches the files.
 */
export function pastedFiles<T extends { name: string }>(files: readonly T[], text: string): T[] {
  if (!files.length) return [];
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const names = new Set(files.map(f => f.name));
  return lines.every(l => names.has(l.split(/[\\/]/).pop() ?? l)) ? [...files] : [];
}

const MIME_EXT: Readonly<Record<string, string>> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic',
  'application/pdf': 'pdf', 'text/plain': 'txt',
};

/** The name of a file that came without one (some pastes): "file", with an extension for the common types. */
export const fallbackName = (mime: string): string => (MIME_EXT[mime] ? `file.${MIME_EXT[mime]}` : 'file');

/** Send is allowed when every chip has uploaded and there is text or at least one chip. */
export const canSend = (text: string, chips: readonly Chip[]): boolean =>
  chips.every(c => c.state === 'done') && (text.trim().length > 0 || chips.length > 0);

/** The previews of the chips in `before` that are gone from `after` (removed, sent, or their thread deleted). */
export function droppedPreviews(before: Readonly<Record<string, readonly Chip[]>>, after: Readonly<Record<string, readonly Chip[]>>): string[] {
  const kept = new Set(Object.values(after).flatMap(l => l.flatMap(c => (c.preview ? [c.preview] : []))));
  return Object.values(before).flatMap(l => l.flatMap(c => (c.preview && !kept.has(c.preview) ? [c.preview] : [])));
}
