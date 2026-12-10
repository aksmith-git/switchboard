// Deploys the committed code to a Mac hub as a release (spec section 12, "Updates"):
//   node scripts/deploy.ts [--restart-runner]           from another machine, over SSH (npm run deploy)
//   node scripts/deploy.ts --local [--restart-runner]   on the hub itself (npm run deploy -- --local)
// It builds the web app, copies HEAD (git archive) plus packages/web/dist to ~/Switchboard/releases/<time>-<commit> on
// the hub, then runs scripts/mac/install-release.sh there, which installs packages, moves ~/Switchboard/current and
// restarts the coordinator (and the runner only when the protocol changed, or with --restart-runner).
// ~/.switchboard/deploy.json says where and how:
//   { "hub": "user@address",                  the SSH target (not needed with --local; "mac" is read too)
//     "app": "https://hub.<tailnet>.ts.net",  the app address (live-check.ts)
//     "launchdLabelPrefix": "dev.switchboard", optional: the hub's LaunchAgent label prefix
//     "privateOverlay": "~/.switchboard/private/overlay" } optional: the private assets overlay (docs/notes/deploy.md)
// The build copies the overlay over packages/web/public first (npm run build:web, scripts/apply-overlay.ts); after the
// install, every overlay file's hash is checked against the copy the hub serves (~/Switchboard/current/packages/web/dist).
// Machines other than the hub run their runner from a clone and are updated with git pull (docs/notes/deploy.md).
import { execFileSync, execSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkLabelPrefix } from '../packages/deploy/src/launchd.ts';
import { listOverlay, resolveOverlayDir } from '../packages/deploy/src/overlay.ts';

const repo = resolve(import.meta.dirname, '..');
const restartRunner = process.argv.includes('--restart-runner');
const local = process.argv.includes('--local');
const deployFile = join(homedir(), '.switchboard', 'deploy.json');
const deploy = (existsSync(deployFile) ? JSON.parse(readFileSync(deployFile, 'utf8')) : {}) as { hub?: string; mac?: string; launchdLabelPrefix?: string; privateOverlay?: string };
const target = deploy.hub ?? deploy.mac;
if (!local && !target) throw new Error(`put the hub's SSH target in ${deployFile} ({"hub": "user@address"}), or deploy on the hub with --local`);
if (local && process.platform !== 'darwin') throw new Error('--local deploys a release on a Mac hub; run it on the hub');
const labelEnv = deploy.launchdLabelPrefix ? `LABEL_PREFIX=${checkLabelPrefix(deploy.launchdLabelPrefix)} ` : '';
const sshArgs = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', target ?? ''];

const run = (cmd: string, args: string[]): string => execFileSync(cmd, args, { cwd: repo, encoding: 'utf8' }).trim();

/** Runs a shell command on the hub (over SSH, or here with --local), optionally fed the stdout of a local command. */
function onHub(command: string, feed?: { cmd: string; args: string[] }): Promise<void> {
  return new Promise((ok, fail) => {
    const shell = local
      ? spawn('/bin/bash', ['-c', command], { cwd: homedir(), stdio: [feed ? 'pipe' : 'ignore', 'inherit', 'inherit'] })
      : spawn('ssh', [...sshArgs, command], { cwd: repo, stdio: [feed ? 'pipe' : 'ignore', 'inherit', 'inherit'] });
    let pending = feed ? 2 : 1;
    const done = (what: string) => (code: number | null) => {
      if (code !== 0) fail(new Error(`${what} exited with ${code}`));
      else if (--pending === 0) ok();
    };
    shell.on('error', fail).on('close', done(local ? 'bash' : 'ssh'));
    if (feed) {
      const src = spawn(feed.cmd, feed.args, { cwd: repo, stdio: ['ignore', 'pipe', 'inherit'] });
      src.on('error', fail).on('close', done(feed.cmd));
      src.stdout.pipe(shell.stdin!);
    }
  });
}

if (run('git', ['status', '--porcelain'])) throw new Error('commit or stash your changes first: a release is a commit');
const commit = run('git', ['rev-parse', '--short', 'HEAD']);
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const name = `${stamp}-${commit}`;
const dir = `Switchboard/releases/${name}`;

console.log(`building the web app`);
execSync('npm run build:web', { cwd: repo, stdio: 'inherit' });

console.log(`copying ${commit} to ${local ? '' : `${target}:`}~/${dir}`);
await onHub(`mkdir -p ~/${dir} && tar -x -C ~/${dir}`, { cmd: 'git', args: ['archive', '--format=tar', 'HEAD'] });
await onHub(`tar -x -C ~/${dir}/packages/web`, { cmd: 'tar', args: ['-c', '-C', 'packages/web', 'dist'] });

console.log('installing on the hub');
await onHub(`${labelEnv}bash ~/${dir}/scripts/mac/install-release.sh ${name}${restartRunner ? ' --restart-runner' : ''}`);

// The overlay was applied by the build above; what the hub now serves must be byte-identical to it.
const overlay = listOverlay(resolveOverlayDir(process.env.SWITCHBOARD_OVERLAY_DIR || deploy.privateOverlay));
if (overlay.length === 0) console.warn('!!! deployed WITHOUT private assets: no overlay files, so the hub serves the public defaults');
else {
  console.log(`verifying ${overlay.length} overlay file${overlay.length === 1 ? '' : 's'} on the hub`);
  for (const f of overlay) {
    if (!/^[\w./-]+$/.test(f.rel)) throw new Error(`overlay file name is not plain: ${f.rel}`);
    // The coordinator serves this dist folder (via the current link); its address needs a tailnet sign-in, so compare on disk.
    const file = `~/Switchboard/current/packages/web/dist/${f.rel}`;
    await onHub(`got=$(shasum -a 256 < ${file} | cut -d' ' -f1) && [ "$got" = ${f.sha256} ] || { echo "overlay MISMATCH on the hub: ${f.rel} (hub $got, overlay ${f.sha256})" >&2; exit 1; }`);
    console.log(`  ${f.rel}  sha256 ${f.sha256}  matches the hub`);
  }
}
console.log(`deployed ${name}`);
