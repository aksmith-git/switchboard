import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  LINK_MAX_PAYLOAD, PROTOCOL_VERSION, RunnerRequest,
  type ErrorCode, type ExitEvent, type HealthInfo, type RunnerMessage, type SessionEvent,
} from '@switchboard/protocol';
import type { AccountService } from './account.ts';
import { tokenMatches, type CallerCheck } from './auth.ts';
import { RunnerError } from './errors.ts';
import type { ProcManager } from './procManager.ts';
import type { SessionStore } from './sessions.ts';
import { ShareError, type ShareRegistry } from './shares.ts';
import { safeName, writeUpload } from './uploads.ts';

export interface RunnerServerDeps {
  machine: string;
  token: string;
  runnerVersion: string;
  procs: ProcManager;
  callers: CallerCheck;
  sessions: SessionStore;
  health: () => Promise<HealthInfo>;
  /** A project's folder by name (ProjectCatalog.resolve / resolveProject); throws RunnerError unknown_project. */
  resolveProject: (name: string) => string;
  /** What this runner can do beyond the base protocol, told to the coordinator in the hello (default ['uploads', 'title', 'task-mcp']). */
  features?: string[];
  /** Files tasks share (POST /shares, GET /shares/<id>); absent: the runner does not list the share-files feature. */
  shares?: ShareRegistry;
  /** Which Claude account this machine uses, and signing it in and out ('account' op); absent: the runner does not list the account feature. */
  account?: AccountService;
  /** Opens an address in this machine's default browser (the openUrl op, urlOpener); absent: the runner does not list the open-url feature. */
  openUrl?: (url: string) => Promise<unknown>;
  /** The runner can start GPT tasks (the codex driver): it lists the 'agents' feature, so spawns may carry agent. */
  agents?: boolean;
}

export interface RunnerServer {
  server: Server;
  close(): Promise<void>;
}

