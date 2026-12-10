import { spawn } from 'node:child_process';
import { createServer, type AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { acquireInstanceLock } from '../src/instanceLock.ts';

/** A free loopback port: listen on port 0, read the port, close. */
async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>(r => s.close(() => r()));
  return port;
}

describe('acquireInstanceLock', () => {
  it('lets one runner hold the lock and refuses a second until the first lets go', async () => {
    const port = await freePort();
    const first = await acquireInstanceLock(port);
    expect(first).not.toBeNull();
    expect(await acquireInstanceLock(port)).toBeNull();
    await first!.release();
    const again = await acquireInstanceLock(port);
    expect(again).not.toBeNull();
    await again!.release();
  });

  it('refuses while another process holds it, and frees it when that process dies', async () => {
    const port = await freePort();
    const lockModule = new URL('../src/instanceLock.ts', import.meta.url).href;
    const holder = spawn(process.execPath, ['--input-type=module', '-e',
      `const { acquireInstanceLock } = await import(${JSON.stringify(lockModule)}); await acquireInstanceLock(${port}); console.log('held'); setInterval(() => {}, 1000);`]);
    await new Promise<void>((resolve, reject) => {
      holder.stdout.on('data', (d: Buffer) => { if (d.toString().includes('held')) resolve(); });
      holder.on('exit', code => reject(new Error(`holder exited ${code}`)));
    });
    expect(await acquireInstanceLock(port)).toBeNull();
    holder.kill();
    await new Promise(r => holder.once('exit', r));
    const after = await acquireInstanceLock(port);
    expect(after).not.toBeNull();
    await after!.release();
  });
});
