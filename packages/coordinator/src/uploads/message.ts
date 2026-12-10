// What Claude reads about attachments (docs/architecture.md, "Attachments"). Pure.
import { formatSize, INLINE_IMAGE_MAX, INLINE_PDF_MAX, type AttachmentKind, type AttachmentRecord } from '@switchboard/protocol';

const IMAGES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** A type a browser may show in place (raster images and PDFs; never SVG or HTML, which can run script). */
export const showsInline = (mime: string): boolean => IMAGES.has(mime) || mime === 'application/pdf';

export function attachmentKind(mime: string, size: number): AttachmentKind {
  if (IMAGES.has(mime)) return size <= INLINE_IMAGE_MAX ? 'inline' : 'saved';
  if (mime === 'application/pdf') return size <= INLINE_PDF_MAX ? 'inline' : 'saved';
  return 'saved';
}

/** A text file Claude should not read whole: over 2,000 lines or 256 KB. */
export const tooLong = (r: AttachmentRecord): boolean => r.lines != null && (r.lines > 2000 || r.size > 256 * 1024);

function details(r: AttachmentRecord): string {
  const parts = [formatSize(r.size)];
  if (r.lines != null) parts.push(`${r.lines.toLocaleString('en-US')} line${r.lines === 1 ? '' : 's'}`);
  let s = parts.join(', ');
  if (tooLong(r)) s += '; too long to read at once: use Grep, or Read with offset and limit';
  if (r.kind === 'inline') s += ', also attached above';
  return s;
}

/** A task's note: each saved file's path in the project. Empty with no attachments. */
export function taskNote(records: readonly AttachmentRecord[]): string {
  if (!records.length) return '';
  return ['Attached files, saved in the project:', ...records.map(r => `- ${r.path ?? r.name} (${details(r)})`)].join('\n');
}

/**
 * The router's note: names, sizes, types and the ids it can pass to a task. notShownOn: the router's machine, when its
 * runner is too old to carry content blocks, so the photos and PDFs were left out of the message.
 */
export function routerNote(records: readonly AttachmentRecord[], notShownOn?: string): string {
  if (!records.length) return '';
  const shown = (r: AttachmentRecord) => r.kind === 'inline' && !notShownOn;
  const lines = [
    "Attached files (pass their ids in start_task's or message_task's attachments to give them to a task):",
    ...records.map(r => `- ${r.name} (${formatSize(r.size)}, ${r.mime}${shown(r) ? ', attached above' : ''}), id ${r.id}`),
  ];
  if (notShownOn && records.some(r => r.kind === 'inline')) {
    lines.push(`(Photos and PDFs are not shown to you: the runner on the ${notShownOn} needs an update to carry them.)`);
  }
  return lines.join('\n');
}

export function withNote(text: string, note: string): string {
  if (!note) return text;
  return text.trim() ? `${text}\n\n${note}` : note;
}
