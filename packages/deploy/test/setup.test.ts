import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// scripts/setup.mjs (npm run setup, npm start) run for real, in temporary folders with their own ports. Never against
// ~/.switchboard. Claude is the fake one (--claude), so no test starts the real Claude.

const SETUP = resolve(import.meta.dirname, '../../../scripts/setup.mjs');
const FAKE_CLAUDE = resolve(import.meta.dirname, '../../../testing/fake-claude.cjs');
const folders: string[] = [];
let child: ChildProcess | null = null;
afterEach(async () => {
  if (child && child.exitCode === null) {
    const exited = new Promise(r => child!.once('exit', r));
    child.kill('SIGTERM');
    await exited;
  }
  child = null;
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise(r => s.close(r));
  return port;
}

function tempHome(): string {
  const root = mkdtempSync(join(tmpdir(), 'sb-setup-'));
  folders.push(root);
  return join(root, 'home');
}

const setup = (args: string[]) => spawnSync(process.execPath, [SETUP, ...args], { encoding: 'utf8', timeout: 60_000 });
const hashes = (dir: string) => Object.fromEntries(readdirSync(dir).filter(f => statSync(join(dir, f)).isFile())
  .map(f => [f, createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')]));

describe('npm run setup', () => {
  it('writes a local-only setup on the first run, private to the user, and changes nothing when run again', async () => {
    const home = tempHome();
    const [port, runnerPort, lockPort] = [await freePort(), await freePort(), await freePort()];
    const first = setup(['--dir', home, '--port', String(port), '--runner-port', String(runnerPort), '--lock-port', String(lockPort),
      '--claude', FAKE_CLAUDE, '--no-build', '--no-start', '--owner', 'Sam']);
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toMatch(/this computer only/);
    expect(first.stdout).toMatch(/npm run setup -- projects --dir/);
    const co = JSON.parse(readFileSync(join(home, 'coordinator.json'), 'utf8')) as Record<string, unknown>;
    const runner = JSON.parse(readFileSync(join(home, 'runner.json'), 'utf8')) as Record<string, unknown>;
    expect(co).toMatchObject({ access: 'local', listen: `127.0.0.1:${port}`, dataDir: home, owner: { name: 'Sam' } });
    expect(runner).toMatchObject({ listen: [`127.0.0.1:${runnerPort}`], lockPort, dataDir: home, claudePath: FAKE_CLAUDE });
    expect(existsSync(join(home, 'projects'))).toBe(true);
    // No token or key is printed.
    expect(first.stdout).not.toContain(runner.token as string);
    expect(first.stdout).not.toContain((co.vapid as { privateKey: string }).privateKey);
    if (process.platform !== 'win32') {
      expect(statSync(home).mode & 0o777).toBe(0o700);
      expect(statSync(join(home, 'coordinator.json')).mode & 0o777).toBe(0o600);
      expect(statSync(join(home, 'runner.json')).mode & 0o777).toBe(0o600);
    }

    // A database and a run again, even with other options: nothing is replaced.
    writeFileSync(join(home, 'coordinator.db'), 'not really a database');
    const before = hashes(home);
    const again = setup(['--dir', home, '--port', '1', '--no-build', '--no-start', '--claude', FAKE_CLAUDE]);
    expect(again.status, again.stderr).toBe(0);
    expect(again.stdout).toMatch(/kept your configs/);
    expect(again.stdout).toMatch(/were not used/);
    expect(hashes(home)).toEqual(before);
  });

  it('refuses to add a machine to a local-only setup, and doctor accepts one without Tailscale', async () => {
    const home = tempHome();
    expect(setup(['--dir', home, '--port', String(await freePort()), '--runner-port', String(await freePort()), '--lock-port', String(await freePort()),
      '--claude', FAKE_CLAUDE, '--no-build', '--no-start']).status).toBe(0);
    const add = setup(['add-machine', 'laptop', '--dir', home]);
    expect(add.status).toBe(1);
    expect(add.stderr).toMatch(/setup -- tailnet/);
    const doctor = setup(['doctor', '--dir', home, '--claude', FAKE_CLAUDE, '--tailscale', join(home, 'no-tailscale-here')]);
    expect(doctor.stdout).toMatch(/not needed: this Switchboard is for this computer only/);
    expect(doctor.stdout).toMatch(/coordinator config: this computer only/);
    expect(doctor.stdout).not.toMatch(/FIX {3}Tailscale/);
  });

  it('the project wizard never asks without a terminal: in a script or CI it stops and changes nothing', async () => {
    const home = tempHome();
    const noConfig = spawnSync(process.execPath, [SETUP, 'projects', '--dir', home], { encoding: 'utf8', input: '1\ny\n', timeout: 60_000 });
    expect(noConfig.status).toBe(1);
    expect(noConfig.stderr).toMatch(/run npm run setup first/);
    expect(setup(['--dir', home, '--port', String(await freePort()), '--runner-port', String(await freePort()), '--lock-port', String(await freePort()),
      '--claude', FAKE_CLAUDE, '--no-build', '--no-start']).status).toBe(0);
    const before = hashes(home);
    const r = spawnSync(process.execPath, [SETUP, 'projects', '--dir', home], { encoding: 'utf8', input: '1\n1\n\ny\n', timeout: 60_000 });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/runs only in a terminal: nothing was changed/);
    expect(r.stdout).not.toMatch(/Add which/);
    expect(hashes(home)).toEqual(before);
  });

  it('refuses services for a folder other than ~/.switchboard, so a try-out never replaces the real ones', () => {
    const r = setup(['service', 'install', '--dir', tempHome()]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/default folder/);
  });

  it.skipIf(process.platform === 'win32')('npm start runs it and prints the address; only this computer gets in', async () => {
    const home = tempHome();
    const port = await freePort();
    expect(setup(['--dir', home, '--port', String(port), '--runner-port', String(await freePort()), '--lock-port', String(await freePort()),
      '--name', 'box', '--claude', FAKE_CLAUDE, '--no-build', '--no-start']).status).toBe(0);
    child = spawn(process.execPath, [SETUP, 'start', '--dir', home], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout!.on('data', d => { out += String(d); });
    child.stderr!.on('data', d => { out += String(d); });
    const deadline = Date.now() + 30_000;
    while (!out.includes('Switchboard is running') && Date.now() < deadline) await new Promise(r => setTimeout(r, 100));
    expect(out).toContain(`Open http://127.0.0.1:${port} in a browser on this computer`);
    const get = (headers: Record<string, string>) => new Promise<{ status: number; body: string }>((ok, fail) => {
      const r = request({ host: '127.0.0.1', port, path: '/api/machines', headers }, res => {
        let body = '';
        res.on('data', d => { body += String(d); });
        res.on('end', () => ok({ status: res.statusCode ?? 0, body }));
      });
      r.on('error', fail);
      r.end();
    });
    let machines = await get({});
    while (!machines.body.includes('"online"') && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 200));
      machines = await get({});
    }
    expect(machines.status).toBe(200);
    expect(JSON.parse(machines.body)).toMatchObject([{ name: 'box', state: 'online' }]);
    expect((await get({ host: 'hub.tail1234.ts.net' })).status).toBe(403);
    expect((await get({ 'tailscale-user-login': 'user@example.com' })).status).toBe(403);
    expect((await get({ origin: 'https://evil.example.com' })).status).toBe(403);
    // A second start while it runs says so and leaves it alone.
    const second = setup(['start', '--dir', home]);
    expect(second.stdout).toMatch(/already listening/);
    expect((await get({})).status).toBe(200);
  }, 60_000);
});
