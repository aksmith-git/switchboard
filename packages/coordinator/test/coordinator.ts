import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { LiveMessage, TaskEventBody, TaskState, ThreadEventBody } from '@switchboard/protocol';
import { buildApi } from '../src/api/server.ts';
import { createCoordinator, type Coordinator, type CoordinatorOptions } from '../src/coordinator.ts';
import type { PushSender } from '../src/push.ts';
import { taskStream, threadStream } from '../src/store/store.ts';
import { FAST_LINK, RUNNER_TOKEN, waitUntil, type TestRunner } from './runners.ts';

export const TEST_LOGIN = 'user@example.com';

export interface PushRecord { kind: string; title: string; body: string; url: string; tag: string }

export interface TestCoordinator extends Coordinator {
  dbFile: string;
  pushes: PushRecord[];
  live: LiveMessage[];
  /** With api: the REST API and /mcp, listening on 127.0.0.1 (router sessions reach /mcp there). */
  app: FastifyInstance | null;
  apiUrl: string | null;
  /** Closes this coordinator and starts a new one on the same database; the runners and their processes keep going. */
  restart(): Promise<TestCoordinator>;
}

export type TestCoordinatorOptions = Partial<CoordinatorOptions> & { waitOnline?: boolean; api?: boolean; apiPort?: number };

export async function startCoordinator(runners: TestRunner[], opts: TestCoordinatorOptions = {}): Promise<TestCoordinator> {
  const { waitOnline = true, api = false, apiPort = 0, ...rest } = opts;
  const dbFile = rest.dbFile ?? join(mkdtempSync(join(tmpdir(), 'sb-coord-')), 'coordinator.db');
  const pushes: PushRecord[] = [];
  const sender: PushSender = { send: async (_t, payload) => { pushes.push(JSON.parse(payload) as PushRecord); return 'ok'; } };
  const c = createCoordinator({
    machines: Object.fromEntries(runners.map(r => [r.name, { url: r.url, token: RUNNER_TOKEN }])),
    maxTasksPerMachine: 4, idleStopMs: 60_000, heldTaskMs: 60_000, pushSender: sender, link: FAST_LINK,
    healthEveryMs: 60_000, reminderMs: 60_000, initTimeoutMs: 10_000, stopGraceMs: 3000,
    ...rest,
    dbFile,
  });
  c.store.savePushSubscription('https://push.example/device', { p256dh: 'p', auth: 'a' });
  let app: FastifyInstance | null = null;
  let apiUrl: string | null = null;
  let port = apiPort;
  if (api) {
    app = await buildApi(c, { allowedLogins: [TEST_LOGIN], vapidPublicKey: null });
    await app.listen({ host: '127.0.0.1', port });
    port = (app.server.address() as AddressInfo).port;
    apiUrl = `http://127.0.0.1:${port}`;
    c.routers.mcpUrl = `${apiUrl}/mcp`;
    const closeCoordinator = c.close;
    c.close = async () => { await app?.close(); await closeCoordinator(); };
  }
  const live: LiveMessage[] = [];
  c.bus.on('live', m => live.push(m));
  c.start();
  if (waitOnline) await waitUntil(() => runners.every(r => c.machines.isOnline(r.name)));
  return Object.assign(c, {
    dbFile, pushes, live, app, apiUrl,
    restart: async () => { await c.close(); return startCoordinator(runners, { ...opts, dbFile, apiPort: port }); },
  });
}

export const taskEvents = (c: Coordinator, taskId: string): TaskEventBody[] =>
  c.store.readEvents<TaskEventBody>(taskStream(taskId), 0, 1000).map(e => e.body);

export const threadEvents = (c: Coordinator, threadId: string): ThreadEventBody[] =>
  c.store.readEvents<ThreadEventBody>(threadStream(threadId), 0, 1000).map(e => e.body);

export const stateOf = (c: Coordinator, taskId: string): TaskState => c.store.getTask(taskId)!.state;

export function ofType<K extends TaskEventBody['type']>(events: TaskEventBody[], type: K): Array<Extract<TaskEventBody, { type: K }>> {
  return events.filter((e): e is Extract<TaskEventBody, { type: K }> => e.type === type);
}
