import { dirname, join } from 'node:path';
import { PROTOCOL_VERSION } from '@switchboard/protocol';
import { Bus, wireLiveEvents } from './bus.ts';
import { CommandService } from './commands.ts';
import { MachineAccounts } from './machines/accounts.ts';
import { UrlOpener, type OpenUrlDeps } from './machines/openUrl.ts';
import { Machines, type MachinesOptions } from './machines/registry.ts';
import { Presence } from './presence.ts';
import { makeOwner } from './owner.ts';
import { Notifier, readSettings, writeSettings, type PushSender } from './push.ts';
import { McpServer } from './router/mcp.ts';
import { RouterService, type RouterMcpUrl } from './router/service.ts';
import { buildRouterTools, routerInstructions } from './router/tools.ts';
import { SessionService } from './sessions.ts';
import { openDb } from './store/db.ts';
import { Store } from './store/store.ts';
import { SharedFiles } from './shares/service.ts';
import { UploadFiles } from './uploads/files.ts';
import { Attachments } from './uploads/service.ts';
import { TaskService, type TaskMcpUrl } from './tasks/service.ts';
import { buildTaskTools, taskInstructions } from './tasks/tools.ts';
import { ThreadService } from './threads.ts';
import { DEFAULT_TITLE_MODEL, ThreadNamer } from './titles.ts';
import { UpdateChecker, type FetchLike } from './updates.ts';
import { UsageMonitor } from './usage.ts';

export interface CoordinatorOptions {
  dbFile: string;
  /** How Claude is told about the user (coordinator.json owner.name); absent: "the user". */
  ownerName?: string | null;
  machines: Record<string, { url: string; token: string }>;
  maxTasksPerMachine: number;
  idleStopMs: number;
  heldTaskMs: number;
  pushSender: PushSender | null;
  protocolVersion?: number;
  link?: MachinesOptions['link'];
  healthEveryMs?: number;
  reminderMs?: number;
  initTimeoutMs?: number;
  /** How often routers on a fallback machine are checked for going back to the default (default 20 s). */
  routerSweepMs?: number;
  stopGraceMs?: number;
  /** Tasks: how long after a result to wait for the turn of a message still counted (default 3 s). */
  turnSettleMs?: number;
  defaultModel?: string | null;
  maxAutoHandoffs?: number;
  /** How many tasks one task may start (start_task, default 5) and how deep they may nest (default 2). */
  maxChildTasks?: number;
  maxTaskDepth?: number;
  /** Seeds Settings' default router machine, once (after that Settings rules, and this is not read again); null or absent = no default. */
  routerMachine?: string | null;
  routerModel?: string | null;
  /** A file of app names and where they live, put in the router's prompt on each router start; null or absent = none. */
  projectIndexFile?: string | null;
  /** The model that names threads after their first message (default haiku); null = no generated titles. */
  titleModel?: string | null;
  /** The MCP address router sessions are given, one or one per machine (can also be set later on routers.mcpUrl). */
  mcpUrl?: RouterMcpUrl | null;
  /** Where a task on each machine reaches the task MCP server (can also be set later on tasks.mcpUrl); absent: none. */
  taskMcpUrl?: TaskMcpUrl | null;
  version?: string;
  /** How the update check asks GitHub for the latest release (main.ts: fetch); absent: no update check (tests). */
  updateFetch?: FetchLike;
  /** How often idle threads are auto-archived (default hourly; the Settings' autoArchiveDays decides which). */
  autoArchiveEveryMs?: number;
  /** How long deleting a thread or a task waits for a task still starting (default 30 s). */
  deleteWaitMs?: number;
  /** Where uploaded files are kept (default: an uploads folder next to the database). */
  uploadsDir?: string;
  /** The largest upload in bytes (default 200 MB). */
  uploadMaxBytes?: number;
  /** How POST /api/open-url finds the browser's machine (default: tailscale whois, DNS and this machine's interfaces). */
  openUrlDeps?: OpenUrlDeps;
  now?: () => number;
  log?: (message: string) => void;
}

export interface Coordinator {
  store: Store;
  bus: Bus;
  machines: Machines;
  /** Each machine's Claude account: sign it in again or out (POST /api/machines/:name/account/…). */
  accounts: MachineAccounts;
  /** Opens an address in the default browser of the machine the user is browsing from (POST /api/open-url). */
  urlOpener: UrlOpener;
  tasks: TaskService;
  sessions: SessionService;
  routers: RouterService;
  threads: ThreadService;
  /** Names threads after their first message. */
  namer: ThreadNamer;
  attachments: Attachments;
  /** Files tasks share (the share_file tool, GET /api/files/:id). */
  shares: SharedFiles;
  /** Slash command lists: each task's, and the cache per machine and project. */
  commands: CommandService;
  mcp: McpServer;
  /** The task MCP server (/mcp/task): rename_task and rename_thread for a task's own Claude. */
  taskMcp: McpServer;
  usage: UsageMonitor;
  /** The update notice: the latest Switchboard release, checked now and then while Settings' updateCheck is on. */
  updates: UpdateChecker;
  notifier: Notifier;
  /** Which clients the user is using (their /ws presence), for the Notifier. */
  presence: Presence;
  /** Reattaches to live tasks, then connects to the runners. */
  start(): void;
  close(): Promise<void>;
}

