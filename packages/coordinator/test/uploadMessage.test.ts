import { describe, expect, it } from 'vitest';
import type { AttachmentRecord } from '@switchboard/protocol';
import { attachmentKind, routerNote, taskNote, tooLong, withNote } from '../src/uploads/message.ts';

const MB = 1024 * 1024;
const rec = (o: Partial<AttachmentRecord>): AttachmentRecord => ({ id: 'up_aaaaaaaaaaaaaaaa', name: 'x', mime: 'text/plain', size: 10, kind: 'saved', ...o });

describe('attachmentKind', () => {
  it('sends images up to 5 MB and PDFs up to 20 MB inline, everything else saved', () => {
    expect(attachmentKind('image/jpeg', 4 * MB)).toBe('inline');
    expect(attachmentKind('image/webp', 5 * MB)).toBe('inline');
    expect(attachmentKind('image/png', 5 * MB + 1)).toBe('saved');
    expect(attachmentKind('image/heic', 1000)).toBe('saved');
    expect(attachmentKind('application/pdf', 20 * MB)).toBe('inline');
    expect(attachmentKind('application/pdf', 20 * MB + 1)).toBe('saved');
    expect(attachmentKind('text/csv', 10)).toBe('saved');
  });
});

describe('the notes', () => {
  it('calls a text file too long over 2,000 lines or 256 KB', () => {
    expect(tooLong(rec({ lines: 2001, size: 1000 }))).toBe(true);
    expect(tooLong(rec({ lines: 10, size: 256 * 1024 + 1 }))).toBe(true);
    expect(tooLong(rec({ lines: 2000, size: 1000 }))).toBe(false);
    expect(tooLong(rec({ lines: null, size: 50 * MB }))).toBe(false);
  });

  it('lists a task\'s saved files with sizes, lines and the hint', () => {
    expect(taskNote([
      rec({ name: 'server.log', path: '.switchboard/uploads/2026-12-09-server.log', size: 48.2 * MB, lines: 912334 }),
      rec({ name: 'photo.jpg', mime: 'image/jpeg', kind: 'inline', path: '.switchboard/uploads/2026-12-09-photo.jpg', size: 1.1 * MB, lines: null }),
      rec({ name: 'a.bin', path: '.switchboard/uploads/2026-12-09-a.bin', size: 2048, lines: null }),
    ])).toBe([
      'Attached files, saved in the project:',
      '- .switchboard/uploads/2026-12-09-server.log (48.2 MB, 912,334 lines; too long to read at once: use Grep, or Read with offset and limit)',
      '- .switchboard/uploads/2026-12-09-photo.jpg (1.1 MB, also attached above)',
      '- .switchboard/uploads/2026-12-09-a.bin (2 KB)',
    ].join('\n'));
    expect(taskNote([])).toBe('');
  });

  it('lists the router\'s files with their ids', () => {
    expect(routerNote([
      rec({ id: 'up_1111111111111111', name: 'server.log', size: 48.2 * MB }),
      rec({ id: 'up_2222222222222222', name: 'photo.jpg', mime: 'image/jpeg', kind: 'inline', size: 1.1 * MB }),
    ])).toBe([
      "Attached files (pass their ids in start_task's or message_task's attachments to give them to a task):",
      '- server.log (48.2 MB, text/plain), id up_1111111111111111',
      '- photo.jpg (1.1 MB, image/jpeg, attached above), id up_2222222222222222',
    ].join('\n'));
  });

  it('says when a router\'s runner is too old to show its photos and PDFs', () => {
    const log = rec({ id: 'up_1111111111111111', name: 'server.log', size: 10 });
    const photo = rec({ id: 'up_2222222222222222', name: 'photo.jpg', mime: 'image/jpeg', kind: 'inline', size: 10 });
    expect(routerNote([log, photo], 'mac')).toBe([
      "Attached files (pass their ids in start_task's or message_task's attachments to give them to a task):",
      '- server.log (10 B, text/plain), id up_1111111111111111',
      '- photo.jpg (10 B, image/jpeg), id up_2222222222222222',
      '(Photos and PDFs are not shown to you: the runner on the mac needs an update to carry them.)',
    ].join('\n'));
    // Nothing was left out: no line about it.
    expect(routerNote([log], 'mac')).not.toContain('not shown');
  });

  it('puts the note after the text, or alone', () => {
    expect(withNote('hi', 'NOTE')).toBe('hi\n\nNOTE');
    expect(withNote('  ', 'NOTE')).toBe('NOTE');
    expect(withNote('hi', '')).toBe('hi');
  });
});
