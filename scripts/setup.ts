// Setup for Switchboard: writes the config files and starts it. It never prints a token or a key, and it never replaces
// an existing config or database (only --force replaces a config, after keeping a .bak copy). Run it through
// scripts/setup.mjs (`npm run setup`, `npm start`), which first checks Node and the packages.
//
//   npm run setup [-- options]
//       The quick start, safe to run again: checks Node, Claude Code and Tailscale and says how to fix what is missing;
//       on first run writes a local-only setup (this computer only, at http://127.0.0.1:7700, no Tailscale needed);
//       builds the web app when this is a clone and it is out of date; then starts Switchboard in this terminal and
//       prints the address. Options: --owner "Sam", --project-root folder[=tag] (default ~/switchboard-projects, made if
//       missing), --project name=folder, --name <machine>, --claude <path to Claude Code>, --no-build, --no-start.
//   npm start                        starts Switchboard in this terminal from its configs (Ctrl-C stops it).
//   npm run setup -- tailnet         makes a local-only setup into a hub for your tailnet (your phone, other machines).
//   npm run setup -- hub             writes a hub for the tailnet straight away (as `tailnet`, but on a fresh machine).
//       macOS only: --claude-token-keychain-item <item> (a `claude setup-token` token in the login Keychain).
//   npm run setup -- add-machine <name> [--host <tailscale machine name>]
//       On the hub: adds a machine with a fresh token and writes <dir>/join-<name>.json for it.
//   npm run setup -- join --file <join file>   On the new machine: its runner's config, letting in only the hub.
//   npm run setup -- projects        in a terminal on this machine: offers the folders where you used Claude Code and
//       the usual places for code, adds the ones you pick as projects or project roots to runner.json after showing the
//       changes (safe to run again; Ctrl-C changes nothing). Never from the network, never without a terminal.
//   npm run setup -- doctor          checks Node, Claude Code, Tailscale and the configs. Prints what to fix.
//   npm run setup -- service install|remove
//       Starts Switchboard at login from this folder: launchd on macOS, systemd --user on Linux, a Startup shortcut plus
//       a logon task on Windows (runner only). Only for the default folder (~/.switchboard).
// Every command takes --dir <folder> (or SWITCHBOARD_HOME) for the configs and data, default ~/.switchboard, and the
// first-run commands take --port, --runner-port and --lock-port (defaults 7700, 7710, 7719): a second, separate
// Switchboard for trying things out never touches the first.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { createInterface } from 'node:readline/promises';
import { homedir, hostname, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { generateVAPIDKeys } from 'web-push';
import { parseCoordinatorConfig, splitHostPort } from '../packages/coordinator/src/config.ts';
import {
  coordinatorPort, DEFAULT_PORTS, hubConfigs, localConfigs, machineRunnerConfig, MACHINE_NAME, parseJoinInfo, parseProjectRoots,
  parseProjects, tailnetConfigs, tailnetPeer, tailnetSelf, withMachine, type Ports,
} from '../packages/deploy/src/configs.ts';
import { agentPath, switchboardAgents, type Role } from '../packages/deploy/src/launchd.ts';
import { encodePowerShell, pcRemoveScript, pcStartupScript, pcStopScript } from '../packages/deploy/src/pcStartup.ts';
import { runProjectWizard } from '../packages/deploy/src/projectWizard.ts';
import { appAddress, backupName, machineNameFrom, webBuildStale } from '../packages/deploy/src/quickstart.ts';
import { switchboardUnits } from '../packages/deploy/src/systemd.ts';
import { defaultTailscalePath } from '../packages/runner/src/auth.ts';
import { claudeSignedIn, findClaude } from '../packages/runner/src/claudeLocator.ts';
import { parseRunnerConfig } from '../packages/runner/src/config.ts';

const repo = resolve(import.meta.dirname, '..');
const home = homedir();

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dir: { type: 'string' },
    name: { type: 'string' },
    owner: { type: 'string' },
    login: { type: 'string', multiple: true, default: [] },
    project: { type: 'string', multiple: true, default: [] },
    'project-root': { type: 'string', multiple: true, default: [] },
    port: { type: 'string' },
    'runner-port': { type: 'string' },
    'lock-port': { type: 'string' },
    host: { type: 'string' },
    file: { type: 'string' },
    'claude-token-keychain-item': { type: 'string' },
    tailscale: { type: 'string' },
    claude: { type: 'string' },
    'no-build': { type: 'boolean', default: false },
    'no-start': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
  },
});