/** GET /health, PUT /uploads and WebSocket /v1, all behind the bearer token and the Tailscale caller check. */
export function createRunnerServer(deps: RunnerServerDeps): RunnerServer {
  const features = deps.features ?? ['uploads', 'title', 'task-mcp', 'import-sessions', ...(deps.shares ? ['share-files'] : []), ...(deps.account ? ['account'] : []), ...(deps.openUrl ? ['open-url'] : []), ...(deps.agents ? ['agents'] : [])];
  // Room for a message's inline attachments (base64 in a send's line): see LINK_MAX_PAYLOAD in the protocol.
  const wss = new WebSocketServer({ noServer: true, maxPayload: LINK_MAX_PAYLOAD });

  async function denied(req: IncomingMessage): Promise<401 | 403 | null> {
    if (!tokenMatches(req.headers.authorization, deps.token)) return 401;
    if (!(await deps.callers.isAllowed(req.socket.remoteAddress ?? ''))) return 403;
    return null;
  }

  async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://runner');
    const route = `${req.method} ${url.pathname}`;
    const shareId = /^GET \/shares\/(rs_[0-9a-f]{32})$/.exec(route)?.[1];
    if (route !== 'GET /health' && route !== 'PUT /uploads' && route !== 'POST /shares' && !shareId) { res.writeHead(404).end(); return; }
    const status = await denied(req);
    if (status) { req.resume(); res.writeHead(status).end(); return; }
    if (route === 'PUT /uploads') { await handleUpload(url, req, res); return; }
    if (route === 'POST /shares' || shareId) { req.resume(); handleShare(url, res, shareId); return; }
    try {
      const body = JSON.stringify(await deps.health());
      res.writeHead(200, { 'content-type': 'application/json' }).end(body);
    } catch {
      res.writeHead(500).end();
    }
  }

  async function handleUpload(url: URL, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = (code: number, body: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const project = url.searchParams.get('project') ?? '';
    const name = safeName(url.searchParams.get('name') ?? '');
    if (!project || !name) { req.resume(); reply(400, { error: 'project and a safe file name are needed' }); return; }
    let dir: string;
    try { dir = deps.resolveProject(project); } catch (e) { req.resume(); reply(404, { error: (e as Error).message }); return; }
    try {
      reply(200, await writeUpload(dir, name, req));
    } catch (e) {
      reply(500, { error: `could not save the file: ${(e as Error).message}` });
    }
  }

  function handleShare(url: URL, res: ServerResponse, id: string | undefined): void {
    const reply = (code: number, body: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (!deps.shares) { reply(404, { error: 'this runner does not share files' }); return; }
    const project = url.searchParams.get('project') ?? '';
    try {
      if (!id) { reply(200, deps.shares.register(project, url.searchParams.get('path') ?? '')); return; }
      const { stream, size } = deps.shares.read(id, project);
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': size });
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch (e) {
      if (e instanceof ShareError) reply(e.status, { error: e.message });
      else reply(404, { error: (e as Error).message });
    }
  }

  const server = createServer((req, res) => { void handleHttp(req, res); });
  // No whole-request limit: a 200 MB upload over a slow relay takes longer than Node's default 300 s.
  server.requestTimeout = 0;

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    void (async () => {
      if (req.url !== '/v1') { socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); return; }
      const status = await denied(req);
      if (status) {
        socket.end(`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : 'Forbidden'}\r\nConnection: close\r\n\r\n`);
        return;
      }
      wss.handleUpgrade(req, socket, head, ws => handleConnection(ws));
    })();
  });

  function handleConnection(ws: WebSocket): void {
    let ready = false;
    const subscriptions = new Map<string, () => void>();
    const send = (m: RunnerMessage) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };
    const fail = (id: string, code: ErrorCode, message: string) => send({ t: 'reply', id, ok: false, error: { code, message } });
    const onExit = (e: ExitEvent) => send(e);
    const onSession = (e: SessionEvent) => send(e);

    ws.on('close', () => {
      deps.procs.off('exit', onExit);
      deps.procs.off('session', onSession);
      for (const unsubscribe of subscriptions.values()) unsubscribe();
      subscriptions.clear();
    });

    ws.on('message', raw => {
      let msg: unknown;
      try { msg = JSON.parse(raw.toString()); } catch { fail('?', 'bad_request', 'message is not JSON'); return; }
      const maybeId = (msg as { id?: unknown } | null)?.id;
      const id = typeof maybeId === 'string' ? maybeId : '?';
      const parsed = RunnerRequest.safeParse(msg);
      if (!parsed.success) {
        fail(id, 'bad_request', parsed.error.issues.map(i => `${i.path.join('.') || '(message)'}: ${i.message}`).join('; '));
        return;
      }
      const r = parsed.data;
      if (!ready) {
        if (r.op !== 'hello') { fail(r.id, 'not_hello', 'send hello first'); ws.close(4000, 'hello first'); return; }
        if (r.protocolVersion !== PROTOCOL_VERSION) {
          fail(r.id, 'version_mismatch', `this runner speaks protocol ${PROTOCOL_VERSION}`);
          ws.close(4001, 'protocol version mismatch');
          return;
        }
        ready = true;
        deps.procs.on('exit', onExit);
        deps.procs.on('session', onSession);
        send({ t: 'reply', id: r.id, ok: true, result: { protocolVersion: PROTOCOL_VERSION, runnerVersion: deps.runnerVersion, machine: deps.machine, features } });
        return;
      }
      dispatch(r).then(
        result => send({ t: 'reply', id: r.id, ok: true, result }),
        (e: unknown) => {
          if (e instanceof RunnerError) fail(r.id, e.code, e.message);
          else fail(r.id, 'internal', e instanceof Error ? e.message : String(e));
        },
      );
    });

    async function dispatch(r: RunnerRequest): Promise<unknown> {
      switch (r.op) {
        case 'hello':
          return { protocolVersion: PROTOCOL_VERSION, runnerVersion: deps.runnerVersion, machine: deps.machine, features };
        case 'spawn': {
          const { id: _id, op: _op, ...input } = r;
          return deps.procs.spawn(input);
        }
        case 'send':
          deps.procs.send(r.procId, r.line);
          return {};
        case 'attach': {
          // Synchronous from here to the return: the replay and the subscription cannot miss a line.
          subscriptions.get(r.procId)?.();
          const a = deps.procs.attach(r.procId, r.fromSeq, (seq, line) => send({ t: 'out', procId: r.procId, seq, line }));
          for (const x of a.replay) send({ t: 'out', procId: r.procId, seq: x.seq, line: x.line });
          subscriptions.set(r.procId, a.unsubscribe);
          if (a.exited) send(a.exited);
          return { lastSeq: a.lastSeq, state: a.state };
        }
        case 'kill':
          await deps.procs.kill(r.procId, r.graceMs);
          return {};
        case 'list':
          return deps.procs.list();
        case 'listSessions':
          return deps.sessions.list(r.project, { ...(r.agents ? { agents: r.agents } : {}), ...(r.limit ? { limit: r.limit } : {}) });
        case 'readSession':
          return deps.sessions.read(r.project, r.sessionId, r.limit ?? 50, r.agent);
        case 'title':
          return deps.procs.title(r.text, r.model);
        case 'openUrl':
          if (!deps.openUrl) throw new RunnerError('bad_request', 'this runner does not open addresses');
          return deps.openUrl(r.url);
        case 'account': {
          const account = deps.account;
          if (!account) throw new RunnerError('bad_request', 'this runner does not manage the Claude account');
          switch (r.action) {
            case 'status': return account.status();
            case 'login_start': return account.loginStart({ email: r.email, sso: r.sso });
            case 'login_code':
              if (!r.code) throw new RunnerError('bad_request', 'login_code needs the code');
              return account.loginCode(r.code);
            case 'login_cancel': account.loginCancel(); return {};
            case 'logout': return account.logout();
          }
        }
      }
    }
  }

  return {
    server,
    close: () => new Promise<void>(resolve => {
      for (const client of wss.clients) client.terminate();
      wss.close();
      server.close(() => resolve());
    }),
  };
}
