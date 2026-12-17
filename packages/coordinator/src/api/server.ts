import { Readable } from 'node:stream';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { ZodError, z } from 'zod';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { CLIENT_HEADER, WEB_CLIENT, type LiveMessage } from '@switchboard/protocol';
import {
  BulkThreadsBody, ClientPresence, CommandsQuery, ContinueSessionBody, CreateTaskBody, CreateThreadBody, DecisionBody, DeleteTaskQuery, DeleteThreadQuery, EventsQuery, ModeBody, PatchTaskBody,
  AccountCodeBody, AccountLoginBody, OpenUrlBody, GroupNameBody, GroupOrderBody, PatchThreadBody, PushSubscribeBody, PushUnsubscribeBody, RenameGroupBody, ResumeBody, RetryBlockedBody, SessionPreviewQuery, ThreadOrderBody, ImportSessionsQuery, ImportSessionsBody,
  SessionsQuery, SettingsBody, TaskEffortBody, TaskMessageBody, TaskModelBody, ThreadMessageBody, UploadId,
} from '@switchboard/protocol';
import type { Coordinator } from '../coordinator.ts';
import { ApiError } from '../errors.ts';
import { readSettings, writeSettings } from '../push.ts';
import type { Settings } from '@switchboard/protocol';
import { coordinatorStats } from '../stats.ts';
import { taskStream, threadStream } from '../store/store.ts';
import { shareHeaders } from '../shares/mime.ts';
import { showsInline } from '../uploads/message.ts';
import { checkLocal, checkLogin, LOGIN_HEADER } from './auth.ts';
import { clientIp } from '../machines/openUrl.ts';

