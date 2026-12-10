import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { startCoordinator, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, type TestRunner } from './runners.ts';

let runner: TestRunner | null = null;
let c: TestCoordinator | null = null;
afterEach(async () => { await c?.close(); await runner?.stop(); c = null; runner = null; });

describe('Attachments', () => {
  it('stores an upload, saves it into a task\'s project, and builds the blocks for inline ones', async () => {
    runner = await startTestRunner('pc');
    c = await startCoordinator([runner]);
    const t = c.store.createThread('x');
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const img = await c.attachments.upload(t.id, 'p.png', 'image/png', Readable.from([png]));
    const txt = await c.attachments.upload(t.id, 'log.txt', 'text/plain', Readable.from([Buffer.from('a\nb\n')]));
    expect(img).toMatchObject({ name: 'p.png', mime: 'image/png', size: 8, kind: 'inline' });
    expect(txt.kind).toBe('saved');

    const records = await c.attachments.saveTo('pc', 'demo', c.attachments.resolve(t.id, [img.id, txt.id]));
    expect(records[1]).toMatchObject({ lines: 2 });
    expect(readFileSync(join(runner.projectDir('demo'), records[1].path!), 'utf8')).toBe('a\nb\n');
    expect(c.attachments.blocks(records)).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: png.toString('base64') } },
    ]);
  });

  it('refuses ids from another thread or unknown ids', async () => {
    runner = await startTestRunner('pc');
    c = await startCoordinator([runner]);
    const a = c.store.createThread('a'), b = c.store.createThread('b');
    const u = await c.attachments.upload(a.id, 'x.txt', 'text/plain', Readable.from([Buffer.from('x')]));
    expect(() => c!.attachments.resolve(b.id, [u.id])).toThrow(/not found/);
    expect(() => c!.attachments.resolve(a.id, ['up_0000000000000000'])).toThrow(/not found/);
  });

  it('stops an upload over the size limit and keeps nothing of it', async () => {
    runner = await startTestRunner('pc');
    c = await startCoordinator([runner], { uploadMaxBytes: 4 });
    const t = c.store.createThread('x');
    await expect(c.attachments.upload(t.id, 'big.txt', 'text/plain', Readable.from([Buffer.from('12345')]))).rejects.toThrow(/too large/);
    expect(c.store.threadUploads(t.id)).toEqual([]);
    expect(readdirSync(join(dirname(c.dbFile), 'uploads'))).toEqual([]);
  });

  it('refuses the same id twice', async () => {
    runner = await startTestRunner('pc');
    c = await startCoordinator([runner]);
    const t = c.store.createThread('x');
    const u = await c.attachments.upload(t.id, 'x.txt', 'text/plain', Readable.from([Buffer.from('x')]));
    expect(() => c!.attachments.resolve(t.id, [u.id, u.id])).toThrow(/twice/);
  });

  it('sweeps unsent uploads older than a day with their files, and keeps sent and fresh ones', async () => {
    runner = await startTestRunner('pc');
    c = await startCoordinator([runner]);
    const t = c.store.createThread('x');
    const mk = (n: string) => c!.attachments.upload(t.id, n, 'text/plain', Readable.from([Buffer.from('x')]));
    const old = await mk('old.txt'), sent = await mk('sent.txt');
    c.attachments.markSent([sent]);
    c.attachments.sweep(Date.now() + 25 * 3600_000);
    const file = (id: string) => join(dirname(c!.dbFile), 'uploads', id);
    expect(existsSync(file(old.id))).toBe(false);
    expect(existsSync(file(sent.id))).toBe(true);
    const fresh = await mk('fresh.txt');
    c.attachments.sweep(Date.now());
    expect(existsSync(file(fresh.id))).toBe(true);
    expect(c.store.threadUploads(t.id).sort()).toEqual([sent.id, fresh.id].sort());
  });

  it('answers 502 runner_failed with the reason of the runner when it cannot save', async () => {
    runner = await startTestRunner('pc');
    c = await startCoordinator([runner]);
    const t = c.store.createThread('x');
    const u = await c.attachments.upload(t.id, 'x.txt', 'text/plain', Readable.from([Buffer.from('x')]));
    await expect(c.attachments.saveTo('pc', 'nope', [u])).rejects.toMatchObject({ status: 502, code: 'runner_failed', message: expect.stringContaining('x.txt') });
  });
});
