import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createApi, type XhrLike } from '../src/api.ts';

/** A fetch that records each request and answers with the given status and JSON. */
function fakeFetch(status = 200, json: unknown = {}) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const headers: Array<Record<string, string>> = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : undefined });
    headers.push({ ...(init?.headers as Record<string, string> | undefined) });
    return new Response(status === 204 ? null : JSON.stringify(json), { status });
  };
  return { calls, headers, api: createApi(fetchFn) };
}

describe('the client header', () => {
  it('goes with every call, with and without a body, so the coordinator does not take the app for a script', async () => {
    const { headers, api } = fakeFetch();
    await api.threads();
    await api.patchThread('th1', { startedBy: 'user' });
    await api.deleteTask('k1');
    expect(headers).toEqual([
      { 'x-switchboard-client': 'web' },
      { 'x-switchboard-client': 'web', 'content-type': 'application/json' },
      { 'x-switchboard-client': 'web' },
    ]);
  });
});

describe('the plan 7 API methods', () => {
  it('patches, deletes and creates threads, and renames groups', async () => {
    const { calls, api } = fakeFetch();
    await api.patchThread('th1', { pinned: true, group: null, archived: false, taskModel: 'haiku', taskEffort: 'low' });
    await api.renameGroup('Work', null);
    await api.createThread();
    await api.createThread({ reuseEmpty: true });
    await api.createThread({ title: 'Fix login', reuseEmpty: true });
    expect(calls).toEqual([
      { url: '/api/threads/th1', method: 'PATCH', body: { pinned: true, group: null, archived: false, taskModel: 'haiku', taskEffort: 'low' } },
      { url: '/api/thread-groups/rename', method: 'POST', body: { from: 'Work', to: null } },
      { url: '/api/threads', method: 'POST', body: {} },
      { url: '/api/threads', method: 'POST', body: { reuseEmpty: true } },
      { url: '/api/threads', method: 'POST', body: { title: 'Fix login', reuseEmpty: true } },
    ]);
    const del = fakeFetch(204);
    await expect(del.api.deleteThread('th1')).resolves.toBeUndefined();
    await del.api.deleteThread('th1', true);
    expect(del.calls.map(c => [c.method, c.url, c.body])).toEqual([['DELETE', '/api/threads/th1', undefined], ['DELETE', '/api/threads/th1?stop=1', undefined]]);
  });

  it('turns a refused delete into an ApiError with its code', async () => {
    const { api } = fakeFetch(409, { error: { code: 'conflict', message: 'the thread has 1 running task' } });
    await expect(api.deleteThread('th1')).rejects.toEqual(new ApiError(409, 'conflict', 'the thread has 1 running task'));
  });

  it('sets a task\'s model and effort, renames it, pings and reads the stats', async () => {
    const { calls, api } = fakeFetch();
    await api.setTaskModel('k1', 'sonnet');
    await api.setTaskModel('k1', null);
    await api.setTaskEffort('k1', 'xhigh');
    await api.patchTask('k1', { title: 'New name' });
    await api.ping();
    await api.stats();
    expect(calls).toEqual([
      { url: '/api/tasks/k1/model', method: 'POST', body: { model: 'sonnet' } },
      { url: '/api/tasks/k1/model', method: 'POST', body: { model: null } },
      { url: '/api/tasks/k1/effort', method: 'POST', body: { effort: 'xhigh' } },
      { url: '/api/tasks/k1', method: 'PATCH', body: { title: 'New name' } },
      { url: '/api/ping', method: 'GET', body: undefined },
      { url: '/api/stats', method: 'GET', body: undefined },
    ]);
  });

  it('resumes a task, and forks its session into its own thread', async () => {
    const { calls, api } = fakeFetch();
    await api.resumeTask('k1');
    await api.forkSession('s1', { machine: 'pc', project: 'demo', threadId: 'th1' });
    expect(calls).toEqual([
      { url: '/api/tasks/k1/resume', method: 'POST', body: {} },
      { url: '/api/sessions/s1/continue', method: 'POST', body: { machine: 'pc', project: 'demo', threadId: 'th1', fork: true } },
    ]);
  });

  it('sends a message with a project only when one is given', async () => {
    const { calls, api } = fakeFetch();
    await api.postMessage('th1', '@pc hi');
    await api.postMessage('th1', '@pc hi', 'hold', 'plum-line-app');
    expect(calls.map(c => c.body)).toEqual([{ text: '@pc hi', ifOffline: 'refuse' }, { text: '@pc hi', ifOffline: 'hold', project: 'plum-line-app' }]);
  });
});

