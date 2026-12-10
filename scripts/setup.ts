// First-run setup for Switchboard: writes the config files in ~/.switchboard/ and installs the services. It never prints
// a token or a key. Machines are linked over Tailscale (docs/notes/deploy.md); run each step on the machine it names.
//
//   node scripts/setup.ts hub [--name hub] [--owner "Sam"] [--project name=folder ...] [--project-root folder[=tag] ...]
//       On the hub (an always-on Mac or Linux machine): the coordinator's config and the hub runner's config, with a
//       fresh token and VAPID keys. The hub's own Tailscale login is the one let in (--login adds more).
//       macOS only: --claude-token-keychain-item <item> (a `claude setup-token` token in the login Keychain).
//   node scripts/setup.ts add-machine <name> [--host <tailscale machine name>]
//       On the hub: adds a machine to the coordinator's config with a fresh token and writes
//       ~/.switchboard/join-<name>.json for it. Copy that file to the new machine, then delete it here.
//   node scripts/setup.ts join --file <join file> [--project name=folder ...] [--project-root folder[=tag] ...]
//       On the new machine: its runner's config, listening on its Tailscale address and letting in only the hub.
//   node scripts/setup.ts doctor
//       Checks Node, Claude Code, Tailscale and the configs on this machine. Prints what to fix.
//   node scripts/setup.ts service install|remove
//       Starts this machine's Switchboard at login from this clone: launchd on macOS, systemd --user on Linux, a
//       Startup shortcut plus a logon task on Windows (runner only).
// `hub` and `join` refuse to replace existing configs unless given --force (which makes new tokens).
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { generateVAPIDKeys } from 'web-push';
import { parseCoordinatorConfig, splitHostPort } from '../packages/coordinator/src/config.ts';
import {
  hubConfigs, machineRunnerConfig, MACHINE_NAME, parseJoinInfo, parseProjectRoots, parseProjects, tailnetPeer, tailnetSelf, withMachine,
} from '../packages/deploy/src/configs.ts';
import { agentPath, switchboardAgents, type Role } from '../packages/deploy/src/launchd.ts';
import { encodePowerShell, pcRemoveScript, pcStartupScript, pcStopScript } from '../packages/deploy/src/pcStartup.ts';
import { switchboardUnits } from '../packages/deploy/src/systemd.ts';
import { defaultTailscalePath } from '../packages/runner/src/auth.ts';
import { claudeSignedIn, findClaude } from '../packages/runner/src/claudeLocator.ts';
import { parseRunnerConfig } from '../packages/runner/src/config.ts';

const repo = resolve(import.meta.dirname, '..');
const home = homedir();
const dir = join(home, '.switchboard');
const files = {
  coordinator: join(dir, 'coordinator.json'),
  runner: join(dir, 'runner.json'),
  deploy: join(dir, 'deploy.json'),
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    name: { type: 'string' },
    owner: { type: 'string' },
    login: { type: 'string', multiple: true, default: [] },
    project: { type: 'string', multiple: true, default: [] },
    'project-root': { type: 'string', multiple: true, default: [] },
    host: { type: 'string' },
    file: { type: 'string' },
    'claude-token-keychain-item': { type: 'string' },
    tailscale: { type: 'string' },
    force: { type: 'boolean', default: false },
  },
});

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

function writeSecret(file: string, json: unknown): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(json, null, 2) + '\n', { mode: 0o600 });
  if (process.platform !== 'win32') chmodSync(file, 0o600);
}

function refuseOverwrite(...paths: string[]): void {
  for (const f of paths) if (existsSync(f) && !values.force) throw new Error(`${f} already exists (--force replaces it, with new tokens)`);
}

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
    projectRoots: parseProjectRoots(values['project-root']),
    claudeTokenKeychainItem: values['claude-token-keychain-item'] ?? null,
  });
  parseCoordinatorConfig(coordinator);
  parseRunnerConfig(runner);
  writeSecret(files.coordinator, coordinator);
  writeSecret(files.runner, runner);
  if (!existsSync(files.deploy)) writeSecret(files.deploy, { app: self.serveUrl });
  console.log(`Coordinator: ${files.coordinator} (lets in ${self.login})`);
  console.log(`Runner:      ${files.runner} (machine "${name}", hosts the routers)`);
  console.log('Tokens and keys are in the files and are not shown.');
  console.log('\nNext:');
  console.log('  tailscale serve --bg 7700              # the app, for your tailnet only (never use funnel)');
  console.log('  node scripts/setup.ts service install  # start the coordinator and runner at login');
  console.log(`  then open ${self.serveUrl} on your phone and add it to the home screen.`);
  console.log('  To add another machine: node scripts/setup.ts add-machine <name>');
}

