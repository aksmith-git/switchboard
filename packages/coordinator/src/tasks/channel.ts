import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { AttachResult, ExitEvent, OutEvent } from '@switchboard/protocol';
import { controlRequestLine, parseLine } from '../claude/lines.ts';
import { LinkError, type MachineLink } from '../machines/link.ts';

interface Pending { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }

const noExitDetails = (procId: string): ExitEvent => ({ t: 'exit', procId, code: null, signal: null, stderrTail: '' });

/**
 * One claude process seen through a machine link: its output lines in seq order from a remembered seq (re-attaching
 * after every reconnect, dropping repeats), control requests matched to their responses, and one 'exit'
 * (lost = the runner no longer has the process, as after a reboot).
 */
export class ProcChannel extends EventEmitter<{ line: [number, string]; exit: [ExitEvent, boolean]; attached: [] }> {
  readonly procId: string;
  readonly #link: MachineLink;
  #lastSeq: number;
  readonly #pending = new Map<string, Pending>();
  #attaching: Promise<void> | null = null;
  #heldExit: ExitEvent | null = null;
  #exited = false;
  #closed = false;

  constructor(link: MachineLink, procId: string, lastSeq: number) {
    super();
    this.#link = link;
    this.procId = procId;
    this.#lastSeq = lastSeq;
    link.on('out', this.#onOut);
    link.on('exit', this.#onExit);
    link.on('ready', this.#onReady);
  }

  get lastSeq(): number { return this.#lastSeq; }
  get exited(): boolean { return this.#exited; }

  /** Replays everything after the last seen seq, then streams. Safe to call again; concurrent calls share one attach. */
  attach(): Promise<void> {
    this.#attaching ??= this.#doAttach().finally(() => { this.#attaching = null; });
    return this.#attaching;
  }

  async #doAttach(): Promise<void> {
    let state: AttachResult['state'];
    try {
      state = (await this.#link.request<AttachResult>({ op: 'attach', procId: this.procId, fromSeq: this.#lastSeq + 1 })).state;
    } catch (e) {
      if (!(e instanceof LinkError && e.code === 'unknown_proc')) throw e;
      state = 'lost';
    }
    // The runner sends an ended process's exit event before the reply; it was held back to learn whether it was lost.
    const exit = this.#heldExit ?? (state === 'running' ? null : noExitDetails(this.procId));
    this.#heldExit = null;
    if (exit) this.#finish(exit, state === 'lost');
    else this.emit('attached');
  }

  send(line: string): Promise<void> {
    return this.#link.request({ op: 'send', procId: this.procId, line }).then(() => undefined);
  }

  /** Sends a control request (initialize, interrupt …) and resolves with Claude's response body. */
  control(request: { subtype: string } & Record<string, unknown>, timeoutMs = 30_000): Promise<unknown> {
    const id = `sb-${randomUUID()}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`Claude did not answer ${request.subtype}`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer });
      this.send(controlRequestLine(id, request)).catch((e: Error) => {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(e);
      });
    });
  }

  /** Closes Claude's stdin, forcing it after graceMs; resolves after the process has exited. */
  kill(graceMs = 10_000): Promise<void> {
    return this.#link.request({ op: 'kill', procId: this.procId, graceMs }).then(() => undefined);
  }

  close(): void {
    this.#closed = true;
    this.#link.off('out', this.#onOut);
    this.#link.off('exit', this.#onExit);
    this.#link.off('ready', this.#onReady);
    this.#rejectAll('the channel was closed');
  }

  #onOut = (e: OutEvent): void => {
    if (e.procId !== this.procId || this.#closed || e.seq <= this.#lastSeq) return;
    if (e.seq !== this.#lastSeq + 1) {
      this.attach().catch(() => {});
      return;
    }
    this.#lastSeq = e.seq;
    this.#settle(e.line);
    this.emit('line', e.seq, e.line);
  };

  #onExit = (e: ExitEvent): void => {
    if (e.procId !== this.procId || this.#closed || this.#exited) return;
    if (this.#attaching) { this.#heldExit = e; return; }
    this.#finish(e, false);
  };

  #onReady = (): void => {
    if (!this.#exited && !this.#closed) this.attach().catch(() => {});
  };

  #finish(e: ExitEvent, lost: boolean): void {
    if (this.#exited) return;
    this.#exited = true;
    this.#rejectAll('the process has ended');
    this.emit('exit', e, lost);
  }

  #settle(line: string): void {
    if (this.#pending.size === 0 || !line.includes('"control_response"')) return;
    const parsed = parseLine(line);
    if (parsed.kind !== 'control_response') return;
    const p = this.#pending.get(parsed.requestId);
    if (!p) return;
    this.#pending.delete(parsed.requestId);
    clearTimeout(p.timer);
    if (parsed.ok) p.resolve(parsed.response);
    else p.reject(new Error(parsed.error ?? 'Claude refused the control request'));
  }

  #rejectAll(reason: string): void {
    for (const p of this.#pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.#pending.clear();
  }
}