describe('the plan 8 API methods', () => {
  it('archives, unarchives and deletes threads in bulk, sending stop only when asked', async () => {
    const { calls, api } = fakeFetch(200, { done: ['a'], skipped: [{ id: 'b', reason: 'busy' }] });
    await expect(api.bulkThreads('delete', ['a', 'b'])).resolves.toEqual({ done: ['a'], skipped: [{ id: 'b', reason: 'busy' }] });
    await api.bulkThreads('delete', ['a'], true);
    await api.bulkThreads('archive', ['a']);
    await api.bulkThreads('unarchive', []);
    expect(calls).toEqual([
      { url: '/api/threads/bulk', method: 'POST', body: { action: 'delete', ids: ['a', 'b'] } },
      { url: '/api/threads/bulk', method: 'POST', body: { action: 'delete', ids: ['a'], stop: true } },
      { url: '/api/threads/bulk', method: 'POST', body: { action: 'archive', ids: ['a'] } },
      { url: '/api/threads/bulk', method: 'POST', body: { action: 'unarchive', ids: [] } },
    ]);
  });

  it('reads a task\'s slash commands and a project\'s cached ones', async () => {
    const { calls, api } = fakeFetch(200, { commands: [{ name: 'compact', description: '', argumentHint: '' }], source: 'cache' });
    await expect(api.taskCommands('k1')).resolves.toEqual({ commands: [{ name: 'compact', description: '', argumentHint: '' }], source: 'cache' });
    await api.projectCommands('pc', 'plum-line-app');
    expect(calls.map(c => [c.method, c.url])).toEqual([['GET', '/api/tasks/k1/commands'], ['GET', '/api/commands?machine=pc&project=plum-line-app']]);
  });
});

/** An XMLHttpRequest stand-in: records the request, then answers with the given status and body on send ('hang': never). */
function fakeXhr(answer: { status: number; body: string } | 'offline' | 'hang', progress: Array<[number, number]> = []) {
  const sent: Array<{ method: string; url: string; headers: Record<string, string>; body: unknown }> = [];
  const xhrs: XhrLike[] = [];
  const newXhr = (): XhrLike => {
    const req = { method: '', url: '', headers: {} as Record<string, string> };
    const x: XhrLike = {
      status: 0, responseText: '', onload: null, onerror: null, onabort: null, ontimeout: null, upload: { onprogress: null },
      open: ((method: string, url: string) => { req.method = method; req.url = url; }) as XhrLike['open'],
      setRequestHeader: (k: string, v: string) => { req.headers[k] = v; },
      abort: () => { x.onabort?.call(x as never, {} as ProgressEvent); },
      send: (body?: unknown) => {
        sent.push({ ...req, body });
        for (const [loaded, total] of progress) x.upload.onprogress?.call(x as never, { lengthComputable: true, loaded, total } as ProgressEvent);
        if (answer === 'hang') return;
        if (answer === 'offline') { x.onerror?.call(x as never, {} as ProgressEvent); return; }
        Object.assign(x, { status: answer.status, responseText: answer.body });
        x.onload?.call(x as never, {} as ProgressEvent);
      },
    };
    xhrs.push(x);
    return x;
  };
  /** Reports upload progress on the latest request. */
  const progressNow = (loaded: number, total: number) =>
    xhrs[xhrs.length - 1].upload.onprogress?.call(xhrs[xhrs.length - 1] as never, { lengthComputable: true, loaded, total } as ProgressEvent);
  return { sent, progressNow, api: createApi(async () => new Response('{}'), newXhr) };
}

