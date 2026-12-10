import { afterEach, describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION, type SpawnResult } from '@switchboard/protocol';
import { MachineLink } from '../src/machines/link.ts';
import { ProcChannel } from '../src/tasks/channel.ts';
import { FAST_LINK, RUNNER_TOKEN, startTestRunner, userLine, waitUntil, type TestRunner } from './runners.ts';

let runner: TestRunner | null = null;
let link: MachineLink | null = null;
afterEach(async () => { await link?.stop(); await runner?.stop(); link = null; runner = null; });

async function connect(): Promise<MachineLink> {
  runner = await startTestRunner('pc');
  link = new MachineLink({ name: 'pc', url: runner.url, token: RUNNER_TOKEN, protocolVersion: PROTOCOL_VERSION, ...FAST_LINK });
  link.start();
  await waitUntil(() => link!.state === 'online');
  return link;
}

function watch(ch: ProcChannel) {
  const lines: Array<{ seq: number; line: string }> = [];
  const exits: Array<{ code: number | null; lost: boolean }> = [];
  ch.on('line', (seq, line) => lines.push({ seq, line }));
  ch.on('exit', (e, lost) => exits.push({ code: e.code, lost }));
  return { lines, exits };
}

async function spawned() {
  const l = await connect();
  const { procId } = await l.request<SpawnResult>({ op: 'spawn', kind: 'task', project: 'demo', mode: 'auto' });
  const ch = new ProcChannel(l, procId, 0);
  const w = watch(ch);
  await ch.attach();
  return { ch, ...w };
}

const hasResult = (lines: Array<{ line: string }>) => lines.some(l => l.line.includes('"type":"result"'));
const contiguous = (lines: Array<{ seq: number }>) => lines.every((l, i) => l.seq === i + 1);

describe('ProcChannel', () => {
  it('answers control requests and delivers ordered lines', async () => {
    const { ch, lines } = await spawned();
    const init = (await ch.control({ subtype: 'initialize' })) as { models: unknown[] };
    expect(init.models.length).toBeGreaterThan(0);
    await ch.send(userLine('hi'));
    await waitUntil(() => hasResult(lines));
    expect(contiguous(lines)).toBe(true);
    expect(lines.some(l => l.line.includes('echo: hi'))).toBe(true);
  });

  it('picks up where it left off after the connection drops', async () => {
    const { ch, lines } = await spawned();
    await ch.send(userLine('slow 30'));
    await waitUntil(() => lines.length >= 5);
    link!.terminate();
    await waitUntil(() => hasResult(lines), 15_000);
    expect(contiguous(lines)).toBe(true);
    expect(lines.filter(l => l.line.includes('"text":"tick "'))).toHaveLength(30);
  });

  it('reports a crash as an exit with its code', async () => {
    const { ch, exits } = await spawned();
    await ch.send(userLine('crash'));
    await waitUntil(() => exits.length === 1);
    expect(exits[0]).toEqual({ code: 3, lost: false });
    expect(ch.exited).toBe(true);
  });

  it('reports a process lost in a runner restart', async () => {
    const { ch, exits } = await spawned();
    await ch.send(userLine('slow 200'));
    await runner!.crash();
    await runner!.start();
    await waitUntil(() => exits.length === 1, 15_000);
    expect(exits[0]).toEqual({ code: null, lost: true });
  });

  it('ends the process with kill and refuses control requests afterwards', async () => {
    const { ch, exits } = await spawned();
    await ch.kill(2000);
    expect(exits).toEqual([{ code: 0, lost: false }]);
    await expect(ch.control({ subtype: 'interrupt' }, 500)).rejects.toThrow();
  });

  it('treats a process the runner does not know as lost', async () => {
    const l = await connect();
    const ch = new ProcChannel(l, '00000000-0000-4000-8000-000000000000', 0);
    const { exits } = watch(ch);
    await ch.attach();
    expect(exits).toEqual([{ code: null, lost: true }]);
  });
});
