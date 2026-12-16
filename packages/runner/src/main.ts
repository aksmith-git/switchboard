// Switchboard runner: node packages/runner/src/main.ts [config path]   (default ~/.switchboard/runner.json)
import { mkdirSync, readFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { PROTOCOL_VERSION, type HealthInfo } from '@switchboard/protocol';
import { AccountService } from './account.ts';
import { readClaudeDefaults } from './claudeDefaults.ts';
import { defaultTailscalePath, tailscaleWhois, TailscaleCallerCheck } from './auth.ts';
import { Cached } from './cache.ts';
import { CodexDriver } from './agents/codex.ts';
import { findClaude } from './claudeLocator.ts';
import { codexSignIn, codexVersionOk, findCodex, MIN_CODEX_VERSION } from './codexLocator.ts';
import { readKeychainToken, withClaudeToken } from './claudeToken.ts';
import { defaultConfigPath, loadRunnerConfig, splitHostPort } from './config.ts';
import { teeConsole } from './fileLog.ts';
import { acquireInstanceLock } from './instanceLock.ts';
import { KeepAwake } from './keepAwake.ts';
import { ProcManager } from './procManager.ts';
import { ProjectCatalog } from './projects.ts';
import { urlOpener } from './openUrl.ts';
import { createRunnerServer } from './server.ts';
import { ShareRegistry } from './shares.ts';
import { createSessionStore } from './sessions.ts';
import { StatsSampler } from './stats.ts';

const runnerVersion = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;
const configPath = process.argv[2] ?? defaultConfigPath(homedir());
const config = loadRunnerConfig(configPath);
if (config.logFile) teeConsole(config.logFile);

// One runner per machine: a second one would kill the first one's Claude processes in recover() below.
if (!(await acquireInstanceLock(config.lockPort))) {
  console.log(`another Switchboard runner already holds 127.0.0.1:${config.lockPort}; exiting`);
  process.exit(0);
}

const dataDir = config.dataDir ?? join(homedir(), '.switchboard');
mkdirSync(join(dataDir, 'logs'), { recursive: true });
const accountFile = join(dataDir, 'account.json');
// Signing in from the app stops the long-lived token overriding the sign-in (account.ts); that choice outlasts a restart.
const tokenDisabled = AccountService.tokenDisabled(accountFile);
const claudeToken = tokenDisabled ? null : await readKeychainToken(config.claudeTokenKeychainItem, process.platform);
if (config.claudeTokenKeychainItem) {
  console.log(tokenDisabled ? `Claude token: Keychain item ${config.claudeTokenKeychainItem} not used (signed in from the app)`
    : claudeToken ? `Claude token: Keychain item ${config.claudeTokenKeychainItem}` : `warning: no Keychain item ${config.claudeTokenKeychainItem}; Claude uses its own sign-in`);
}
// A copy the account service can take the token out of while the runner runs.
const env: NodeJS.ProcessEnv = withClaudeToken({ ...process.env }, claudeToken);

const locator = new Cached(
  () => findClaude({ configured: config.claudePath, platform: process.platform, env: process.env, home: homedir() }),
  10 * 60_000,
);
// The Codex CLI for GPT tasks, and whether it is signed in (by exit code only; its output is never logged).
const codexLocator = new Cached(
  () => findCodex({ configured: config.codexPath, platform: process.platform, env: process.env, home: homedir() }),
  10 * 60_000,
);
const codexSignInInfo = new Cached(async () => codexSignIn(await codexLocator.get(), env), 5 * 60_000);
const account = new AccountService({ locator, env, stateFile: accountFile, platform: process.platform, onChange: () => accountInfo.reset() });
// The account is asked for on /health; the answer is kept for a few minutes (a change from the app drops it).
const accountInfo = new Cached(() => account.status(), 5 * 60_000);

const catalog = new ProjectCatalog({
  projects: config.projects, roots: config.projectRoots, platform: process.platform,
  // Every found folder keeps its name across restarts (a folder added later never takes it).
  namesFile: join(dataDir, 'project-names.json'), log: message => console.log(message),
});
const shares = new ShareRegistry({ resolveProject: name => catalog.resolve(name), file: join(dataDir, 'shares.json'),
  extraRoots: config.shareRoots ?? [join(homedir(), 'Downloads')], shareDir: join(dataDir, 'share') });
const stats = new StatsSampler();
const projectCount = catalog.list().length;
console.log(`${projectCount} projects (${Object.keys(config.projects).length} listed, ${projectCount - Object.keys(config.projects).length} found in ${config.projectRoots.length} roots)`);

const procs = new ProcManager({
  dataDir, locator, resolveProject: name => catalog.resolve(name),
  routerDir: config.routerDir, env, platform: process.platform,
  drivers: { codex: new CodexDriver(codexLocator) },
});
const awake = new KeepAwake({ platform: process.platform });
procs.on('busy', n => awake.update(n));
await procs.recover();
setInterval(() => procs.cleanup(), 60 * 60_000).unref();

const projectsDir = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects');
// Codex's sessions, listed and read (never changed) so they can be imported: its own CODEX_HOME, else ~/.codex.
const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
const sessions = createSessionStore({ projectsDir, projects: () => catalog.paths(), platform: process.platform, codexHome });
const callers = new TailscaleCallerCheck({
  allowedCaller: config.allowedCaller,
  allowLocalhost: config.allowLocalhost,
  whois: tailscaleWhois(config.tailscalePath ?? defaultTailscalePath(process.platform)),
});

async function health(): Promise<HealthInfo> {
  const claude = await locator.get();
  const projectDetails = catalog.list();
  const running = procs.list().filter(p => p.state === 'running');
  return {
    machine: config.machine, hostname: hostname(), os: process.platform, runnerVersion, protocolVersion: PROTOCOL_VERSION,
    claude: claude ? { path: claude.path, version: claude.version } : null,
    signedIn: (await accountInfo.get()).loggedIn,
    account: await accountInfo.get(),
    claudeDefaults: readClaudeDefaults(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude')),
    projects: projectDetails.map(p => p.name),
    projectDetails,
    busy: running.length,
    routerCapable: config.routerDir !== null,
    stats: stats.sample(running.filter(p => p.kind === 'task').length),
    codex: await codexHealth(),
  };
}

async function codexHealth(): Promise<NonNullable<HealthInfo['codex']>> {
  const install = await codexLocator.get();
  const signIn = install ? await codexSignInInfo.get() : { signedIn: null, method: null };
  return {
    path: install?.path ?? null, version: install?.version ?? null, versionOk: install ? codexVersionOk(install.version) : false,
    minVersion: MIN_CODEX_VERSION, signedIn: signIn.signedIn, method: signIn.method,
  };
}

for (const address of config.listen) {
  const { host, port } = splitHostPort(address);
  const { server } = createRunnerServer({ machine: config.machine, token: config.token, runnerVersion, procs, callers, sessions, health, resolveProject: name => catalog.resolve(name), shares, account, openUrl: urlOpener(process.platform), agents: true });
  const listen = () => server.listen(port, host, () => console.log(`switchboard runner ${runnerVersion} (${config.machine}) on ${address}`));
  // At login Tailscale may not have its address yet: retry until it does.
  server.on('error', err => {
    console.error(`cannot listen on ${address}: ${(err as Error).message}; retrying in 30 s`);
    setTimeout(listen, 30_000);
  });
  listen();
}

const claude = await locator.get();
console.log(claude ? `Claude Code ${claude.version} at ${claude.path}` : 'warning: no Claude Code install found');
