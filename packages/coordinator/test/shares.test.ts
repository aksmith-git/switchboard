import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanName, SHARE_TTL_MS } from '../src/shares/service.ts';
import { taskInstructions } from '../src/tasks/tools.ts';
import { shareHeaders, shareType } from '../src/shares/mime.ts';
import { ofType, startCoordinator, taskEvents, TEST_LOGIN, threadEvents, type TestCoordinator } from './coordinator.ts';
import { startTestRunner, waitUntil, type TestRunner } from './runners.ts';

describe('shareType and shareHeaders', () => {
  it('types by extension, and downloads what it does not know', () => {
    expect(shareType('a.PNG')).toEqual({ mime: 'image/png', inline: true, sandbox: false });
    expect(shareType('a.pdf').mime).toBe('application/pdf');
    expect(shareType('notes.md')).toMatchObject({ mime: 'text/plain; charset=utf-8', inline: true });
    expect(shareType('page.html')).toMatchObject({ inline: true, sandbox: true });
    expect(shareType('pic.svg')).toMatchObject({ mime: 'image/svg+xml', sandbox: true });
    expect(shareType('app.exe')).toEqual({ mime: 'application/octet-stream', inline: false, sandbox: false });
    expect(shareType('noext')).toMatchObject({ inline: false });
  });

  it('serves HTML inline in a script-free sandbox, and as a plain download with no sandbox needed', () => {
    const open = shareHeaders('page.html', 'text/html; charset=utf-8', 10, false);
    expect(open['content-disposition']).toBe("inline; filename*=UTF-8''page.html");
    expect(open['content-security-policy']).toMatch(/^sandbox; default-src 'none'/);
    expect(open['content-security-policy']).not.toMatch(/script-src|allow-scripts/);
    expect(open['x-content-type-options']).toBe('nosniff');
    expect(open['cache-control']).toBe('private, no-store');
    const dl = shareHeaders('page.html', 'text/html; charset=utf-8', 10, true);
    expect(dl['content-disposition']).toMatch(/^attachment;/);
    expect(dl['content-security-policy']).toBeUndefined();
    expect(shareHeaders('x.bin', 'application/octet-stream', 1, false)['content-disposition']).toMatch(/^attachment;/);
  });

  it('escapes a name that could break the header', () => {
    const h = shareHeaders("a\"b'c(1)*.txt", 'text/plain; charset=utf-8', 1, false);
    expect(h['content-disposition']).toBe("inline; filename*=UTF-8''a%22b%27c%281%29%2A.txt");
  });

  it('cleans a display name to its base name', () => {
    expect(cleanName('../../etc/passwd')).toBe('passwd');
    expect(cleanName('a\\b\\c.txt')).toBe('c.txt');
    expect(cleanName('x\r\ny.txt')).toBe('xy.txt');
  });
});

let runner: TestRunner | null = null;
let c: TestCoordinator | null = null;
afterEach(async () => { await c?.close(); await runner?.stop(); c = null; runner = null; });

async function setup(opts: { features?: string[]; now?: () => number } = {}) {
  runner = await startTestRunner('pc', { projects: ['demo'], ...(opts.features ? { features: opts.features } : {}) });
  c = await startCoordinator([runner], { api: true, now: opts.now });
  const thread = c.store.createThread('T');
  const task = await c.tasks.create({ threadId: thread.id, machine: 'pc', project: 'demo', prompt: 'work', title: 'T', mode: 'auto', ifOffline: 'refuse', source: 'user' });
  const dir = runner.projectDir('demo');
  const get = (url: string, method: 'GET' | 'HEAD' = 'GET', login: string | null = TEST_LOGIN) =>
    c!.app!.inject({ method, url, headers: login ? { 'tailscale-user-login': login, 'x-switchboard-client': 'web' } : {} });
  return { task, thread, dir, get };
}

