import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ShareError, ShareRegistry } from '../src/shares.ts';

let root: string, project: string, outside: string, tmp: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sb-share-'));
  project = join(root, 'demo'); outside = join(root, 'elsewhere'); tmp = join(root, 'tmp');
  for (const d of [project, outside, tmp]) mkdirSync(d);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const registry = (o: Partial<ConstructorParameters<typeof ShareRegistry>[0]> = {}) =>
  new ShareRegistry({ resolveProject: () => project, tmp, ...o });
const refused = (fn: () => unknown, status: number) => {
  try { fn(); } catch (e) { expect(e).toBeInstanceOf(ShareError); expect((e as ShareError).status).toBe(status); return; }
  throw new Error('expected a refusal');
};
const bytes = async (s: NodeJS.ReadableStream) => { const out: Buffer[] = []; for await (const c of s) out.push(c as Buffer); return Buffer.concat(out).toString(); };

describe('ShareRegistry', () => {
  it('shares a file by relative or absolute path and reads it back', async () => {
    writeFileSync(join(project, 'report.txt'), 'hello');
    mkdirSync(join(project, 'out')); writeFileSync(join(project, 'out', 'a b.png'), 'png');
    const r = registry();
    const a = r.register('demo', 'report.txt');
    expect(a).toMatchObject({ size: 5, name: 'report.txt' });
    expect(a.id).toMatch(/^rs_[0-9a-f]{32}$/);
    expect(await bytes(r.read(a.id, 'demo').stream)).toBe('hello');
    expect(r.register('demo', join(project, 'out', 'a b.png')).name).toBe('a b.png');
  });

  it('tells a file in a shareable folder (Downloads) from one in the project or temp folder', () => {
    const downloads = join(root, 'Downloads');
    mkdirSync(downloads);
    writeFileSync(join(downloads, 'bank.pdf'), 'x'); writeFileSync(join(project, 'a.txt'), 'x'); writeFileSync(join(tmp, 'b.txt'), 'x');
    writeFileSync(join(downloads, '.env'), 'x'); writeFileSync(join(outside, 'c.txt'), 'x');
    symlinkSync(join(outside, 'c.txt'), join(downloads, 'sneaky.txt'));
    const r = registry({ extraRoots: [downloads] });
    expect(r.register('demo', join(downloads, 'bank.pdf')).scope).toBe('outside');
    expect(r.register('demo', 'a.txt').scope).toBe('project');
    expect(r.register('demo', join(tmp, 'b.txt')).scope).toBe('project');
    refused(() => r.register('demo', join(downloads, '.env')), 403);
    refused(() => r.register('demo', join(downloads, 'sneaky.txt')), 403);
    refused(() => r.register('demo', join(outside, 'c.txt')), 403);
    refused(() => registry().register('demo', join(downloads, 'bank.pdf')), 403);
  });

  it('shares from the temp folder', () => {
    writeFileSync(join(tmp, 'x.csv'), 'a,b');
    expect(registry().register('demo', join(tmp, 'x.csv')).size).toBe(3);
  });

  it('refuses a path that climbs out of the project, or lies outside it', () => {
    writeFileSync(join(outside, 'secret.txt'), 's');
    refused(() => registry().register('demo', '../elsewhere/secret.txt'), 403);
    refused(() => registry().register('demo', join(outside, 'secret.txt')), 403);
    refused(() => registry().register('demo', '/etc/hosts'), 403);
  });

  it('refuses a symlink that leads out of the project, but follows one that stays inside', async () => {
    writeFileSync(join(outside, 'secret.txt'), 's');
    symlinkSync(join(outside, 'secret.txt'), join(project, 'link.txt'));
    symlinkSync(outside, join(project, 'dirlink'));
    writeFileSync(join(project, 'real.txt'), 'ok');
    symlinkSync(join(project, 'real.txt'), join(project, 'inside.txt'));
    refused(() => registry().register('demo', 'link.txt'), 403);
    refused(() => registry().register('demo', 'dirlink/secret.txt'), 403);
    const r = registry();
    expect(await bytes(r.read(r.register('demo', 'inside.txt').id, 'demo').stream)).toBe('ok');
  });

  it('refuses a file that becomes a symlink out of the project after it was shared', () => {
    const f = join(project, 'later.txt');
    writeFileSync(f, 'first');
    writeFileSync(join(outside, 'secret.txt'), 's');
    const r = registry();
    const { id } = r.register('demo', 'later.txt');
    rmSync(f);
    symlinkSync(join(outside, 'secret.txt'), f);
    refused(() => r.read(id, 'demo'), 403);
  });

  it('refuses secrets, keys, .git and other protected places', () => {
    mkdirSync(join(project, '.git')); writeFileSync(join(project, '.git', 'config'), 'x');
    mkdirSync(join(project, '.ssh')); writeFileSync(join(project, '.ssh', 'notes.txt'), 'x');
    for (const f of ['.env', '.env.local', 'server.pem', 'id_ed25519', 'api.key']) writeFileSync(join(project, f), 'x');
    for (const p of ['.git/config', '.ssh/notes.txt', '.env', '.env.local', 'server.pem', 'id_ed25519', 'api.key']) refused(() => registry().register('demo', p), 403);
  });

  it('shares what the user attached (.switchboard/uploads), but nothing else under .switchboard', () => {
    mkdirSync(join(project, '.switchboard', 'uploads'), { recursive: true });
    writeFileSync(join(project, '.switchboard', 'uploads', '2026-12-13-photo.png'), 'png');
    writeFileSync(join(project, '.switchboard', 'uploads', '2026-12-13-key.pem'), 'x');
    writeFileSync(join(project, '.switchboard', 'state.json'), 'x');
    mkdirSync(join(project, '.switchboard', 'uploads', '.git'), { recursive: true });
    writeFileSync(join(project, '.switchboard', 'uploads', '.git', 'config'), 'x');
    const r = registry();
    expect(r.register('demo', '.switchboard/uploads/2026-12-13-photo.png')).toMatchObject({ name: '2026-12-13-photo.png', scope: 'project' });
    refused(() => r.register('demo', '.switchboard/uploads/2026-12-13-key.pem'), 403);
    refused(() => r.register('demo', '.switchboard/uploads/.git/config'), 403);
    try { r.register('demo', '.switchboard/state.json'); } catch (e) { expect((e as Error).message).toMatch(/copy it to the project folder/); return; }
    throw new Error('expected a refusal');
  });

  it('serves a shared upload again when read, and an uploads folder outside a project stays protected', () => {
    mkdirSync(join(project, '.switchboard', 'uploads'), { recursive: true });
    writeFileSync(join(project, '.switchboard', 'uploads', 'a.txt'), 'hi');
    const r = registry();
    const id = r.register('demo', '.switchboard/uploads/a.txt').id;
    expect(r.read(id, 'demo').size).toBe(2);
    mkdirSync(join(tmp, '.switchboard', 'uploads'), { recursive: true });
    writeFileSync(join(tmp, '.switchboard', 'uploads', 'b.txt'), 'x');
    refused(() => r.register('demo', join(tmp, '.switchboard', 'uploads', 'b.txt')), 403);
  });

  it('with no project (the router): an absolute path in the temp folder, never a relative path or a project file', () => {
    writeFileSync(join(tmp, 'out.csv'), 'a,b'); writeFileSync(join(project, 'p.txt'), 'x');
    const r = registry();
    expect(r.register('', join(tmp, 'out.csv'))).toMatchObject({ size: 3, scope: 'project' });
    refused(() => r.register('', 'out.csv'), 400);
    refused(() => r.register('', join(project, 'p.txt')), 403);
    refused(() => r.register('', join(outside, 'x')), 404);
  });

  it('refuses a directory, a missing file, an empty path and a NUL', () => {
    mkdirSync(join(project, 'dir'));
    refused(() => registry().register('demo', 'dir'), 400);
    refused(() => registry().register('demo', 'nope.txt'), 404);
    refused(() => registry().register('demo', ''), 400);
    refused(() => registry().register('demo', 'a\0b'), 400);
  });

  it('refuses a file over the size cap, at registration and when it has grown since', () => {
    writeFileSync(join(project, 'big.bin'), '12345');
    refused(() => registry({ maxBytes: 4 }).register('demo', 'big.bin'), 413);
    writeFileSync(join(project, 'grows.txt'), '1');
    const r = registry({ maxBytes: 4 });
    const { id } = r.register('demo', 'grows.txt');
    writeFileSync(join(project, 'grows.txt'), '123456');
    refused(() => r.read(id, 'demo'), 413);
  });

  it('only serves ids it issued, and forgets them after eight days', () => {
    writeFileSync(join(project, 'a.txt'), 'a');
    let now = 1_000_000;
    const r = registry({ now: () => now });
    const { id } = r.register('demo', 'a.txt');
    refused(() => r.read('rs_' + '0'.repeat(32), 'demo'), 404);
    refused(() => r.read(join(project, 'a.txt'), 'demo'), 404);
    now += 9 * 24 * 3600_000;
    refused(() => r.read(id, 'demo'), 404);
  });

  it('keeps its ids across a restart in a file only the owner can read', () => {
    writeFileSync(join(project, 'a.txt'), 'a');
    const file = join(root, 'shares.json');
    const { id } = registry({ file }).register('demo', 'a.txt');
    expect(JSON.parse(readFileSync(file, 'utf8'))[id]).toBeDefined();
    expect(registry({ file }).read(id, 'demo').size).toBe(1);
  });
});