export interface ApiOptions {
  allowedLogins: string[];
  /** 'local': only a browser on this computer, no Tailscale login (auth.ts checkLocal); default 'tailnet'. */
  access?: 'tailnet' | 'local';
  /** The VAPID public key the web app subscribes with; null when push is not set up. */
  vapidPublicKey: string | null;
  /** How often /ws pings each client; a client that misses one ping is dropped. */
  wsPingMs?: number;
  /** The web app's build (packages/web/dist); null serves no page. */
  webDir?: string | null;
  log?: (message: string) => void;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** GET /api/tasks answers at most this many tasks, newest first. */
export const MAX_TASKS = 1000;
const ApprovalsQuery = z.strictObject({ state: z.enum(['pending', 'allowed', 'denied', 'cancelled']).optional() });

function idParam(req: FastifyRequest): string {
  const { id } = req.params as { id: string };
  if (!UUID.test(id)) throw new ApiError(404, 'not_found', 'not found');
  return id;
}

function uploadIdParam(req: FastifyRequest): string {
  const { id } = req.params as { id: string };
  if (!UploadId.safeParse(id).success) throw new ApiError(404, 'not_found', 'there is no such upload');
  return id;
}

const UploadQuery = z.strictObject({ thread: z.string().min(1), name: z.string().min(1).max(200) });
/** GET /api/uploads/:id?download=1: the file as an attachment (the viewer's Download), whatever its type. */
const FileQuery = z.strictObject({ download: z.literal('1').optional() });

/** A file name for Content-Disposition's filename* (RFC 5987): encodeURIComponent leaves ' ( ) * as they are. */
const dispositionName = (name: string) =>
  encodeURIComponent(name).replace(/['()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);

const errorBody = (code: string, message: string) => ({ error: { code, message } });

/**
 * Who is calling: the web app (and the installed app, the same page) sends CLIENT_HEADER; anything else that gets past
 * the login check, such as a script on the hub calling 127.0.0.1, is a script. Threads and tasks a script makes are
 * labelled so (docs/notes/api.md, "Scripts"). A label only, not a boundary: any caller can send the header.
 */
export function requester(req: Pick<FastifyRequest, 'headers'>): 'user' | 'script' {
  const h = req.headers[CLIENT_HEADER];
  return (Array.isArray(h) ? h[0] : h)?.trim().toLowerCase() === WEB_CLIENT ? 'user' : 'script';
}

/** The client API (docs/notes/api.md). Every route needs an allowed `tailscale serve` login. */
export async function buildApi(c: Coordinator, o: ApiOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 1024 * 1024 });
  const log = o.log ?? (() => {});
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

  app.addHook('onRequest', async req => {
    // Router and task sessions call /mcp and /mcp/task with their own token; every other route needs an allowed tailnet
    // login.
    const path = req.url.split('?')[0];
    if (path === '/mcp' || path === '/mcp/task') return;
    if (o.access === 'local') checkLocal(req);
    else checkLogin(req.headers[LOGIN_HEADER], o.allowedLogins);
  });

  app.setErrorHandler((err: Error, _req, reply) => {
    if (err instanceof ApiError) return reply.code(err.status).send(errorBody(err.code, err.message));
    if (err instanceof ZodError) {
      return reply.code(400).send(errorBody('bad_request', err.issues.map(i => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ')));
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      return reply.code(status).send(errorBody(status === 404 ? 'not_found' : 'bad_request', err.message));
    }
    log(`API error: ${err.message}`);
    return reply.code(500).send(errorBody('internal', 'something went wrong in the coordinator'));
  });
  // The web app: hashed assets are cached for good, the page and the service worker never (so a new build shows at once).
  // Any other GET that asks for HTML is an app route (/threads/…, /tasks/…, /usage) and gets the page.
  const webDir = o.webDir ?? null;
  if (webDir) {
    await app.register(fastifyStatic, {
      root: webDir,
      cacheControl: false,
      setHeaders: (res, path) => {
        res.setHeader('cache-control', /[\\/]assets[\\/]/.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }
  const isAppRoute = (req: FastifyRequest) => req.method === 'GET' && !/^\/(api|ws|mcp)(\/|\?|$)/.test(req.url)
    && (req.headers.accept ?? '').includes('text/html');
  app.setNotFoundHandler((req, reply) => {
    if (webDir && isAppRoute(req)) return reply.header('cache-control', 'no-cache').sendFile('index.html');
    return reply.code(404).send(errorBody('not_found', 'not found'));
  });

  const page = (stream: string, query: unknown) => {
    const q = EventsQuery.parse(query);
    return { events: c.store.readEvents(stream, q.after, q.limit), lastSeq: c.store.lastSeq(stream) };
  };
  const needThread = (id: string) => {
    const thread = c.store.getThread(id);
    if (!thread) throw new ApiError(404, 'not_found', 'there is no such thread');
    return thread;
  };

  // ---- machines ----
  app.get('/api/machines', async () => c.machines.list());
  // The Claude account each machine's runner uses: sign it in again (the sign-in address, then the code the page shows) or out.
  const account = (req: FastifyRequest) => c.accounts.forMachine(String((req.params as { name: string }).name));
  app.post('/api/machines/:name/account/login', async req => account(req).loginStart(AccountLoginBody.parse(req.body ?? {})));
  app.post('/api/machines/:name/account/code', async req => account(req).loginCode(AccountCodeBody.parse(req.body).code));
  app.post('/api/machines/:name/account/cancel', async req => account(req).cancel());
  app.post('/api/machines/:name/account/logout', async req => account(req).logout());
  // The PC app's links: opened by the runner on the machine this browser is on (machines/openUrl.ts).
  app.post('/api/open-url', async req =>
    c.urlOpener.open(clientIp(req.headers['x-forwarded-for'], req.socket.remoteAddress), OpenUrlBody.parse(req.body).url));
  app.get('/api/projects', async () => c.machines.projects());

  // ---- threads ----
  app.get('/api/threads', async () => c.store.listThreads());
  app.post('/api/threads', async (req, reply) => {
    const body = CreateThreadBody.parse(req.body ?? {});
    const { thread, created } = c.threads.create(body.title, body.reuseEmpty === true, requester(req));
    return reply.code(created ? 201 : 200).send(thread);
  });
  app.get('/api/threads/:id', async req => {
    const thread = needThread(idParam(req));
    return { thread, tasks: c.store.listTasks({ threadId: thread.id }).map(t => c.tasks.withSubagents(c.store.taskInfo(t))) };
  });
  app.patch('/api/threads/:id', async req => {
    const threadId = idParam(req);
    const body = PatchThreadBody.parse(req.body);
    if (body.startedBy && requester(req) !== 'user') throw new ApiError(403, 'forbidden', 'only the Switchboard app can keep a thread a script started');
    return c.threads.patch(threadId, body);
  });
  app.delete('/api/threads/:id', async (req, reply) => {
    const threadId = idParam(req);
    await c.threads.delete(threadId, DeleteThreadQuery.parse(req.query).stop === '1');
    return reply.code(204).send();
  });
  app.post('/api/threads/bulk', async req => {
    const body = BulkThreadsBody.parse(req.body);
    return c.threads.bulk(body.action, body.ids, body.stop === true);
  });
  app.post('/api/thread-groups/rename', async req => {
    const body = RenameGroupBody.parse(req.body);
    return c.threads.renameGroup(body.from, body.to);
  });
  app.get('/api/thread-groups', async () => c.threads.groups());
  app.post('/api/thread-groups/create', async req => c.threads.createGroup(GroupNameBody.parse(req.body).name));
  app.post('/api/thread-groups/delete', async req => c.threads.deleteGroup(GroupNameBody.parse(req.body).name));
  app.post('/api/thread-groups/order', async req => c.threads.orderGroups(GroupOrderBody.parse(req.body).names));
  app.post('/api/threads/order', async req => c.threads.orderThreads(ThreadOrderBody.parse(req.body).ids));
  app.get('/api/threads/:id/events', async req => page(threadStream(needThread(idParam(req)).id), req.query));
  app.post('/api/threads/:id/tasks', async (req, reply) => {
    const threadId = idParam(req);
    const { attachments, ...body } = CreateTaskBody.parse(req.body);
    return reply.code(201).send(await c.tasks.create({ ...body, uploadIds: attachments, threadId, source: requester(req) }));
  });

  app.post('/api/threads/:id/messages', async req => {
    const threadId = idParam(req);
    const body = ThreadMessageBody.parse(req.body);
    return c.threads.post(threadId, body.text, body.ifOffline, body.project, body.attachments ?? [], requester(req), body.agent);
  });

  // ---- uploads ----
  // Its own scope: the raw stream parser (no body limit; the service stops at its own maximum) leaves the JSON routes
  // alone. The login hook is the root's, so it runs here too.
  await app.register(async scope => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (_req, payload, done) => done(null, payload));
    scope.post('/api/uploads', async (req, reply) => {
      const q = UploadQuery.parse(req.query);
      const mime = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() || 'application/octet-stream';
      const info = await c.attachments.upload(needThread(q.thread).id, q.name, mime, req.body as Readable);
      return reply.code(201).send(info);
    });
  });
  app.get('/api/uploads/:id', async (req, reply) => {
    const id = uploadIdParam(req);
    const q = FileQuery.parse(req.query);
    const u = c.store.getUpload(id);
    if (!u) throw new ApiError(404, 'not_found', 'there is no such upload');
    return reply.header('content-type', u.mime).header('content-length', u.size)
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', `${showsInline(u.mime) && !q.download ? 'inline' : 'attachment'}; filename*=UTF-8''${dispositionName(u.name)}`)
      .send(c.attachments.stream(u.id));
  });
  // ---- files a task shared: streamed from the machine that holds them, never stored here ----
  const sharedFile = (req: FastifyRequest) => {
    const { id } = req.params as { id: string };
    if (!/^sf_[A-Za-z0-9_-]{32}$/.test(id)) throw new ApiError(404, 'not_found', 'this shared file does not exist or its link has expired');
    const download = FileQuery.parse(req.query).download === '1';
    const row = c.shares.find(id);
    return { row, headers: (size: number | null) => shareHeaders(row.name, row.mime, size, download) };
  };
  // HEAD (the viewer's name, type and size) answers the headers alone, without asking the runner for the file.
  app.head('/api/files/:id', async (req, reply) => {
    const { row, headers } = sharedFile(req);
    return reply.headers(headers(row.size)).send();
  });
  app.get('/api/files/:id', async (req, reply) => {
    const { row, headers } = sharedFile(req);
    const ctl = new AbortController();
    req.raw.on('close', () => ctl.abort());
    const res = await c.shares.open(row, ctl.signal);
    const length = Number(res.headers.get('content-length'));
    return reply.headers(headers(Number.isFinite(length) && res.headers.has('content-length') ? length : null))
      .send(Readable.fromWeb(res.body as import('node:stream/web').ReadableStream));
  });
  app.post('/api/threads/:id/router/stop', async req => c.routers.stop(needThread(idParam(req)).id));

  // ---- existing sessions ----
  app.get('/api/sessions', async req => {
    const q = SessionsQuery.parse(req.query);
    return c.sessions.list(q.machine, q.project);
  });
  app.get('/api/sessions/:id', async req => {
    const sessionId = idParam(req);
    const q = SessionPreviewQuery.parse(req.query);
    return c.sessions.preview(q.machine, q.project, sessionId, q.limit, q.agent);
  });
  // The Import screen: Claude Code and Codex sessions, then import some as resting tasks (nothing runs until a message).
  app.get('/api/import/sessions', async req => {
    const q = ImportSessionsQuery.parse(req.query);
    return c.sessions.list(q.machine, q.project, { agents: ['claude', 'codex'], limit: q.limit });
  });
  app.post('/api/import', async (req, reply) => {
    const body = ImportSessionsBody.parse(req.body);
    return reply.code(201).send(await c.sessions.import({ ...body, source: requester(req) }));
  });
  app.post('/api/sessions/:id/continue', async (req, reply) => {
    const sessionId = idParam(req);
    const body = ContinueSessionBody.parse(req.body);
    return reply.code(201).send(await c.sessions.continue({ ...body, sessionId, source: requester(req) }));
  });

  // ---- tasks ----
  app.get('/api/tasks', async () => c.store.recentTasks(MAX_TASKS).map(t => c.tasks.withSubagents(c.store.taskInfo(t))));
  app.get('/api/tasks/:id', async req => c.tasks.info(idParam(req)));
  app.get('/api/tasks/:id/events', async req => {
    const taskId = idParam(req);
    c.tasks.info(taskId);
    return page(taskStream(taskId), req.query);
  });
  app.post('/api/tasks/:id/messages', async req => {
    const taskId = idParam(req);
    c.tasks.info(taskId);
    const body = TaskMessageBody.parse(req.body);
    return c.tasks.message(taskId, body.text, requester(req), body.attachments ?? []);
  });
  app.post('/api/tasks/:id/stop', async req => c.tasks.stop(idParam(req), requester(req)));
  app.post('/api/tasks/:id/mode', async req => {
    const taskId = idParam(req);
    return c.tasks.setMode(taskId, ModeBody.parse(req.body).mode, requester(req));
  });
  app.post('/api/tasks/:id/model', async req => {
    const taskId = idParam(req);
    return c.tasks.setModel(taskId, TaskModelBody.parse(req.body).model, requester(req));
  });
  app.post('/api/tasks/:id/effort', async req => {
    const taskId = idParam(req);
    return c.tasks.setEffort(taskId, TaskEffortBody.parse(req.body).effort, requester(req));
  });
  app.patch('/api/tasks/:id', async req => {
    const taskId = idParam(req);
    return c.tasks.rename(taskId, PatchTaskBody.parse(req.body).title);
  });
  app.post('/api/tasks/:id/resume', async req => {
    const taskId = idParam(req);
    return c.tasks.resume(taskId, ResumeBody.parse(req.body ?? {}).prompt, requester(req));
  });
  app.delete('/api/tasks/:id', async (req, reply) => {
    const taskId = idParam(req);
    await c.tasks.delete(taskId, DeleteTaskQuery.parse(req.query).stop === '1');
    return reply.code(204).send();
  });
  app.post('/api/tasks/:id/retry-blocked', async req => {
    const taskId = idParam(req);
    return c.tasks.retryBlocked(taskId, RetryBlockedBody.parse(req.body).seq);
  });

  // ---- slash commands ----
  app.get('/api/tasks/:id/commands', async req => c.commands.forTask(idParam(req)));
  app.get('/api/commands', async req => {
    const q = CommandsQuery.parse(req.query);
    return c.commands.forProject(q.machine, q.project);
  });

  // ---- approvals ----
  app.get('/api/approvals', async req => {
    const q = ApprovalsQuery.parse(req.query);
    return c.store.listApprovals({ state: q.state }).map(a => c.tasks.approvals.info(a));
  });
  app.post('/api/approvals/:id', async req => {
    const approvalId = idParam(req);
    return c.tasks.decide(approvalId, DecisionBody.parse(req.body), requester(req));
  });

  // ---- status bar ----
  app.get('/api/ping', async () => ({ serverTime: new Date().toISOString() }));
  app.get('/api/stats', async () => coordinatorStats(c.store));

  // ---- usage, settings, push ----
  app.get('/api/usage', async () => c.usage.current());
  app.get('/api/settings', async () => readSettings(c.store));
  app.put('/api/settings', async req => {
    const body = SettingsBody.parse(req.body);
    if (body.routerMachine && !c.machines.names().includes(body.routerMachine)) throw new ApiError(400, 'unknown_machine', `there is no machine called "${body.routerMachine}"`);
    const { machineDefaults, ...rest } = body;
    const patch: Partial<Settings> = rest;
    if (machineDefaults) {
      const unknown = Object.keys(machineDefaults).find(m => !c.machines.names().includes(m));
      if (unknown) throw new ApiError(400, 'unknown_machine', `there is no machine called "${unknown}"`);
      const merged = { ...readSettings(c.store).machineDefaults, ...machineDefaults };
      for (const [m, d] of Object.entries(merged)) if (!d.model && !d.effort) delete merged[m];
      patch.machineDefaults = merged;
    }
    const saved = writeSettings(c.store, patch);
    if (patch.updateCheck) void c.updates.checkIfDue();
    return saved;
  });
  app.get('/api/update', async () => c.updates.info(c.machines.list()));
  app.get('/api/push/key', async () => ({ publicKey: o.vapidPublicKey }));
  app.post('/api/push/subscribe', async (req, reply) => {
    const sub = PushSubscribeBody.parse(req.body);
    c.store.savePushSubscription(sub.endpoint, sub.keys);
    return reply.code(204).send();
  });
  app.post('/api/push/unsubscribe', async (req, reply) => {
    c.store.deletePushSubscription(PushUnsubscribeBody.parse(req.body).endpoint);
    return reply.code(204).send();
  });

  // ---- the router's MCP server (Streamable HTTP, JSON answers only) ----
  app.post('/mcp', async (req, reply) => {
    const auth = req.headers.authorization ?? '';
    const threadId = auth.startsWith('Bearer ') ? c.routers.threadForToken(auth.slice('Bearer '.length).trim()) : null;
    if (!threadId) return reply.code(401).send(errorBody('not_signed_in', 'unknown router token'));
    const response = await c.mcp.handle(req.body, { threadId });
    return response === null ? reply.code(202).send() : reply.send(response);
  });
  app.get('/mcp', async (_req, reply) => reply.code(405).header('allow', 'POST').send());
  app.delete('/mcp', async (_req, reply) => reply.code(405).header('allow', 'POST').send());

  // ---- the task MCP server: a task's own Claude renames its task or thread (each process has its own token) ----
  app.post('/mcp/task', async (req, reply) => {
    const auth = req.headers.authorization ?? '';
    const task = auth.startsWith('Bearer ') ? c.tasks.taskForToken(auth.slice('Bearer '.length).trim()) : null;
    if (!task) return reply.code(401).send(errorBody('not_signed_in', 'unknown task token'));
    const response = await c.taskMcp.handle(req.body, { threadId: task.threadId, taskId: task.id });
    return response === null ? reply.code(202).send() : reply.send(response);
  });
  app.get('/mcp/task', async (_req, reply) => reply.code(405).header('allow', 'POST').send());
  app.delete('/mcp/task', async (_req, reply) => reply.code(405).header('allow', 'POST').send());

  // ---- live updates ----
  app.get('/ws', { websocket: true }, socket => {
    const send = (m: LiveMessage): void => {
      if (socket.readyState !== socket.OPEN) return;
      // A client this far behind is better off reconnecting and catching up through the REST event endpoints.
      if (socket.bufferedAmount > 8 * 1024 * 1024) { socket.terminate(); return; }
      socket.send(JSON.stringify(m));
    };
    send({ kind: 'hello', serverTime: new Date().toISOString() });
    c.bus.on('live', send);
    // The client's presence (the user using it), for where pushes go. Anything else it sends is ignored.
    const client = c.presence.connect();
    socket.on('message', raw => {
      let data: unknown;
      try { data = JSON.parse(String(raw)); } catch { return; }
      const presence = ClientPresence.safeParse(data);
      if (presence.success) c.presence.report(client, presence.data);
    });
    let alive = true;
    socket.on('pong', () => { alive = true; });
    const ping = setInterval(() => {
      if (!alive) { socket.terminate(); return; }
      alive = false;
      socket.ping();
    }, o.wsPingMs ?? 30_000);
    socket.on('close', () => {
      clearInterval(ping);
      c.bus.off('live', send);
      c.presence.disconnect(client);
    });
  });

  return app;
}