describe('the plan 9 API methods', () => {
  it('sends attachments with a thread or task message only when there are some', async () => {
    const { calls, api } = fakeFetch();
    await api.postMessage('th1', '', 'refuse', undefined, ['up_aaaaaaaaaaaaaaaa']);
    await api.postMessage('th1', '@pc', 'refuse', 'demo', ['up_aaaaaaaaaaaaaaaa']);
    await api.postMessage('th1', 'hi', 'refuse', undefined, []);
    await api.messageTask('k1', 'look', ['up_aaaaaaaaaaaaaaaa', 'up_bbbbbbbbbbbbbbbb']);
    await api.messageTask('k1', 'plain');
    expect(calls.map(c => c.body)).toEqual([
      { text: '', ifOffline: 'refuse', attachments: ['up_aaaaaaaaaaaaaaaa'] },
      { text: '@pc', ifOffline: 'refuse', project: 'demo', attachments: ['up_aaaaaaaaaaaaaaaa'] },
      { text: 'hi', ifOffline: 'refuse' },
      { text: 'look', attachments: ['up_aaaaaaaaaaaaaaaa', 'up_bbbbbbbbbbbbbbbb'] },
      { text: 'plain' },
    ]);
  });

  it('uploads a file with its type and name, reporting progress', async () => {
    const info = { id: 'up_aaaaaaaaaaaaaaaa', name: 'a b.png', mime: 'image/png', size: 4, kind: 'inline' };
    const { sent, api } = fakeXhr({ status: 201, body: JSON.stringify(info) }, [[1, 4], [4, 4]]);
    const file = new Blob(['abcd'], { type: 'image/png' });
    const seen: number[] = [];
    await expect(api.upload('th1', file, 'a b.png', p => seen.push(p))).resolves.toEqual(info);
    expect(sent).toEqual([{ method: 'POST', url: '/api/uploads?thread=th1&name=a+b.png', headers: { 'content-type': 'image/png', 'x-switchboard-client': 'web' }, body: file }]);
    expect(seen).toEqual([0.25, 1]);
    await api.upload('th1', new Blob(['x']), 'x', () => {});
    expect(sent[1].headers).toEqual({ 'content-type': 'application/octet-stream', 'x-switchboard-client': 'web' });
  });

  it('rejects a refused upload with the coordinator\'s reason, and a lost connection', async () => {
    const big = fakeXhr({ status: 413, body: JSON.stringify({ error: { code: 'too_large', message: 'the file is over 200 MB' } }) });
    await expect(big.api.upload('th1', new Blob(['x']), 'x', () => {})).rejects.toEqual(new ApiError(413, 'too_large', 'the file is over 200 MB'));
    const proxy = fakeXhr({ status: 502, body: '<html>Bad gateway</html>' });
    await expect(proxy.api.upload('th1', new Blob(['x']), 'x', () => {})).rejects.toEqual(new ApiError(502, 'error', 'Upload failed (HTTP 502)'));
    const off = fakeXhr('offline');
    await expect(off.api.upload('th1', new Blob(['x']), 'x', () => {})).rejects.toEqual(new ApiError(0, 'offline', 'Upload failed: no connection'));
  });

  afterEach(() => { vi.useRealTimers(); });

  it('cancels an upload when its signal aborts, before or during it', async () => {
    const { sent, api } = fakeXhr('hang');
    const ctl = new AbortController();
    const up = api.upload('th1', new Blob(['x']), 'x', () => {}, { signal: ctl.signal });
    ctl.abort();
    await expect(up).rejects.toEqual(new ApiError(0, 'aborted', 'Upload cancelled'));
    await expect(api.upload('th1', new Blob(['x']), 'x', () => {}, { signal: ctl.signal })).rejects.toMatchObject({ code: 'aborted' });
    expect(sent).toHaveLength(1);
  });

  it('gives up an upload with no progress for the stall time, but not one that keeps moving', async () => {
    vi.useFakeTimers();
    const { api, progressNow } = fakeXhr('hang');
    let result: unknown = null;
    api.upload('th1', new Blob(['x']), 'x', () => {}, { stallMs: 60_000 }).catch((e: unknown) => { result = e; });
    // Progress every 50 s keeps it going, well past 60 s in all.
    for (let i = 1; i <= 3; i++) { await vi.advanceTimersByTimeAsync(50_000); progressNow(i, 10); }
    expect(result).toBeNull();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(result).toEqual(new ApiError(0, 'stalled', 'Upload stalled: no progress for 60 s'));
  });
});
