// Switchboard coordinator: node packages/coordinator/src/main.ts [config path]   (default ~/.switchboard/coordinator.json)
import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildApi } from './api/server.ts';
import { defaultConfigPath, loadCoordinatorConfig, mcpUrlFor, splitHostPort, taskMcpUrlFor, webDirFor } from './config.ts';
import { createCoordinator } from './coordinator.ts';
import { webPushSender } from './push.ts';

const version = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
const configPath = process.argv[2] ?? defaultConfigPath(homedir());
const config = loadCoordinatorConfig(configPath);
const dataDir = config.dataDir ?? join(homedir(), '.switchboard');
mkdirSync(dataDir, { recursive: true });
const log = (message: string): void => console.log(`${new Date().toISOString()} ${message}`);

const coordinator = createCoordinator({
  dbFile: join(dataDir, 'coordinator.db'),
  machines: config.machines,
  ownerName: config.owner?.name ?? null,
  maxTasksPerMachine: config.limits.maxTasksPerMachine,
  idleStopMs: config.limits.idleStopMinutes * 60_000,
  heldTaskMs: config.limits.heldTaskHours * 3_600_000,
  pushSender: config.vapid ? webPushSender(config.vapid) : null,
  defaultModel: config.defaultModel,
  maxAutoHandoffs: config.limits.maxAutoHandoffs,
  maxChildTasks: config.limits.maxChildTasks,
  maxTaskDepth: config.limits.maxTaskDepth,
  routerMachine: config.router.machine,
  routerModel: config.router.model,
  projectIndexFile: config.router.projectIndexFile,
  titleModel: config.titleModel,
  mcpUrl: mcpUrlFor(config),
  taskMcpUrl: taskMcpUrlFor(config),
  version,
  updateFetch: fetch,
  log,
});
const webDir = webDirFor(config, resolve(import.meta.dirname, '../../web/dist'));
const app = await buildApi(coordinator, { allowedLogins: config.allowedLogins, access: config.access, vapidPublicKey: config.vapid?.publicKey ?? null, webDir, log });
coordinator.start();

const { host, port } = splitHostPort(config.listen);
await app.listen({ host, port });
log(`switchboard coordinator ${version} on ${config.listen} (${Object.keys(config.machines).join(', ')})`);
if (config.access === 'local') log(`this computer only: open http://${config.listen}`);
if (!config.vapid) log('warning: no vapid keys in the config, so no push notifications');
if (!webDir) log('warning: no web build (run npm run build:web), so no web app');

let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  await app.close();
  await coordinator.close();
  process.exit(0);
}
process.on('SIGINT', () => { void shutdown(); });
process.on('SIGTERM', () => { void shutdown(); });