const expandHome = (p: string): string => (p === '~' ? home : p.startsWith('~/') || p.startsWith('~\\') ? join(home, p.slice(2)) : p);
const defaultDir = join(home, '.switchboard');
const dir = resolve(expandHome(values.dir ?? process.env.SWITCHBOARD_HOME ?? defaultDir));
const customDir = dir !== defaultDir;
const files = {
  coordinator: join(dir, 'coordinator.json'),
  runner: join(dir, 'runner.json'),
  deploy: join(dir, 'deploy.json'),
};

const tailscalePath = values.tailscale ?? defaultTailscalePath(process.platform);
const token = (): string => randomBytes(32).toString('base64url');
const readJson = (file: string): Record<string, unknown> => JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
const tailscaleStatus = (): unknown => {
  try {
    return JSON.parse(execFileSync(tailscalePath, ['status', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    throw new Error(`could not run "${tailscalePath} status --json": install Tailscale and sign in (or give --tailscale <path>)`);
  }
};
const dirArg = customDir ? ` --dir "${dir}"` : '';

function port(option: 'port' | 'runner-port' | 'lock-port', fallback: number): number {
  const raw = values[option];
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error(`--${option} must be a port number (1–65535)`);
  return n;
}
const ports = (): Ports => ({
  coordinator: port('port', DEFAULT_PORTS.coordinator),
  runner: port('runner-port', DEFAULT_PORTS.runner),
  lock: port('lock-port', DEFAULT_PORTS.lock),
});

function writeSecret(file: string, json: unknown): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(json, null, 2) + '\n', { mode: 0o600 });
  if (process.platform !== 'win32') chmodSync(file, 0o600);
}

/** Keeps a copy of a config before it is changed or replaced; returns where. */
function backUp(file: string): string {
  const to = backupName(file, existsSync);
  copyFileSync(file, to);
  if (process.platform !== 'win32') chmodSync(to, 0o600);
  return to;
}

function refuseOverwrite(...paths: string[]): void {
  for (const f of paths) {
    if (!existsSync(f)) continue;
    if (!values.force) throw new Error(`${f} already exists (--force replaces it, with new tokens, after keeping a .bak copy)`);
    console.log(`kept a copy of ${f} in ${backUp(f)}`);
  }
}

// ---- the quick start ----

let problems = 0;
const ok = (what: string) => console.log(`  ok    ${what}`);
const note = (what: string, more?: string) => console.log(`  --    ${what}${more ? `\n        ${more}` : ''}`);
const bad = (what: string, fix: string) => { problems++; console.log(`  FIX   ${what}\n        ${fix}`); };

async function checkClaude(configured: string | null): Promise<void> {
  const claude = await findClaude({ configured, platform: process.platform, env: process.env, home });
  if (!claude) {
    bad('Claude Code is not installed (or not found)',
      'install it: https://docs.claude.com/en/docs/claude-code/setup, then run `claude` once and sign in (or set claudePath in runner.json)');
    return;
  }
  ok(`Claude Code ${claude.version} (${claude.path})`);
  const signedIn = await claudeSignedIn(claude, process.env);
  if (signedIn === false) bad('Claude Code is not signed in', 'run `claude` in a terminal and sign in (or `claude setup-token`)');
  else if (signedIn) ok('Claude Code is signed in');
  else note('Could not tell whether Claude Code is signed in', 'if tasks say "Needs login", run `claude` and sign in');
}

function tailscaleSelf(): ReturnType<typeof tailnetSelf> | null {
  try { return tailnetSelf(tailscaleStatus()); } catch { return null; }
}

function newestFile(paths: string[]): number {
  let newest = 0;
  const walk = (p: string): void => {
    if (!existsSync(p)) return;
    const s = statSync(p);
    if (s.isDirectory()) { for (const e of readdirSync(p)) if (e !== 'node_modules' && e !== 'dist') walk(join(p, e)); }
    else newest = Math.max(newest, s.mtimeMs);
  };
  for (const p of paths) walk(p);
  return newest;
}

/** In a clone, builds the web app when there is no build or it is older than its sources. A release has it prebuilt. */
function buildWeb(): void {
  const index = join(repo, 'packages', 'web', 'dist', 'index.html');
  const clone = existsSync(join(repo, 'node_modules', 'vite', 'package.json')) && existsSync(join(repo, 'packages', 'web', 'src'));
  if (!clone) {
    if (existsSync(index)) ok('web app: prebuilt');
    else bad('no web app build', 'download the release package again (it includes the build), or use a clone');
    return;
  }
  const web = join(repo, 'packages', 'web');
  const sources = ['src', 'public', 'index.html', 'vite.config.ts', 'package.json'].map(p => join(web, p)).concat(join(repo, 'packages', 'protocol', 'src'));
  if (values['no-build'] || !webBuildStale(existsSync(index) ? statSync(index).mtimeMs : null, newestFile(sources))) {
    if (existsSync(index)) ok('web app: built and up to date');
    else note('web app: not built (--no-build); the app will not load until `npm run build:web`');
    return;
  }
  console.log('\nBuilding the web app (npm run build:web)…');
  execFileSync('npm', ['run', 'build:web'], { cwd: repo, stdio: 'inherit', shell: process.platform === 'win32' });
  ok('web app built');
}

function firstRunConfigs(): void {
  const haveCoordinator = existsSync(files.coordinator);
  const haveRunner = existsSync(files.runner);
  if (haveCoordinator || haveRunner) {
    // Never replaced here: only checked. (A half-made setup with just one of the two files is left for the user to fix.)
    if (haveRunner) {
      try { parseRunnerConfig(readJson(files.runner)); } catch (e) { throw new Error(`${files.runner} is not valid: ${(e as Error).message.split('\n')[0]}`); }
    }
    if (haveCoordinator) {
      try { parseCoordinatorConfig(readJson(files.coordinator)); } catch (e) { throw new Error(`${files.coordinator} is not valid: ${(e as Error).message.split('\n')[0]}`); }
      if (values.port || values['runner-port'] || values['lock-port'] || values.name || values.owner || values.claude || values['project-root'].length || values.project.length) {
        note('the options for a first setup were not used: your configs are kept as they are', `edit them in ${dir} (config/README.md describes each field)`);
      }
      ok(`kept your configs in ${dir} (${readJson(files.coordinator).access === 'local' ? 'this computer only' : 'for your tailnet'})`);
    } else ok(`kept your runner config in ${dir} (a machine linked to a hub)`);
    return;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const roots = values['project-root'].length ? values['project-root'] : [customDir ? join(dir, 'projects') : join(home, 'switchboard-projects')];
  const projectRoots = parseProjectRoots(roots.map(expandHome));
  for (const r of projectRoots) if (!existsSync(r.path)) { mkdirSync(r.path, { recursive: true }); console.log(`  made  ${r.path} (put or clone your projects in it)`); }
  const name = values.name ?? machineNameFrom(hostname());
  const { coordinator, runner } = localConfigs({
    owner: values.owner?.trim() || null,
    name,
    dataDir: customDir ? dir : null,
    routerDir: join(dir, 'routers'),
    token: token(),
    vapid: generateVAPIDKeys(),
    projects: parseProjects(values.project.map(p => p.replace(/=(~.*)$/, (_m, f: string) => `=${expandHome(f)}`))),
    projectRoots,
    ports: ports(),
    claudePath: values.claude ? resolve(expandHome(values.claude)) : null,
  });
  parseCoordinatorConfig(coordinator);
  parseRunnerConfig(runner);
  writeSecret(files.coordinator, coordinator);
  writeSecret(files.runner, runner);
  ok(`wrote ${files.coordinator} and runner.json: machine "${name}", this computer only (no Tailscale needed)`);
  ok(`projects: every folder in ${projectRoots.map(r => r.path).join(', ')}`);
  note(`to add folders you already work in: npm run setup -- projects${dirArg}`);
}

async function quickstart(): Promise<void> {
  console.log(`Switchboard setup (configs and data in ${dir})\n`);
  ok(`Node ${process.versions.node}`);
  const runnerConfig = existsSync(files.runner) ? (() => { try { return parseRunnerConfig(readJson(files.runner)); } catch { return null; } })() : null;
  await checkClaude(values.claude ?? runnerConfig?.claudePath ?? null);
  const self = tailscaleSelf();
  if (self) ok(`Tailscale is up (${self.host}): \`npm run setup -- tailnet\` lets in your phone and other machines`);
  else note('Tailscale is not running: not needed to try Switchboard on this computer', 'to use it from your phone or link other machines later: https://tailscale.com/download');
  firstRunConfigs();
  buildWeb();
  if (problems) console.log(`\n${problems} thing${problems === 1 ? '' : 's'} to fix (above). Switchboard starts anyway; tasks need Claude Code signed in.`);
  if (values['no-start']) {
    console.log(`\nReady. Start it with: npm start${dirArg ? ` --${dirArg}` : ''}`);
    return;
  }
  await start();
}

// ---- start (in this terminal) ----

const portInUse = (p: number): Promise<boolean> => new Promise(done => {
  const s = connect(p, '127.0.0.1');
  s.once('connect', () => { s.destroy(); done(true); });
  s.once('error', () => done(false));
});

async function start(): Promise<void> {
  const roles: Role[] = [...(existsSync(files.coordinator) ? ['coordinator' as const] : []), ...(existsSync(files.runner) ? ['runner' as const] : [])];
  if (roles.length === 0) throw new Error(`no configs in ${dir}: run npm run setup${dirArg ? ` --${dirArg}` : ''} first`);
  const coordinator = roles.includes('coordinator') ? readJson(files.coordinator) : null;
  const address = coordinator ? appAddress(coordinator) : null;
  if (coordinator) {
    const p = coordinatorPort(coordinator);
    if (await portInUse(p)) {
      console.log(`\nSomething is already listening on 127.0.0.1:${p}: Switchboard is probably running already (perhaps as a service).`);
      if (address) console.log(`Open ${address}`);
      return;
    }
  }
  const children: ChildProcess[] = [];
  let stopping = false;
  const stop = (code: number) => {
    if (stopping) return;
    stopping = true;
    for (const c of children) c.kill('SIGTERM');
    setTimeout(() => process.exit(code), 3000).unref();
  };
  for (const role of roles) {
    const child = spawn(process.execPath, [join(repo, 'packages', role, 'src', 'main.ts'), join(dir, `${role}.json`)], { cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    const prefix = (chunk: Buffer) => String(chunk).split('\n').filter(Boolean).map(l => `[${role}] ${l}`).join('\n') + '\n';
    child.stdout!.on('data', (d: Buffer) => process.stdout.write(prefix(d)));
    child.stderr!.on('data', (d: Buffer) => process.stderr.write(prefix(d)));
    child.on('exit', code => {
      if (!stopping) console.log(`the ${role} stopped (exit ${code}); stopping Switchboard`);
      stop(code ?? 1);
    });
  }
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  if (!coordinator) {
    console.log('\nThe runner is running (Ctrl-C stops it). Your hub connects to it.');
    return;
  }
  const p = coordinatorPort(coordinator);
  for (let i = 0; i < 100 && !stopping && !(await portInUse(p)); i++) await new Promise(r => setTimeout(r, 200));
  if (stopping) return;
  console.log('\n' + '─'.repeat(60));
  if (coordinator.access === 'local') {
    console.log(`Switchboard is running. Open ${address} in a browser on this computer.`);
    console.log('It answers only this computer. Ctrl-C stops it.');
  } else {
    console.log(`Switchboard is running. Open ${address ?? 'your hub\'s tailnet address'} (on a device in your tailnet).`);
    console.log(`It needs \`tailscale serve --bg ${p}\` on this machine. Ctrl-C stops it.`);
  }
  console.log(`To keep it running at login: npm run setup -- service install`);
  console.log('─'.repeat(60));
}

// ---- the tailnet ----

function hub(): void {
  refuseOverwrite(files.coordinator, files.runner);
  const self = tailnetSelf(tailscaleStatus());
  const name = values.name ?? 'hub';
  const { coordinator, runner } = hubConfigs({
    owner: values.owner?.trim() || null,
    logins: [...new Set([self.login, ...values.login])],
    name,
    hubHost: self.host,
    serveUrl: self.serveUrl,
    home,
    token: token(),
    vapid: generateVAPIDKeys(),
    projects: parseProjects(values.project),
    projectRoots: parseProjectRoots(values['project-root'].map(expandHome)),
    claudeTokenKeychainItem: values['claude-token-keychain-item'] ?? null,
  });
  const p = ports();
  coordinator.listen = `127.0.0.1:${p.coordinator}`;
  coordinator.machines = { [name]: { url: `ws://127.0.0.1:${p.runner}`, token: (runner.token as string) } };
  runner.listen = [`127.0.0.1:${p.runner}`];
  if (p.lock !== DEFAULT_PORTS.lock) runner.lockPort = p.lock;
  if (customDir) { coordinator.dataDir = dir; runner.dataDir = dir; runner.routerDir = join(dir, 'routers'); }
  parseCoordinatorConfig(coordinator);
  parseRunnerConfig(runner);
  writeSecret(files.coordinator, coordinator);
  writeSecret(files.runner, runner);
  if (!existsSync(files.deploy)) writeSecret(files.deploy, { app: self.serveUrl });
  console.log(`Coordinator: ${files.coordinator} (lets in ${self.login})`);
  console.log(`Runner:      ${files.runner} (machine "${name}", hosts the routers)`);
  console.log('Tokens and keys are in the files and are not shown.');
  serveNext(p.coordinator, self.serveUrl);
}

function serveNext(p: number, serveUrl: string): void {
  console.log('\nNext:');
  console.log('  1. Turn on HTTPS for your tailnet, once: admin console → DNS → HTTPS Certificates');
  console.log(`  2. tailscale serve --bg ${p}           # the app, for your tailnet only (never use funnel)`);
  console.log(`  3. npm run setup -- service install    # (re)start Switchboard at login; or stop npm start and run it again`);
  console.log(`  4. open ${serveUrl} on your phone and add it to the home screen.`);
  console.log('  To add another machine: npm run setup -- add-machine <name>');
}

/** A local-only setup becomes a hub for the tailnet, keeping its tokens, keys, ports, projects and data. */
function tailnet(): void {
  if (!existsSync(files.coordinator) || !existsSync(files.runner)) throw new Error(`no hub configs in ${dir}: run npm run setup first (or setup -- hub)`);
  const self = tailnetSelf(tailscaleStatus());
  const before = readJson(files.coordinator);
  const { coordinator, runner } = tailnetConfigs(before, readJson(files.runner), self, values.login);
  parseCoordinatorConfig(coordinator);
  parseRunnerConfig(runner);
  for (const f of [files.coordinator, files.runner]) console.log(`kept a copy of ${f} in ${backUp(f)}`);
  writeSecret(files.coordinator, coordinator);
  writeSecret(files.runner, runner);
  if (!existsSync(files.deploy)) writeSecret(files.deploy, { app: self.serveUrl });
  console.log(`${before.access === 'local' ? 'Switchboard is now set up for your tailnet' : 'Updated the hub'}: it lets in ${(coordinator.allowedLogins as string[]).join(', ')}.`);
  console.log(`It no longer answers http://127.0.0.1:${coordinatorPort(coordinator)} directly: use the tailnet address.`);
  serveNext(coordinatorPort(coordinator), self.serveUrl);
}

function addMachine(): void {
  const name = positionals[1];
  if (!name || !MACHINE_NAME.test(name)) throw new Error('give the new machine a name: add-machine <name> (lower-case letters, digits, dashes)');
  if (!existsSync(files.coordinator)) throw new Error(`no ${files.coordinator}: run this on the hub, after npm run setup`);
  if (readJson(files.coordinator).access === 'local') throw new Error('this Switchboard is set up for this computer only: run `npm run setup -- tailnet` first');
  const peer = tailnetPeer(tailscaleStatus(), values.host ?? name);
  const self = tailnetSelf(tailscaleStatus());
  const joinToken = token();
  const coordinator = withMachine(readJson(files.coordinator), { name, address: peer.address, token: joinToken }, values.force);
  parseCoordinatorConfig(coordinator);
  const joinFile = join(dir, `join-${name}.json`);
  backUp(files.coordinator);
  writeSecret(files.coordinator, coordinator);
  writeSecret(joinFile, { name, token: joinToken, hubHost: self.host });
  console.log(`Added ${name} (${peer.host}, ${peer.address}) to ${files.coordinator}.`);
  console.log(`Its join file (holds its token): ${joinFile}`);
  console.log('\nNext:');
  console.log(`  1. Copy the join file to ${peer.host}, for example: tailscale file cp "${joinFile}" ${peer.host}:`);
  console.log(`  2. On ${peer.host}, in Switchboard's folder: npm run setup -- join --file <the join file> --project-root <folder>`);
  console.log(`     then: npm run setup -- service install`);
  console.log(`  3. Delete ${joinFile} here, and the copy there once joined.`);
  console.log('  4. Restart the coordinator here (npm run setup -- service install does it).');
}

function joinHub(): void {
  if (!values.file) throw new Error('give the join file from the hub: join --file <file>');
  refuseOverwrite(files.runner);
  const info = parseJoinInfo(readJson(values.file));
  const self = tailnetSelf(tailscaleStatus());
  const runner = machineRunnerConfig({
    name: info.name,
    address: self.address,
    token: info.token,
    hubHost: info.hubHost,
    projects: parseProjects(values.project),
    projectRoots: parseProjectRoots(values['project-root'].map(expandHome)),
    // Windows starts the runner with no console, so it logs to a file.
    logFile: process.platform === 'win32' ? join(dir, 'logs', 'runner.log') : null,
  });
  if (customDir) runner.dataDir = dir;
  parseRunnerConfig(runner);
  writeSecret(files.runner, runner);
  console.log(`Runner: ${files.runner} (machine "${info.name}", listens on ${self.address}:7710, lets in ${info.hubHost})`);
  console.log(`\nNext: npm run setup -- service install, then delete ${values.file}.`);
}

// ---- the project wizard ----

/** Asks in this terminal which folders to add to runner.json (packages/deploy/src/projectWizard.ts). */
async function projects(): Promise<void> {
  if (!existsSync(files.runner)) throw new Error(`no ${files.runner}: run npm run setup first (or setup -- join on a machine linked to a hub)`);
  if (!process.stdin.isTTY) {
    throw new Error('the project wizard asks questions, so it runs only in a terminal: nothing was changed. Without one, give '
      + `--project/--project-root on a first setup, or edit ${files.runner} (config/README.md)`);
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const stop = new AbortController();
  rl.on('SIGINT', () => stop.abort());
  rl.on('close', () => stop.abort());
  try {
    const result = await runProjectWizard({
      configFile: files.runner,
      home,
      platform: process.platform,
      claudeProjectsDir: join(process.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude'), 'projects'),
      dataDir: (readJson(files.runner).dataDir as string | undefined) ?? defaultDir,
      cwd: process.cwd(),
      runnerRunning: lockPort => portInUse(lockPort),
      print: line => console.log(line),
      ask: async question => {
        if (stop.signal.aborted) return null;
        try { return await rl.question(question, { signal: stop.signal }); } catch { return null; }
      },
    });
    if (result === 'cancelled' && stop.signal.aborted) process.exitCode = 130;
  } finally {
    rl.close();
  }
}

// ---- doctor ----

async function doctor(): Promise<void> {
  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 24) ok(`Node ${process.versions.node}`);
  else bad(`Node ${process.versions.node}`, 'install Node 24 or newer');

  const runnerConfig = existsSync(files.runner) ? (() => { try { return parseRunnerConfig(readJson(files.runner)); } catch (e) { bad(`${files.runner} is not valid`, (e as Error).message.split('\n')[0]); return null; } })() : null;
  await checkClaude(values.claude ?? runnerConfig?.claudePath ?? null);

  const coordinatorRaw = existsSync(files.coordinator) ? readJson(files.coordinator) : null;
  const localOnly = coordinatorRaw?.access === 'local';
  const self = tailscaleSelf();
  if (self) ok(`Tailscale up: ${self.host} (${self.address})`);
  else if (localOnly) note('Tailscale is not running (not needed: this Switchboard is for this computer only)');
  else bad('Tailscale', `could not run "${tailscalePath} status --json": install Tailscale and sign in (or give --tailscale <path>)`);

  if (!existsSync(files.runner)) bad(`no ${files.runner}`, 'run npm run setup (or setup -- join on a machine linked to a hub)');
  else if (runnerConfig) {
    ok(`runner config: machine "${runnerConfig.machine}", ${Object.keys(runnerConfig.projects).length} projects, ${runnerConfig.projectRoots.length} project roots`);
    for (const l of runnerConfig.listen) {
      const host = splitHostPort(l).host;
      if (host === '0.0.0.0' || host === '::') bad(`the runner listens on ${l}`, 'listen on 127.0.0.1 (hub) or the Tailscale address, never on every interface');
    }
    for (const root of runnerConfig.projectRoots) if (!existsSync(root.path)) bad(`project root ${root.path} does not exist`, 'fix projectRoots in runner.json');
    for (const [name, path] of Object.entries(runnerConfig.projects)) if (!existsSync(path)) bad(`project ${name}: ${path} does not exist`, 'fix projects in runner.json');
  }

  if (coordinatorRaw) {
    try {
      const co = parseCoordinatorConfig(coordinatorRaw);
      ok(`coordinator config: ${co.access === 'local' ? 'this computer only' : `lets in ${co.allowedLogins.join(', ')}`}; ${Object.keys(co.machines).length} machines (${Object.keys(co.machines).join(', ')}), owner ${co.owner ? `"${co.owner.name}"` : 'not set ("the user")'}`);
      const host = splitHostPort(co.listen).host;
      if (!['127.0.0.1', 'localhost', '::1'].includes(host)) bad(`the coordinator listens on ${co.listen}`, 'listen on 127.0.0.1 and reach it only through tailscale serve');
      if (!co.vapid) bad('no VAPID keys', 'push notifications are off; npm run setup writes them');
      if (runnerConfig && co.machines[runnerConfig.machine] && co.machines[runnerConfig.machine].token !== runnerConfig.token) {
        bad(`the coordinator's token for ${runnerConfig.machine} does not match runner.json`, 'copy the token across, or set the hub up again');
      }
      const address = appAddress(coordinatorRaw);
      if (address) ok(`the app: ${address}`);
    } catch (e) {
      bad(`${files.coordinator} is not valid`, (e as Error).message.split('\n')[0]);
    }
  }
  console.log(problems ? `\n${problems} thing${problems === 1 ? '' : 's'} to fix.` : '\nAll good.');
  process.exitCode = problems ? 1 : 0;
}

// ---- services ----

function service(): void {
  const action = positionals[1];
  if (action !== 'install' && action !== 'remove') throw new Error('service install or service remove');
  if (customDir) throw new Error('services run from the default folder (~/.switchboard) only; use npm start --dir … for another');
  const roles: Role[] = existsSync(files.coordinator) ? ['coordinator', 'runner'] : ['runner'];
  if (action === 'install' && !existsSync(files.runner)) throw new Error('no configs yet: run npm run setup first');
  if (process.platform === 'win32') {
    if (roles.includes('coordinator')) console.log('note: Windows runs only the runner as a service; start the coordinator with npm start.');
    const script = action === 'install' ? pcStartupScript({ node: process.execPath, repo, startNow: true }) : [pcStopScript(repo), pcRemoveScript()].join('\n');
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShell(`$ProgressPreference = 'SilentlyContinue'\n${script}`)], { encoding: 'utf8' });
    process.stdout.write(out);
    return;
  }
  const env: Record<string, string> = { PATH: agentPath(process.env.PATH ?? '', home), LANG: process.env.LANG ?? 'en_US.UTF-8' };
  if (process.platform === 'darwin') {
    const domain = `gui/${userInfo().uid}`;
    mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
    mkdirSync(join(home, 'Library', 'Logs', 'Switchboard'), { recursive: true });
    for (const a of switchboardAgents({ home, node: process.execPath, env, root: repo, roles })) {
      try { execFileSync('launchctl', ['bootout', `${domain}/${a.label}`], { stdio: 'ignore' }); } catch { /* not loaded */ }
      if (action === 'remove') { rmSync(a.file, { force: true }); console.log(`removed ${a.label}`); continue; }
      writeFileSync(a.file, a.plist);
      execFileSync('launchctl', ['bootstrap', domain, a.file]);
      console.log(`loaded ${a.label}; log in ~/Library/Logs/Switchboard`);
    }
    if (action === 'install' && roles.includes('coordinator')) {
      const address = appAddress(readJson(files.coordinator));
      if (address) console.log(`Open ${address}`);
    }
    return;
  }
  const units = switchboardUnits({ home, node: process.execPath, root: repo, env, roles });
  mkdirSync(join(home, '.config', 'systemd', 'user'), { recursive: true });
  const systemctl = (...args: string[]) => execFileSync('systemctl', ['--user', ...args], { stdio: 'inherit' });
  for (const u of units) {
    if (action === 'remove') {
      try { systemctl('disable', '--now', u.name); } catch { /* not installed */ }
      rmSync(u.file, { force: true });
      console.log(`removed ${u.name}`);
      continue;
    }
    writeFileSync(u.file, u.text);
  }
  systemctl('daemon-reload');
  if (action === 'install') {
    for (const u of units) { systemctl('enable', u.name); systemctl('restart', u.name); console.log(`started ${u.name}; logs: journalctl --user -u ${u.name}`); }
    console.log(`To start at boot rather than at login: sudo loginctl enable-linger ${userInfo().username}`);
    if (roles.includes('coordinator')) {
      const address = appAddress(readJson(files.coordinator));
      if (address) console.log(`Open ${address}`);
    }
  }
}

const command = positionals[0];
try {
  switch (command) {
    case undefined: await quickstart(); break;
    case 'start': await start(); break;
    case 'tailnet': tailnet(); break;
    case 'hub': hub(); break;
    case 'add-machine': addMachine(); break;
    case 'join': joinHub(); break;
    case 'projects': await projects(); break;
    case 'doctor': await doctor(); break;
    case 'service': service(); break;
    default:
      console.log('usage: npm run setup [-- tailnet | hub | add-machine <name> | join --file <file> | projects | doctor | service install|remove]');
      console.log('       npm start          (the comment at the top of scripts/setup.ts explains each)');
      process.exitCode = 1;
  }
} catch (e) {
  console.error(`\nsetup: ${(e as Error).message}`);
  process.exitCode = 1;
}
