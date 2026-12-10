// Redraws a photo smaller before upload (attachments.ts shrinkTarget): JPEG at 0.85. Answers the file as it was when it
// needs no shrinking or the browser cannot decode it (HEIC outside Safari, or not enough memory for the bitmap): the
// upload then sends the original. DOM: covered by the e2e test.
import { shrinkTarget } from './attachments.ts';

export async function shrinkImage(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) return file;
  let bitmap: ImageBitmap;
  // A phone photo's EXIF orientation, applied, so the redrawn photo is the right way up.
  try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { return file; }
  try {
    const target = shrinkTarget({ mime: file.type, size: file.size, width: bitmap.width, height: bitmap.height });
    if (!target) return file;
    const canvas = document.createElement('canvas');
    canvas.width = target.width;
    canvas.height = target.height;
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;
      // JPEG has no transparency: a transparent PNG's background turns white rather than black.
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, target.width, target.height);
      ctx.drawImage(bitmap, 0, 0, target.width, target.height);
      const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/jpeg', 0.85));
      if (!blob) return file;
      return new File([blob], `${file.name.replace(/\.[^.]+$/, '')}.jpg`, { type: 'image/jpeg' });
    } finally {
      // Free the canvas's memory now rather than at the next collection (iOS limits the total canvas memory).
      canvas.width = 0;
      canvas.height = 0;
    }
  } finally {
    bitmap.close();
  }
}

let queue: Promise<unknown> = Promise.resolve();

/**
 * shrinkImage, one photo at a time: ten 12-megapixel photos decoded at once would need about 500 MB, more than an
 * iPhone gives a page. The uploads that follow may still overlap. A file whose chip was removed (signal aborted)
 * while it waited is answered as it is, unshrunk.
 */
export function shrinkQueued(file: File, signal?: AbortSignal): Promise<File> {
  const next = queue.then(() => (signal?.aborted ? file : shrinkImage(file)));
  queue = next.catch(() => {});
  return next;
}
