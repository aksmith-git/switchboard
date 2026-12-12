import { describe, expect, it } from 'vitest';
import type { StoredEvent, TaskEventBody } from '@switchboard/protocol';
import { expiryText } from '../src/components/SharedFileCard.tsx';
import { taskEntries } from '../src/transcript.ts';
import { downloadHref, shareItem, shareOpenMode, shareUrl } from '../src/viewer.ts';

const ID = `sf_${'A'.repeat(32)}`;
const at = '2026-12-08T00:00:00.000Z';
const shared = (over: Partial<Extract<TaskEventBody, { type: 'file_shared' }>> = {}): StoredEvent<TaskEventBody> => ({
  seq: 3, at,
  body: { type: 'file_shared', shareId: ID, name: 'report.html', mime: 'text/html; charset=utf-8', size: 2048, inline: true, expiresAt: '2026-12-15T00:00:00.000Z', ...over },
});

describe('shared files in the transcript', () => {
  it('shows a file_shared event as a file entry, in order', () => {
    const entries = taskEntries([
      { seq: 1, at, body: { type: 'assistant_text', text: 'Made it.' } }, { seq: 2, at, body: { type: 'notice', text: 'x' } }, shared(),
    ], {});
    expect(entries.map(e => e.kind)).toEqual(['assistant', 'status', 'file']);
    expect(entries[2]).toMatchObject({ kind: 'file', seq: 3, shareId: ID, name: 'report.html', size: 2048, inline: true });
  });
});

describe('shared file links', () => {
  it('points at /api/files and downloads with ?download=1', () => {
    const item = shareItem({ shareId: ID, name: 'a.pdf', mime: 'application/pdf', size: 5 });
    expect(item.url).toBe(`/api/files/${ID}`);
    expect(shareUrl(ID)).toBe(item.url);
    expect(downloadHref(item)).toBe(`/api/files/${ID}?download=1`);
  });

  it('drops the charset from the type the viewer sees', () => {
    expect(shareItem({ shareId: ID, name: 'a.txt', mime: 'text/plain; charset=utf-8', size: 1 }).mime).toBe('text/plain');
  });

  it('opens images in the viewer and other viewable files in the browser; the rest in the viewer card', () => {
    expect(shareOpenMode({ mime: 'image/png', inline: true })).toBe('viewer');
    expect(shareOpenMode({ mime: 'application/pdf', inline: true })).toBe('outside');
    expect(shareOpenMode({ mime: 'text/html; charset=utf-8', inline: true })).toBe('outside');
    expect(shareOpenMode({ mime: 'text/plain; charset=utf-8', inline: true })).toBe('outside');
    expect(shareOpenMode({ mime: 'image/svg+xml', inline: true })).toBe('viewer');
    expect(shareOpenMode({ mime: 'application/octet-stream', inline: false })).toBe('viewer');
  });

  it('says when the link works until, or that it expired', () => {
    expect(expiryText('2026-12-15T12:00:00.000Z', Date.parse('2026-12-08T00:00:00Z'))).toMatch(/^link works until /);
    expect(expiryText('2026-12-07T00:00:00.000Z', Date.parse('2026-12-08T00:00:00Z'))).toBe('link expired');
  });
});
