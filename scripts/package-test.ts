// Installs and starts a release package the way a new user would, in a throwaway folder (npm run package:test):
//   node scripts/package-test.ts [--dir <folder with the package>] [--keep]
// For each of switchboard-<version>.tar.gz and .zip in --dir (default release/, what npm run package writes): checks it
// against SHA256SUMS.txt; unpacks it into a new temporary folder; checks nothing private or prebuilt-only is missing or
// present; runs its `npm run setup` (scripts/setup.mjs) with its own data folder and free ports, never ~/.switchboard;
// starts it with `npm start`; checks the app page, the machine coming online and that only this computer gets in; stops
// it; runs setup again and checks it changed nothing. Claude is the package's fake one (testing/fake-claude.cjs), so no
// usage is spent and no real Claude starts. --keep leaves the temporary folders. Run in CI by release.yml on Linux, macOS
// and Windows.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const repo = resolve(import.meta.dirname, '..');
const { values } = parseArgs({ options: { dir: { type: 'string' }, keep: { type: 'boolean', default: false } } });
const from = resolve(values.dir ?? join(repo, 'release'));
const windows = process.platform === 'win32';

function check(ok: unknown, what: string): void {
  if (!ok) throw new Error(`FAILED: ${what}`);
  console.log(`  ok  ${what}`);
}

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise(r => s.close(r));
  return port;
}

const get = (port: number, path: string, headers: Record<string, string> = {}) => new Promise<{ status: number; body: string }>((ok, fail) => {
  const r = request({ host: '127.0.0.1', port, path, headers }, res => {
    let body = '';
    res.on('data', d => { body += String(d); });
    res.on('end', () => ok({ status: res.statusCode ?? 0, body }));
  });
  r.on('error', fail);
  r.end();
});

// Ends `npm start` and everything under it: setup, the coordinator and the runner. On Linux the shell npm runs the
// script through does not pass a SIGTERM on, so signalling npm alone left the three running, holding this script's
// pipes open: it never exited. So npm start runs in its own process group (detached) and the whole group is signalled.
async function stopTree(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise<void>(r => child.once('exit', () => r()));
    const group = (signal: NodeJS.Signals): void => { try { process.kill(-child.pid!, signal); } catch { /* already gone */ } };
    // Windows has no SIGTERM: end the whole tree.
    if (windows) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else group('SIGTERM');
    const force = setTimeout(() => { if (!windows) group('SIGKILL'); }, 15_000);
    await exited;
    clearTimeout(force);
  }
  if (!windows) {
    // Whatever in the group is still shutting down gets a few seconds, then SIGKILL.
    for (let i = 0; i < 50; i++) {
      try { process.kill(-child.pid!, 0); } catch { break; }
      await new Promise(r => setTimeout(r, 100));
    }
    try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* all gone */ }
  }
  child.stdout?.destroy();
  child.stderr?.destroy();
}

const hashes = (dir: string): string => readdirSync(dir).filter(f => statSync(join(dir, f)).isFile()).sort()
  .map(f => `${f} ${createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')}`).join('\n');

