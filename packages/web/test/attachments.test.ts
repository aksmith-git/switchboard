import { describe, expect, it } from 'vitest';
import {
  canSend, checkFile, droppedPreviews, fallbackName, MAX_FILES, pastedFiles, shortName, showsThumb, shrinkTarget, type Chip,
} from '../src/attachments.ts';

const done: Chip = { key: 'a', name: 'a', size: 1, mime: 'text/plain', state: 'done', progress: 1, id: 'up_aaaaaaaaaaaaaaaa' };

describe('attachments', () => {
  it('shrinks a photo over 2048 px or 4 MB to at most 2048 px on its long edge', () => {
    expect(shrinkTarget({ mime: 'image/jpeg', size: 3e6, width: 4032, height: 3024 })).toEqual({ width: 2048, height: 1536 });
    expect(shrinkTarget({ mime: 'image/jpeg', size: 5e6, width: 1200, height: 900 })).toEqual({ width: 1200, height: 900 });
    expect(shrinkTarget({ mime: 'image/png', size: 2e5, width: 800, height: 600 })).toBeNull();
    expect(shrinkTarget({ mime: 'image/heic', size: 2e6, width: 3024, height: 4032 })).toEqual({ width: 1536, height: 2048 });
    expect(shrinkTarget({ mime: 'image/gif', size: 9e6, width: 4000, height: 4000 })).toBeNull();
    expect(shrinkTarget({ mime: 'application/pdf', size: 9e6, width: 0, height: 0 })).toBeNull();
  });

  it('refuses a file over 200 MB and an eleventh file', () => {
    expect(checkFile({ size: 200 * 1024 * 1024 + 1 }, 0)).toBe('Over 200 MB');
    expect(checkFile({ size: 200 * 1024 * 1024 }, 0)).toBeNull();
    expect(checkFile({ size: 10 }, MAX_FILES)).toBe('At most 10 files per message');
    expect(checkFile({ size: 10 }, 3)).toBeNull();
  });

  it('cuts a long name in the middle, keeping the extension', () => {
    expect(shortName('a-very-long-file-name-from-the-server.log', 20)).toBe('a-very-l…-server.log');
    expect(shortName('short.txt', 20)).toBe('short.txt');
    expect(shortName('no-extension-but-a-very-long-name', 12)).toBe('no-ext…-name');
  });

  it('sends when every chip is uploaded and there is text or a chip', () => {
    expect(canSend('', [done])).toBe(true);
    expect(canSend('hi', [])).toBe(true);
    expect(canSend(' ', [])).toBe(false);
    expect(canSend('hi', [{ ...done, state: 'uploading' }])).toBe(false);
    expect(canSend('hi', [{ ...done, state: 'failed' }])).toBe(false);
  });

  it('draws a thumbnail only for images every browser shows', () => {
    expect(['image/png', 'image/jpeg', 'image/gif', 'image/webp'].every(showsThumb)).toBe(true);
    expect(['image/heic', 'image/svg+xml', 'application/pdf', 'text/plain'].some(showsThumb)).toBe(false);
  });

  it('attaches pasted files only when the clipboard has no text, or text that only names them', () => {
    const shot = { name: 'image.png' };
    expect(pastedFiles([shot], '')).toEqual([shot]);
    expect(pastedFiles([shot], ' \n')).toEqual([shot]);
    // Excel cells: the text and a picture of it. The text pastes; nothing attaches.
    expect(pastedFiles([shot], 'Region\tTotal\nNorth\t12')).toEqual([]);
    // Files copied in Finder or Explorer come with their names (or paths) as the text.
    const a = { name: 'a.pdf' }, b = { name: 'b.txt' };
    expect(pastedFiles([a, b], 'a.pdf\nb.txt')).toEqual([a, b]);
    expect(pastedFiles([a], 'C:\\Users\\me\\a.pdf')).toEqual([a]);
    expect(pastedFiles([a], '/Users/me/a.pdf')).toEqual([a]);
    expect(pastedFiles([], 'text')).toEqual([]);
  });

  it('names a file that came without a name, keeping an extension for common types', () => {
    expect(fallbackName('image/png')).toBe('file.png');
    expect(fallbackName('application/pdf')).toBe('file.pdf');
    expect(fallbackName('application/x-thing')).toBe('file');
    expect(fallbackName('')).toBe('file');
  });

  it('names the previews of chips that left the store, so they can be revoked', () => {
    const a = { ...done, key: 'a', preview: 'blob:a' }, b = { ...done, key: 'b', preview: 'blob:b' }, c = { ...done, key: 'c' };
    expect(droppedPreviews({ 'thread:t': [a, b, c] }, { 'thread:t': [b] })).toEqual(['blob:a']);
    expect(droppedPreviews({ 'thread:t': [a], 'task:k': [b] }, {})).toEqual(['blob:a', 'blob:b']);
    expect(droppedPreviews({ 'thread:t': [a] }, { 'thread:t': [{ ...a, state: 'failed' }] })).toEqual([]);
  });
});
