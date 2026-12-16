import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { MachineStatus } from '@switchboard/protocol';
import { RUNNER_TOKEN, startTestRunner, type TestRunner } from './runners.ts';

const MAIN = resolve(import.meta.dirname, '../src/main.ts');
const LOGIN = 'user@example.com';
let runner: TestRunner | null = null;
let child: ChildProcess | null = null;
afterEach(async () => {
  child?.kill();
  child = null;
  await runner?.stop();
  runner = null;
});

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise(r => s.close(r));
  return port;
}

it('starts from its config file, connects to the runner and serves the API', async () => {
  runner = await startTestRunner('pc');
  const root = mkdtempSync(join(tmpdir(), 'sb-main-'));
  const port = await freePort();
  const configPath = join(root, 'coordinator.json');
  writeFileSync(configPath, JSON.stringify({
    listen: `127.0.0.1:${port}`, allowedLogins: [LOGIN], machines: { pc: { url: runner.url, token: RUNNER_TOKEN } },
    dataDir: join(root, 'data'),
  }));
  child = spawn(process.execPath, [MAIN, configPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout!.on('data', d => { output += String(d); });
  child.stderr!.on('data', d => { output += String(d); });
  let machines: MachineStatus[] = [];
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && machines[0]?.state !== 'online') {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/machines`, { headers: { 'tailscale-user-login': LOGIN, 'x-switchboard-client': 'web' } });
      if (res.ok) machines = (await res.json()) as MachineStatus[];
    } catch {
      // Not listening yet.
    }
    await new Promise(r => setTimeout(r, 100));
  }
  expect(machines, output).toMatchObject([{ name: 'pc', state: 'online' }]);
  expect(output).toContain(`on 127.0.0.1:${port}`);
  expect(existsSync(join(root, 'data', 'coordinator.db'))).toBe(true);
  expect((await fetch(`http://127.0.0.1:${port}/api/machines`)).status).toBe(401);
});