describe('sharing a file', { timeout: 30_000 }, () => {
  it('registers a file, puts a card in the task, and serves it open and as a download', async () => {
    const { task, dir, get } = await setup();
    writeFileSync(join(dir, 'report.html'), '<h1>hi</h1><script>alert(1)</script>');
    const link = await c!.shares.share(task.id, 'report.html', 'Weekly report');
    expect(link).toMatchObject({ name: 'Weekly report.html', size: 36, url: expect.stringMatching(/^\/api\/files\/sf_[A-Za-z0-9_-]{32}$/) });
    expect(link.downloadUrl).toBe(`${link.url}?download=1`);

    const [card] = ofType(taskEvents(c!, task.id), 'file_shared');
    expect(card).toMatchObject({ name: 'Weekly report.html', mime: 'text/html; charset=utf-8', size: 36, inline: true });
    expect(link.url).toBe(`/api/files/${card.shareId}`);

    const open = await get(link.url);
    expect(open.statusCode).toBe(200);
    expect(open.body).toBe('<h1>hi</h1><script>alert(1)</script>');
    expect(open.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(open.headers['content-length']).toBe('36');
    expect(open.headers['content-disposition']).toBe("inline; filename*=UTF-8''Weekly%20report.html");
    expect(open.headers['content-security-policy']).toMatch(/^sandbox;/);
    expect(open.headers['x-content-type-options']).toBe('nosniff');

    const dl = await get(link.downloadUrl);
    expect(dl.headers['content-disposition']).toMatch(/^attachment;/);
    const head = await get(link.url, 'HEAD');
    expect(head.statusCode).toBe(200);
    expect(head.headers['content-length']).toBe('36');
    expect(head.body).toBe('');
  });

  it('serves an image inline and an unknown type only as a download', async () => {
    const { task, dir, get } = await setup();
    writeFileSync(join(dir, 'p.png'), Buffer.from('89504e47', 'hex'));
    writeFileSync(join(dir, 'tool.bin'), 'x');
    const png = await c!.shares.share(task.id, 'p.png');
    const bin = await c!.shares.share(task.id, join(dir, 'tool.bin'));
    expect((await get(png.url)).headers).toMatchObject({ 'content-type': 'image/png', 'content-disposition': "inline; filename*=UTF-8''p.png" });
    expect((await get(bin.url)).headers).toMatchObject({ 'content-type': 'application/octet-stream', 'content-disposition': "attachment; filename*=UTF-8''tool.bin" });
    expect(ofType(taskEvents(c!, task.id), 'file_shared').map(e => e.inline)).toEqual([true, false]);
  });

  it('types by the real file, not by a display name that claims another type', async () => {
    const { task, dir, get } = await setup();
    writeFileSync(join(dir, 'data.bin'), '<script>1</script>');
    const link = await c!.shares.share(task.id, 'data.bin', 'nice.html');
    expect(link.name).toBe('nice.html');
    expect((await get(link.url)).headers).toMatchObject({ 'content-type': 'application/octet-stream', 'content-disposition': "attachment; filename*=UTF-8''nice.html" });
  });

  it('needs the Tailscale login, and answers 404 for an unknown or malformed id', async () => {
    const { task, dir, get } = await setup();
    writeFileSync(join(dir, 'a.txt'), 'a');
    const link = await c!.shares.share(task.id, 'a.txt');
    expect((await get(link.url, 'GET', null)).statusCode).toBe(401);
    expect((await get(link.url, 'GET', 'someone@example.com')).statusCode).toBe(403);
    expect((await get('/api/files/sf_' + 'A'.repeat(32))).statusCode).toBe(404);
    expect((await get('/api/files/not-an-id')).statusCode).toBe(404);
    expect((await get('/api/files/..%2Fuploads')).statusCode).toBe(404);
  });

  it('stops serving at expiry', async () => {
    let now = Date.now();
    const { task, dir, get } = await setup({ now: () => now });
    writeFileSync(join(dir, 'a.txt'), 'a');
    const link = await c!.shares.share(task.id, 'a.txt');
    expect((await get(link.url)).statusCode).toBe(200);
    now += SHARE_TTL_MS + 1000;
    expect((await get(link.url)).statusCode).toBe(404);
    c!.shares.sweep();
    expect(c!.store.getSharedFile(link.url.split('/').pop()!)).toBeNull();
  });

  it('refuses what the runner refuses, with its reason', async () => {
    const { task, dir } = await setup();
    const outside = join(dirname(dir), 'outside.txt');
    writeFileSync(outside, 'secret');
    symlinkSync(outside, join(dir, 'link.txt'));
    mkdirSync(join(dir, '.git')); writeFileSync(join(dir, '.git', 'config'), 'x');
    writeFileSync(join(dir, '.env'), 'K=v');
    await expect(c!.shares.share(task.id, '../outside.txt')).rejects.toThrow(/only files inside/);
    await expect(c!.shares.share(task.id, 'link.txt')).rejects.toThrow(/only files inside/);
    await expect(c!.shares.share(task.id, '.git/config')).rejects.toThrow(/protected/);
    await expect(c!.shares.share(task.id, '.env')).rejects.toThrow(/protected/);
    await expect(c!.shares.share(task.id, 'missing.txt')).rejects.toThrow(/no such file/);
    expect(ofType(taskEvents(c!, task.id), 'file_shared')).toEqual([]);
  });

  it('shares a file the user attached (.switchboard/uploads) and tells a task how to share a protected one', async () => {
    const { task, dir } = await setup();
    mkdirSync(join(dir, '.switchboard', 'uploads'), { recursive: true });
    writeFileSync(join(dir, '.switchboard', 'uploads', '2026-12-13-scan.pdf'), 'pdf');
    writeFileSync(join(dir, '.switchboard', 'secret.txt'), 'x');
    const link = await c!.shares.share(task.id, '.switchboard/uploads/2026-12-13-scan.pdf');
    expect(link.name).toBe('2026-12-13-scan.pdf');
    await expect(c!.shares.share(task.id, '.switchboard/secret.txt')).rejects.toThrow(/copy it into the share folder.*and share the copy/);
  });

  it('says to update a runner that cannot share, and refuses while the machine is offline', async () => {
    const { task } = await setup({ features: ['uploads', 'title', 'task-mcp'] });
    await expect(c!.shares.share(task.id, 'a.txt')).rejects.toThrow(/update the runner/);
  });

  it('asks first for a file outside the project (Downloads): shared when allowed, refused when denied', async () => {
    const { task, dir } = await setup();
    writeFileSync(join(runner!.downloadsDir, 'tax.pdf'), 'pdf');
    writeFileSync(join(dir, 'ok.txt'), 'ok');
    const inProject = await c!.shares.share(task.id, 'ok.txt');
    expect(inProject.name).toBe('ok.txt');
    expect(c!.store.listApprovals({ taskId: task.id })).toEqual([]);

    const path = join(runner!.downloadsDir, 'tax.pdf');
    const pending = c!.shares.share(task.id, path, 'Tax');
    await waitUntil(() => c!.store.listApprovals({ taskId: task.id, state: 'pending' }).length === 1);
    const [card] = c!.store.listApprovals({ taskId: task.id, state: 'pending' });
    expect(card).toMatchObject({ toolName: 'mcp__switchboard__share_file', kind: 'permission', input: { path, name: 'Tax', size: 3 } });
    expect(ofType(taskEvents(c!, task.id), 'file_shared')).toHaveLength(1);
    await c!.tasks.decide(card.id, { decision: 'allow' }, 'user');
    expect(await pending).toMatchObject({ name: 'Tax.pdf', size: 3 });
    expect(ofType(taskEvents(c!, task.id), 'file_shared')).toHaveLength(2);

    const denied = c!.shares.share(task.id, path);
    await waitUntil(() => c!.store.listApprovals({ taskId: task.id, state: 'pending' }).length === 1);
    await c!.tasks.decide(c!.store.listApprovals({ taskId: task.id, state: 'pending' })[0].id, { decision: 'deny' }, 'user');
    await expect(denied).rejects.toThrow(/not approved/);
    expect(ofType(taskEvents(c!, task.id), 'file_shared')).toHaveLength(2);
  });

  it('gives up on an approval nobody answers, and cancels the card', async () => {
    const { task } = await setup();
    writeFileSync(join(runner!.downloadsDir, 'x.txt'), 'x');
    await expect(c!.tasks.askToShare(task.id, { path: 'x', size: 1 }, 50, 10)).resolves.toBe(false);
    expect(c!.store.listApprovals({ taskId: task.id })[0]!.state).toBe('cancelled');
  });

  it('holds a working task in "waiting" while its share_file call waits for the OK, then shares', async () => {
    runner = await startTestRunner('pc', { projects: ['demo'] });
    c = await startCoordinator([runner], { api: true, initTimeoutMs: 30_000 });
    c.tasks.mcpUrl = () => `${c!.apiUrl}/mcp/task`;
    const file = join(runner.downloadsDir, 'invoice.pdf');
    writeFileSync(file, 'pdf!');
    const thread = c.store.createThread('T');
    const task = await c.tasks.create({
      threadId: thread.id, machine: 'pc', project: 'demo', title: 'T', mode: 'bypass', ifOffline: 'refuse', source: 'user',
      prompt: `mcp share_file ${JSON.stringify({ path: file })}`,
    });
    await waitUntil(() => c!.store.listApprovals({ taskId: task.id, state: 'pending' }).length === 1, 30_000);
    expect(c.store.getTask(task.id)!.state).toBe('waiting');
    expect(ofType(taskEvents(c, task.id), 'file_shared')).toEqual([]);
    await c.tasks.decide(c.store.listApprovals({ taskId: task.id, state: 'pending' })[0].id, { decision: 'allow' }, 'user');
    await waitUntil(() => ofType(taskEvents(c!, task.id), 'file_shared').length === 1, 30_000);
    expect(c.store.getTask(task.id)!.state).not.toBe('waiting');
  });

  it('is removed with its thread', async () => {
    const { task, thread, dir } = await setup();
    writeFileSync(join(dir, 'a.txt'), 'a');
    const link = await c!.shares.share(task.id, 'a.txt');
    await c!.threads.delete(thread.id, true);
    expect(c!.store.getSharedFile(link.url.split('/').pop()!)).toBeNull();
  });

  it('lets the router share a file: a card in the thread, a link that works with only the Tailscale login', async () => {
    const { thread, dir, get } = await setup();
    writeFileSync(join(dir, 'out.txt'), 'router made');
    const link = await c!.shares.shareFromRouter(thread.id, 'pc', 'demo', 'out.txt', 'Result');
    expect(link).toMatchObject({ name: 'Result.txt', size: 11 });
    const [card] = threadEvents(c!, thread.id).filter(b => b.type === 'file_shared');
    expect(card).toMatchObject({ type: 'file_shared', name: 'Result.txt', inline: true });
    // Safari has no app session or cookie: the Tailscale login header (added by tailscale serve) is all the request has.
    const got = await get(link.url);
    expect(got.statusCode).toBe(200);
    expect(got.body).toBe('router made');
    expect((await get(link.downloadUrl)).headers['content-disposition']).toMatch(/^attachment;/);
    expect((await get(link.url, 'GET', null)).statusCode).toBe(401);
    // No project: an absolute path in the temp folder works, a relative path or a Downloads file does not.
    const tmpFile = join(runner!.tmpDir, 'r.txt');
    writeFileSync(tmpFile, 'tmp');
    expect((await c!.shares.shareFromRouter(thread.id, 'pc', undefined, tmpFile)).size).toBe(3);
    await expect(c!.shares.shareFromRouter(thread.id, 'pc', undefined, 'out.txt')).rejects.toThrow(/absolute path/);
    writeFileSync(join(runner!.downloadsDir, 'tax.pdf'), 'pdf');
    await expect(c!.shares.shareFromRouter(thread.id, 'pc', 'demo', join(runner!.downloadsDir, 'tax.pdf'))).rejects.toThrow(/ask a task on the pc/);
    await expect(c!.shares.shareFromRouter(thread.id, 'nope', 'demo', 'out.txt')).rejects.toThrow();
  });

  it('is offered to a task as the share_file tool, and answers its link', async () => {
    runner = await startTestRunner('pc', { projects: ['demo'] });
    c = await startCoordinator([runner], { api: true, initTimeoutMs: 30_000 });
    c.tasks.mcpUrl = () => `${c!.apiUrl}/mcp/task`;
    writeFileSync(join(runner.projectDir('demo'), 'out.txt'), 'made by the task');
    const thread = c.store.createThread('T');
    const task = await c.tasks.create({
      threadId: thread.id, machine: 'pc', project: 'demo', title: 'T', mode: 'auto', ifOffline: 'refuse', source: 'user',
      prompt: `mcp share_file ${JSON.stringify({ path: 'out.txt', name: 'Output' })}`,
    });
    await waitUntil(() => ofType(taskEvents(c!, task.id), 'file_shared').length === 1, 30_000);
    const [card] = ofType(taskEvents(c!, task.id), 'file_shared');
    expect(card).toMatchObject({ name: 'Output.txt', size: 16, inline: true });
    expect(c.store.listApprovals({ taskId: task.id })).toEqual([]);
    const got = await c.app!.inject({ method: 'GET', url: `/api/files/${card.shareId}`, headers: { 'tailscale-user-login': TEST_LOGIN, 'x-switchboard-client': 'web' } });
    expect(got.body).toBe('made by the task');
  });
});

describe('the share folder in what tasks are told', () => {
  it('the task instructions name the share folder', () => {
    expect(taskInstructions()).toContain('~/.switchboard/share');
  });
});