function addMachine(): void {
  const name = positionals[1];
  if (!name || !MACHINE_NAME.test(name)) throw new Error('give the new machine a name: add-machine <name> (lower-case letters, digits, dashes)');
  if (!existsSync(files.coordinator)) throw new Error(`no ${files.coordinator}: run this on the hub, after setup.ts hub`);
  const peer = tailnetPeer(tailscaleStatus(), values.host ?? name);
  const self = tailnetSelf(tailscaleStatus());
  const joinToken = token();
  const coordinator = withMachine(readJson(files.coordinator), { name, address: peer.address, token: joinToken }, values.force);
  parseCoordinatorConfig(coordinator);
  const joinFile = join(dir, `join-${name}.json`);
  writeSecret(files.coordinator, coordinator);
  writeSecret(joinFile, { name, token: joinToken, hubHost: self.host });
  console.log(`Added ${name} (${peer.host}, ${peer.address}) to ${files.coordinator}.`);
  console.log(`Its join file (holds its token): ${joinFile}`);
  console.log('\nNext:');
  console.log(`  1. Copy the join file to ${peer.host}, for example: tailscale file cp "${joinFile}" ${peer.host}:`);
  console.log(`  2. On ${peer.host}: node scripts/setup.ts join --file <the join file> --project-root <folder>`);
  console.log(`  3. Delete ${joinFile} here, and the copy there once joined.`);
  console.log('  4. Restart the coordinator here (node scripts/setup.ts service install does it).');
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
    projectRoots: parseProjectRoots(values['project-root']),
    // Windows starts the runner with no console, so it logs to a file.
    logFile: process.platform === 'win32' ? join(dir, 'logs', 'runner.log') : null,
  });
  parseRunnerConfig(runner);
  writeSecret(files.runner, runner);
  console.log(`Runner: ${files.runner} (machine "${info.name}", listens on ${self.address}:7710, lets in ${info.hubHost})`);
  console.log(`\nNext: node scripts/setup.ts service install, then delete ${values.file}.`);
}

async function doctor(): Promise<void> {
  let problems = 0;
  const ok = (what: string) => console.log(`  ok    ${what}`);
  const bad = (what: string, fix: string) => { problems++; console.log(`  FIX   ${what}\n        ${fix}`); };

  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 24) ok(`Node ${process.versions.node}`);
  else bad(`Node ${process.versions.node}`, 'install Node 24 or newer');

  const runnerConfig = existsSync(files.runner) ? (() => { try { return parseRunnerConfig(readJson(files.runner)); } catch (e) { bad(`${files.runner} is not valid`, (e as Error).message.split('\n')[0]); return null; } })() : null;
  const claude = await findClaude({ configured: runnerConfig?.claudePath ?? null, platform: process.platform, env: process.env, home });
  if (!claude) bad('Claude Code not found', 'install Claude Code (https://docs.claude.com/en/docs/claude-code) or set claudePath in runner.json');
  else {
    ok(`Claude Code ${claude.version} (${claude.path})`);
    const signedIn = await claudeSignedIn(claude, process.env);
    if (signedIn === false) bad('Claude Code is not signed in', 'run claude and sign in (or claude setup-token)');
    else if (signedIn) ok('Claude Code is signed in');
  }

  let self: ReturnType<typeof tailnetSelf> | null = null;
  try {
    self = tailnetSelf(tailscaleStatus());
    ok(`Tailscale up: ${self.host} (${self.address})`);
  } catch (e) {
    bad('Tailscale', (e as Error).message);
  }

  if (!existsSync(files.runner)) bad(`no ${files.runner}`, 'run setup.ts hub (on the hub) or setup.ts join (on another machine)');
  else if (runnerConfig) {
    ok(`runner config: machine "${runnerConfig.machine}", ${Object.keys(runnerConfig.projects).length} projects, ${runnerConfig.projectRoots.length} project roots`);
    for (const l of runnerConfig.listen) {
      const host = splitHostPort(l).host;
      if (host === '0.0.0.0' || host === '::') bad(`the runner listens on ${l}`, 'listen on 127.0.0.1 (hub) or the Tailscale address, never on every interface');
    }
    for (const root of runnerConfig.projectRoots) if (!existsSync(root.path)) bad(`project root ${root.path} does not exist`, 'fix projectRoots in runner.json');
    for (const [name, path] of Object.entries(runnerConfig.projects)) if (!existsSync(path)) bad(`project ${name}: ${path} does not exist`, 'fix projects in runner.json');
  }

  if (existsSync(files.coordinator)) {
    try {
      const co = parseCoordinatorConfig(readJson(files.coordinator));
      ok(`coordinator config: ${Object.keys(co.machines).length} machines (${Object.keys(co.machines).join(', ')}), owner ${co.owner ? `"${co.owner.name}"` : 'not set ("the user")'}`);
      const host = splitHostPort(co.listen).host;
      if (!['127.0.0.1', 'localhost', '::1'].includes(host)) bad(`the coordinator listens on ${co.listen}`, 'listen on 127.0.0.1 and reach it only through tailscale serve');
      if (!co.vapid) bad('no VAPID keys', 'push notifications are off; setup.ts hub writes them');
      if (runnerConfig && co.machines[runnerConfig.machine] && co.machines[runnerConfig.machine].token !== runnerConfig.token) {
        bad(`the coordinator's token for ${runnerConfig.machine} does not match runner.json`, 'run setup.ts hub --force again, or copy the token across');
      }
    } catch (e) {
      bad(`${files.coordinator} is not valid`, (e as Error).message.split('\n')[0]);
    }
  }
  console.log(problems ? `\n${problems} thing${problems === 1 ? '' : 's'} to fix.` : '\nAll good.');
  process.exitCode = problems ? 1 : 0;
}

function service(): void {
  const action = positionals[1];
  if (action !== 'install' && action !== 'remove') throw new Error('service install or service remove');
  const roles: Role[] = existsSync(files.coordinator) ? ['coordinator', 'runner'] : ['runner'];
  if (process.platform === 'win32') {
    if (roles.includes('coordinator')) console.log('note: Windows runs only the runner as a service; start the coordinator another way.');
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
  }
}

const command = positionals[0];
switch (command) {
  case 'hub': hub(); break;
  case 'add-machine': addMachine(); break;
  case 'join': joinHub(); break;
  case 'doctor': await doctor(); break;
  case 'service': service(); break;
  default:
    console.log('usage: node scripts/setup.ts hub | add-machine <name> | join --file <file> | doctor | service install|remove');
    console.log('(the comment at the top of scripts/setup.ts explains each)');
    process.exitCode = command ? 1 : 0;
}