async function testArchive(archive: string, sums: Map<string, string>): Promise<void> {
  const file = join(from, archive);
  console.log(`\n${archive}`);
  check(sums.get(archive) === createHash('sha256').update(readFileSync(file)).digest('hex'), 'matches SHA256SUMS.txt');
  const root = mkdtempSync(join(tmpdir(), 'sb-package-test-'));
  let child: ChildProcess | null = null;
  let failed = false;
  try {
    // bsdtar (macOS, Windows) reads both; GNU tar (Linux) does not read zips.
    const unpack = archive.endsWith('.zip') && !windows && process.platform !== 'darwin'
      ? spawnSync('unzip', ['-q', file, '-d', root], { stdio: 'inherit' })
      : spawnSync('tar', ['-xf', file, '-C', root], { stdio: 'inherit' });
    check(unpack.status === 0, 'unpacks');
    const app = join(root, archive.replace(/\.(tar\.gz|zip)$/, ''));
    check(existsSync(join(app, 'packages', 'web', 'dist', 'index.html')), 'has the built web app');
    check(existsSync(join(app, 'node_modules', 'fastify', 'package.json')), 'has the runtime packages');
    check(!existsSync(join(app, 'node_modules', 'vite')) && !existsSync(join(app, 'node_modules', 'three')), 'has no build tools or web libraries');
    check(!existsSync(join(app, 'node_modules', '@switchboard')), 'has no package links (setup makes them)');
    check(!existsSync(join(app, 'packages', 'web', 'public', 'companion', 'cat.glb')) && !existsSync(join(app, 'packages', 'web', 'dist', 'companion', 'cat.glb')), 'has no companion model');

    const home = join(root, 'home');
    const [port, runnerPort, lockPort] = [await freePort(), await freePort(), await freePort()];
    const setupArgs = ['--dir', home, '--claude', join(app, 'testing', 'fake-claude.cjs')];
    // Through npm, exactly as the README says (npm run setup -- …), from the unpacked folder.
    const npm = (args: string[]) => spawnSync('npm', args, { cwd: app, encoding: 'utf8', shell: windows, timeout: 120_000 });
    const first = npm(['run', 'setup', '--', ...setupArgs, '--port', String(port), '--runner-port', String(runnerPort), '--lock-port', String(lockPort), '--name', 'box', '--no-start']);
    process.stdout.write(first.stdout.replace(/^/gm, '    | '));
    check(first.status === 0, 'npm run setup succeeds');
    check(/web app: prebuilt/.test(first.stdout), 'setup uses the prebuilt web app');
    check(existsSync(join(app, 'node_modules', '@switchboard', 'protocol', 'package.json')), 'setup linked the packages');
    check(existsSync(join(home, 'coordinator.json')) && existsSync(join(home, 'runner.json')), 'setup wrote the configs in the test folder');

    child = spawn('npm', ['start', '--', '--dir', home], { cwd: app, shell: windows, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout!.on('data', d => { out += String(d); });
    child.stderr!.on('data', d => { out += String(d); });
    const deadline = Date.now() + 60_000;
    while (!out.includes('Switchboard is running') && child.exitCode === null && Date.now() < deadline) await new Promise(r => setTimeout(r, 200));
    check(out.includes(`Open http://127.0.0.1:${port}`), 'npm start prints the address');
    const page = await get(port, '/', { accept: 'text/html' });
    check(page.status === 200 && /<!doctype html>/i.test(page.body), 'serves the app page');
    let machines = await get(port, '/api/machines');
    while (!machines.body.includes('"online"') && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 300));
      machines = await get(port, '/api/machines');
    }
    check(machines.status === 200 && (JSON.parse(machines.body) as Array<{ name: string; state: string }>)[0]?.state === 'online', 'its runner comes online');
    check((await get(port, '/api/machines', { 'tailscale-user-login': 'user@example.com' })).status === 403, 'refuses a request through tailscale serve');
    check((await get(port, '/api/machines', { host: 'hub.tail1234.ts.net' })).status === 403, 'refuses another host name');
    check((await get(port, '/api/machines', { origin: 'https://evil.example.com' })).status === 403, 'refuses another site');
    await stopTree(child);
    child = null;

    const before = hashes(home);
    const again = npm(['run', 'setup', '--', ...setupArgs, '--no-start']);
    check(again.status === 0 && /kept your configs/.test(again.stdout), 'setup again keeps the configs');
    check(hashes(home) === before, 'setup again changes no file (configs, database)');
  } catch (e) {
    failed = true;
    console.error(`\nkept ${root} for a look`);
    throw e;
  } finally {
    if (child) await stopTree(child);
    if (!values.keep && !failed) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
}

const sumsFile = join(from, 'SHA256SUMS.txt');
if (!existsSync(sumsFile)) throw new Error(`no ${sumsFile}: run npm run package first`);
const sums = new Map(readFileSync(sumsFile, 'utf8').split('\n').filter(Boolean).map(l => { const [h, f] = l.split(/\s+/); return [f, h] as [string, string]; }));
const archives = [...sums.keys()];
if (archives.length === 0) throw new Error('SHA256SUMS.txt lists no packages');
for (const a of archives) await testArchive(a, sums);
console.log('\nThe package installs, starts and keeps its configs.');