export function createCoordinator(o: CoordinatorOptions): Coordinator {
  const log = o.log ?? (() => {});
  const owner = makeOwner(o.ownerName);
  const store = new Store(openDb(o.dbFile));
  // The default router machine lives in Settings from now on; coordinator.json's router.machine only seeds it, once.
  if (!('routerMachine' in (store.getKv<Record<string, unknown>>('settings') ?? {}))) writeSettings(store, { routerMachine: o.routerMachine ?? null });
  const bus = new Bus();
  wireLiveEvents(store, bus);
  const presence = new Presence(o.now);
  const notifier = new Notifier({ store, sender: o.pushSender, presence, log });
  const usage = new UsageMonitor({ store, bus, notifier });
  const machines = new Machines({
    machines: o.machines, protocolVersion: o.protocolVersion ?? PROTOCOL_VERSION, store, bus, notifier,
    link: o.link, healthEveryMs: o.healthEveryMs, slots: o.maxTasksPerMachine,
  });
  const attachments = new Attachments({
    store, files: new UploadFiles(o.uploadsDir ?? join(dirname(o.dbFile), 'uploads')), machines, maxBytes: o.uploadMaxBytes, log,
  });
  const tasks = new TaskService({
    store, bus, machines, notifier, usage, attachments, maxTasksPerMachine: o.maxTasksPerMachine, idleStopMs: o.idleStopMs,
    heldTaskMs: o.heldTaskMs, reminderMs: o.reminderMs, initTimeoutMs: o.initTimeoutMs, stopGraceMs: o.stopGraceMs,
    turnSettleMs: o.turnSettleMs, deleteWaitMs: o.deleteWaitMs, defaultModel: o.defaultModel, mcpUrl: o.taskMcpUrl ?? null, owner, log,
  });
  const shares = new SharedFiles({ store, machines, approve: (taskId, what) => tasks.askToShare(taskId, what), now: o.now });
  const sessions = new SessionService({ store, machines, tasks });
  const routers = new RouterService({
    store, bus, machines, usage, attachments, model: o.routerModel ?? null, projectIndexFile: o.projectIndexFile ?? null, mcpUrl: o.mcpUrl ?? null,
    maxAutoHandoffs: o.maxAutoHandoffs ?? 5, maxTasksPerMachine: o.maxTasksPerMachine, idleStopMs: o.idleStopMs,
    initTimeoutMs: o.initTimeoutMs, stopGraceMs: o.stopGraceMs, sweepMs: o.routerSweepMs, owner, log,
  });
  const namer = new ThreadNamer({
    store, bus, machines, model: o.titleModel === undefined ? DEFAULT_TITLE_MODEL : o.titleModel, preferMachine: () => readSettings(store).routerMachine, log,
  });
  const threads = new ThreadService({ store, bus, machines, tasks, routers, attachments, namer, deleteWaitMs: o.deleteWaitMs, owner, now: o.now });
  const commands = new CommandService(store, machines);
  const mcp = new McpServer(buildRouterTools({ store, machines, tasks, sessions, routers, threads, shares, bus, owner }), { name: 'switchboard', version: o.version ?? '0.0.0' }, routerInstructions(owner));
  const taskMcp = new McpServer(buildTaskTools({
    tasks, threads, shares, store, machines, owner, maxChildTasks: o.maxChildTasks ?? 5, maxTaskDepth: o.maxTaskDepth ?? 2,
  }), { name: 'switchboard', version: o.version ?? '0.0.0' }, taskInstructions(owner));
  const updateFetch = o.updateFetch;
  const updates = new UpdateChecker({
    store, current: o.version ?? '0.0.0', now: o.now,
    fetch: updateFetch ?? (() => Promise.reject(new Error('no update check'))),
    enabled: () => updateFetch !== undefined && readSettings(store).updateCheck,
  });
  let archiveTimer: NodeJS.Timeout | null = null;
  let sweepTimer: NodeJS.Timeout | null = null;
  machines.on('online', name => log(`${name} is online`));
  machines.on('offline', name => log(`${name} is offline`));
  return {
    store, bus, machines, accounts: new MachineAccounts(machines), urlOpener: new UrlOpener(machines, o.machines, o.openUrlDeps), tasks, sessions, routers, threads, namer, attachments, shares, commands, mcp, taskMcp, usage, updates, notifier, presence,
    start() {
      tasks.recover();
      routers.recover();
      machines.start();
      const archive = () => {
        try {
          const ids = threads.autoArchive();
          if (ids.length > 0) log(`auto-archived ${ids.length} idle thread${ids.length === 1 ? '' : 's'}`);
        } catch (e) {
          log(`auto-archive failed: ${(e as Error).message}`);
        }
      };
      archive();
      archiveTimer = setInterval(archive, o.autoArchiveEveryMs ?? 3_600_000);
      archiveTimer.unref();
      const sweep = () => {
        try {
          attachments.sweep((o.now ?? Date.now)());
          shares.sweep();
        } catch (e) {
          log(`upload sweep failed: ${(e as Error).message}`);
        }
      };
      sweep();
      sweepTimer = setInterval(sweep, 3_600_000);
      sweepTimer.unref();
      if (updateFetch) updates.start();
    },
    async close() {
      if (archiveTimer) clearInterval(archiveTimer);
      if (sweepTimer) clearInterval(sweepTimer);
      updates.stop();
      routers.shutdown();
      tasks.shutdown();
      await machines.stop();
      store.db.close();
    },
  };
}
