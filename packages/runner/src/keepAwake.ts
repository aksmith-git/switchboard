import { spawn as nodeSpawn } from 'node:child_process';

// While any Claude process runs, the Mac must not idle-sleep (spec section 12). The runner holds `caffeinate -i` for
// as long as it has work, and `-w <runner pid>` makes caffeinate exit by itself if the runner dies. Other platforms do
// nothing here.

interface Child {
  kill(): boolean;
  on(event: 'exit', listener: () => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
}

export type SpawnFn = (command: string, args: readonly string[]) => Child;

const defaultSpawn: SpawnFn = (command, args) => nodeSpawn(command, args, { stdio: 'ignore' });

export class KeepAwake {
  readonly #platform: NodeJS.Platform;
  readonly #spawn: SpawnFn;
  readonly #pid: number;
  #child: Child | null = null;

  constructor(opts: { platform: NodeJS.Platform; spawn?: SpawnFn; pid?: number }) {
    this.#platform = opts.platform;
    this.#spawn = opts.spawn ?? defaultSpawn;
    this.#pid = opts.pid ?? process.pid;
  }

  get holding(): boolean {
    return this.#child !== null;
  }

  /** Call with the number of running processes whenever it changes. */
  update(busy: number): void {
    if (this.#platform !== 'darwin') return;
    if (busy > 0 && !this.#child) {
      const child = this.#spawn('/usr/bin/caffeinate', ['-i', '-w', String(this.#pid)]);
      child.on('error', () => { /* no caffeinate: nothing to hold */ });
      child.on('exit', () => { if (this.#child === child) this.#child = null; });
      this.#child = child;
    } else if (busy === 0 && this.#child) {
      const child = this.#child;
      this.#child = null;
      child.kill();
    }
  }
}
