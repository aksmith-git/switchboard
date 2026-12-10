import { createServer } from 'node:net';

// One runner per machine. A second runner would treat the first one's Claude processes as lost and kill them when it
// recovers, so it must not start at all. The lock is a listening socket on a loopback port: the operating system frees
// it when the process dies, so a crash never leaves a stale lock behind (a pid file can name a reused pid after a
// reboot). On the PC both the Startup-folder shortcut and the logon task start the runner; the second one exits here.

export interface InstanceLock {
  release(): Promise<void>;
}

/** Holds 127.0.0.1:port, or returns null when another process holds it. */
export async function acquireInstanceLock(port: number): Promise<InstanceLock | null> {
  const server = createServer(socket => socket.destroy());
  return new Promise((resolve, reject) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') resolve(null);
      else reject(err);
    });
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
      server.unref();
      resolve({ release: () => new Promise<void>(r => server.close(() => r())) });
    });
  });
}
